import { randomInt, randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import type { OfficeProvider, OfficeConnectorInput } from '@orca-cloud/project-assistant-contract'
import { createCredentialCipher } from '../cloud-secrets/encrypted-credentials.js'
import { fail } from '../project-domain/domain-error.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { authorize, exchange, OAuthTokens, type BrowserProvider, type OfficeApps } from './oauth.js'
import type { RequestVendor } from './http.js'

type Owner = { scope: OfficeConnectorInput['scope']; id: string }
type Row = { revision: string; envelope: unknown }
const table = 'project_assistant.office_connectors'
const keyWhere = 'issuer=$1 AND scope=$2 AND owner_id=$3 AND provider=$4'
const pending = z.object({ verifier: z.string(), code: z.string(), pin: z.string() })
const pendingKey = (provider: BrowserProvider, state: string) =>
  'office:oauth:' + provider + ':' + state

export function officeGrants(pool: Pool, issuer: string, key: string, apps: OfficeApps) {
  const cipher = createCredentialCipher(key)
  function decode(owner: string, name: string, envelope: unknown): string {
    const bytes = cipher.open(issuer, owner, name, envelope)
    try {
      return new TextDecoder().decode(bytes)
    } finally {
      bytes.fill(0)
    }
  }
  function app(provider: BrowserProvider) {
    const config = apps[provider]
    if (!config) fail('unsupported-capability')
    return config
  }

  async function start(subject: string, provider: BrowserProvider) {
    const state = randomUUID()
    const { url, verifier } = authorize(provider, app(provider), state)
    const sealed = cipher.seal(issuer, subject, pendingKey(provider, state), verifier)
    const result = await pool.query(
      'INSERT INTO ' +
        table +
        ` AS stored (issuer,scope,owner_id,provider,oauth_state,pending,expires_at)
       VALUES($1,'personal',$2,$3,$4,$5,now()+interval '10 minutes')
       ON CONFLICT(issuer,scope,owner_id,provider) DO UPDATE SET oauth_state=$4,pending=$5,expires_at=excluded.expires_at
       WHERE stored.envelope IS NULL`,
      [issuer, subject, provider, state, sealed]
    )
    if (!result.rowCount) fail('attempt-conflict')
    return { kind: 'officeAuthorize' as const, url }
  }

  async function callback(provider: BrowserProvider, state: string, code: string) {
    if (
      !apps[provider] ||
      !z.string().uuid().safeParse(state).success ||
      !code ||
      code.length > 4096
    )
      return null
    const condition = `issuer=$1 AND scope='personal' AND provider=$2 AND oauth_state=$3 AND expires_at>now() AND pending IS NOT NULL`
    const params = [issuer, provider, state]
    const result = await pool.query<{ owner_id: string; pending: unknown }>(
      'SELECT owner_id,pending FROM ' + table + ' WHERE ' + condition,
      params
    )
    const row = result.rows[0]
    if (!row) return null
    const name = pendingKey(provider, state)
    const verifier = decode(row.owner_id, name, row.pending)
    if (!/^[\w-]{64}$/.test(verifier)) return null
    const pin = String(randomInt(10000000, 100000000))
    const sealed = cipher.seal(issuer, row.owner_id, name, JSON.stringify({ verifier, code, pin }))
    const saved = await pool.query(
      'UPDATE ' +
        table +
        " SET pending=$4,expires_at=now()+interval '3 minutes' WHERE " +
        condition +
        ' AND pending=$5',
      [...params, sealed, row.pending]
    )
    return saved.rowCount ? pin : null
  }

  async function confirm(
    subject: string,
    provider: BrowserProvider,
    pin: string,
    request: RequestVendor
  ) {
    const params = [issuer, 'personal', subject, provider]
    const result = await pool.query<{ oauth_state: string; pending: unknown }>(
      'SELECT oauth_state,pending FROM ' +
        table +
        ' WHERE ' +
        keyWhere +
        ' AND expires_at>now() AND pending IS NOT NULL',
      params
    )
    const row = result.rows[0]
    if (!row) fail('invalid-input')
    const state = row.oauth_state
    const grant = pending.parse(
      JSON.parse(decode(subject, pendingKey(provider, state), row.pending))
    )
    const used = await pool.query(
      'UPDATE ' +
        table +
        ' SET pending=NULL WHERE ' +
        keyWhere +
        ' AND oauth_state=$5 AND pending=$6 AND expires_at>now()',
      [...params, state, row.pending]
    )
    if (!used.rowCount || pin !== grant.pin) fail('invalid-input')
    return { tokens: await exchange(provider, app(provider), request, grant), state }
  }

  function connector(owner: Owner, provider: OfficeProvider) {
    const params = [issuer, owner.scope, owner.id, provider]
    const name = (revision: string) => ['office', owner.scope, provider, revision].join(':')
    const seal = (revision: string, value: unknown) =>
      cipher.seal(issuer, owner.id, name(revision), JSON.stringify(value))
    const open = (row: Row): unknown =>
      JSON.parse(decode(owner.id, name(row.revision), row.envelope))
    const current = keyWhere + ' AND revision=$5 AND envelope IS NOT NULL'
    return {
      async save(label: string, value: unknown, state?: string) {
        const revision = randomUUID()
        const result = await pool.query(
          'INSERT INTO ' +
            table +
            ` AS stored (issuer,scope,owner_id,provider,revision,label,envelope)
          VALUES($1,$2,$3,$4,$5,$6,$7)
          ON CONFLICT(issuer,scope,owner_id,provider) DO UPDATE SET revision=$5,label=$6,envelope=$7,oauth_state=NULL,pending=NULL,expires_at=NULL
          WHERE stored.envelope IS NULL AND ($8::uuid IS NULL OR (stored.oauth_state=$8 AND stored.expires_at>now()))`,
          [...params, revision, label, seal(revision, value), state ?? null]
        )
        if (!result.rowCount) fail('attempt-conflict')
      },
      async disconnect(revision: string) {
        const result = await pool.query(
          'UPDATE ' +
            table +
            ' SET label=NULL,envelope=NULL,revision=gen_random_uuid() WHERE ' +
            current,
          [...params, revision]
        )
        if (!result.rowCount) fail('attempt-conflict')
      },
      async assertCurrent(revision: string) {
        const result = await pool.query('SELECT 1 FROM ' + table + ' WHERE ' + current, [
          ...params,
          revision
        ])
        if (!result.rowCount) fail('attempt-conflict')
      },
      async read(revision: string, request: RequestVendor) {
        const args = [...params, revision]
        const sql = 'SELECT revision,envelope FROM ' + table + ' WHERE ' + current
        const row = (await pool.query<Row>(sql, args)).rows[0]
        if (!row) fail('attempt-conflict')
        const value = open(row)
        if (owner.scope === 'workspace' || provider === 'wecom') return value
        const config = app(provider)
        const tokens = OAuthTokens.parse(value)
        if (tokens.app !== config.clientId) fail('unsupported-capability')
        if (tokens.expires > Date.now() + 60000) return tokens
        // Refresh tokens can be single-use. Serialize rotation across service replicas.
        return domainTransaction(pool, async (client) => {
          const locked = (await client.query<Row>(sql + ' FOR UPDATE NOWAIT', args)).rows[0]
          if (!locked) fail('attempt-conflict')
          const grant = OAuthTokens.parse(open(locked))
          if (grant.expires > Date.now() + 60000) return grant
          const next = await exchange(provider, config, request, { refresh: grant.refresh })
          await client.query('UPDATE ' + table + ' SET envelope=$6 WHERE ' + current, [
            ...args,
            seal(revision, next)
          ])
          return next
        })
      }
    }
  }

  async function list(owner: Owner) {
    return (
      await pool.query(
        'SELECT provider,label,revision FROM ' +
          table +
          ' WHERE issuer=$1 AND scope=$2 AND owner_id=$3 AND envelope IS NOT NULL ORDER BY provider',
        [issuer, owner.scope, owner.id]
      )
    ).rows
  }
  return { start, callback, confirm, connector, list }
}
