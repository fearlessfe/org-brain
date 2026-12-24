import { randomInt, randomUUID } from 'node:crypto'
import type { Pool } from 'pg'
import { z } from 'zod'
import {
  GoogleSourceSchema,
  PersonalConnectorOperation,
  PersonalMailboxSchema,
  type Identity,
  type OperationInput,
  type PersonalProvider,
  type PersonalConnectorResult,
  type GoogleSource
} from '@orca-cloud/project-assistant-contract'
import { createCredentialCipher } from '../cloud-secrets/encrypted-credentials.js'
import { domainResult, fail } from '../project-domain/domain-error.js'
import type { ModelConfiguration } from '../conversation-agent/model-configuration.js'
import { createGoogleConnector, type googleConfiguration } from './google.js'
import { readMailbox } from './mail.js'
import { answerFromResults } from './answer.js'

type Options = {
  pool: Pool
  issuer: string
  key: string
  google?: ReturnType<typeof googleConfiguration>
  model?: ModelConfiguration
  modelTransport?: typeof fetch
}

const Pending = z.object({ verifier: z.string(), code: z.string(), confirmation: z.string() })
const pendingName = 'personal-connectors:google:pending'

export function createPersonalConnectors(options: Options) {
  const { pool, issuer } = options
  const cipher = createCredentialCipher(options.key)
  const google = options.google && createGoogleConnector(options.google)
  const active = new Set<string>()

  function open(subject: string, name: string, envelope: unknown) {
    const data = cipher.open(issuer, subject, name, envelope)
    try {
      return new TextDecoder().decode(data)
    } finally {
      data.fill(0)
    }
  }

  async function catalog(subject: string): Promise<PersonalConnectorResult> {
    const rows = await pool.query(
      `SELECT provider, account AS email, sources, revision FROM project_assistant.personal_connectors
       WHERE issuer=$1 AND subject=$2 AND envelope IS NOT NULL ORDER BY provider`,
      [issuer, subject]
    )
    return PersonalConnectorOperation.output.parse({
      kind: 'catalog',
      accounts: rows.rows,
      google: Boolean(google),
      questions: Boolean(options.model)
    })
  }

  async function save(
    subject: string,
    provider: PersonalProvider,
    email: string,
    secret: string,
    sources: GoogleSource[] = [],
    expectedState?: string
  ) {
    const revision = randomUUID()
    const envelope = cipher.seal(issuer, subject, 'personal:' + provider + ':' + revision, secret)
    const result = await pool.query(
      `INSERT INTO project_assistant.personal_connectors AS stored
       (issuer,subject,provider,account,revision,envelope,sources) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (issuer,subject,provider) DO UPDATE
       SET account=$4, revision=$5, envelope=$6, sources=$7, oauth_state=NULL, pending=NULL, expires_at=NULL
       WHERE stored.envelope IS NULL AND ($8::uuid IS NULL OR (stored.oauth_state=$8 AND stored.expires_at>now()))`,
      [issuer, subject, provider, email, revision, envelope, sources, expectedState ?? null]
    )
    if (!result.rowCount) fail('attempt-conflict')
    return catalog(subject)
  }

  async function googleCallback(state: string, code: string) {
    if (!google || !z.string().uuid().safeParse(state).success || !code || code.length > 4096)
      return null
    const record = await pool.query<{ subject: string; pending: unknown }>(
      `SELECT subject,pending FROM project_assistant.personal_connectors
       WHERE issuer=$1 AND provider='google' AND oauth_state=$2 AND expires_at>now() AND pending IS NOT NULL`,
      [issuer, state]
    )
    const entry = record.rows[0]
    if (!entry) return null
    const verifier = open(entry.subject, pendingName, entry.pending)
    if (!/^[\w.~-]{43,128}$/.test(verifier)) return null
    const confirmation = String(randomInt(10000000, 100000000))
    const sealed = cipher.seal(
      issuer,
      entry.subject,
      pendingName,
      JSON.stringify({ verifier, code, confirmation })
    )
    const updated = await pool.query(
      `UPDATE project_assistant.personal_connectors SET pending=$1, expires_at=now()+interval '3 minutes'
       WHERE issuer=$2 AND subject=$3 AND oauth_state=$4 AND pending=$5 AND expires_at>now()`,
      [sealed, issuer, entry.subject, state, entry.pending]
    )
    return updated.rowCount ? confirmation : null
  }

  async function execute(
    identity: Identity,
    input: OperationInput<'personalConnector'>
  ): Promise<PersonalConnectorResult> {
    const { action, subject, conversationId } = PersonalConnectorOperation.input.parse(input)
    if (identity.issuer !== issuer || identity.subject !== subject) fail('not-found')
    const allowed = await pool.query(
      `SELECT 1 FROM project_assistant.conversations c
       JOIN project_assistant.visible_room_members m ON m.conversation_id=c.id
       WHERE c.id=$1 AND c.is_workspace_agent AND m.subject=$2`,
      [conversationId, subject]
    )
    if (!allowed.rowCount) fail('not-found')
    if (action.kind === 'list') return catalog(subject)
    if (action.kind === 'disconnect') {
      const result = await pool.query(
        `UPDATE project_assistant.personal_connectors SET account=NULL,envelope=NULL,sources='{}',
         revision=gen_random_uuid(),oauth_state=NULL,pending=NULL,expires_at=NULL
         WHERE issuer=$1 AND subject=$2 AND provider=$3 AND revision=$4`,
        [issuer, subject, action.provider, action.revision]
      )
      if (!result.rowCount) fail('attempt-conflict')
      return catalog(subject)
    }
    if (active.has(subject) || active.size >= 24) fail('quota-exceeded')
    active.add(subject)
    try {
      if (action.kind === 'connectMail') {
        await readMailbox(action.provider, action.email, action.code)
        return await save(subject, action.provider, action.email, action.code)
      }
      if (action.kind === 'startGoogle') {
        if (!google) fail('unsupported-capability')
        const state = randomUUID()
        const { url, codeVerifier } = await google.authorize(state)
        const pending = cipher.seal(issuer, subject, pendingName, codeVerifier)
        const result = await pool.query(
          `INSERT INTO project_assistant.personal_connectors AS stored
           (issuer,subject,provider,oauth_state,pending,expires_at)
           VALUES ($1,$2,'google',$3,$4,now()+interval '10 minutes')
           ON CONFLICT (issuer,subject,provider) DO UPDATE SET oauth_state=$3,pending=$4,expires_at=excluded.expires_at
           WHERE stored.envelope IS NULL`,
          [issuer, subject, state, pending]
        )
        if (!result.rowCount) fail('attempt-conflict')
        return { kind: 'authorize', url }
      }
      if (action.kind === 'finishGoogle') {
        if (!google) fail('unsupported-capability')
        const row = await pool.query<{ oauth_state: string; pending: unknown }>(
          `SELECT oauth_state,pending FROM project_assistant.personal_connectors
           WHERE issuer=$1 AND subject=$2 AND provider='google' AND expires_at>now() AND pending IS NOT NULL`,
          [issuer, subject]
        )
        const grant = row.rows[0]
        if (!grant) fail('invalid-input')
        const { code, verifier, confirmation } = Pending.parse(
          JSON.parse(open(subject, pendingName, grant.pending))
        )
        // Consume the browser confirmation on the first attempt, including a wrong code.
        const used = await pool.query(
          `UPDATE project_assistant.personal_connectors SET pending=NULL
           WHERE issuer=$1 AND subject=$2 AND oauth_state=$3 AND pending=$4 AND expires_at>now()`,
          [issuer, subject, grant.oauth_state, grant.pending]
        )
        if (!used.rowCount || confirmation !== action.code) fail('invalid-input')
        const account = await google.exchange(code, verifier)
        return await save(
          subject,
          'google',
          account.email,
          account.secret,
          account.sources,
          grant.oauth_state
        )
      }
      const mail = PersonalMailboxSchema.safeParse(action.source)
      const provider = mail.success ? mail.data : 'google'
      const args = [issuer, subject, provider, action.revision]
      const condition =
        'issuer=$1 AND subject=$2 AND provider=$3 AND revision=$4 AND envelope IS NOT NULL'
      const current = async () => {
        const row = await pool.query<{ account: string; envelope: unknown; sources: string[] }>(
          'SELECT account, envelope, sources FROM project_assistant.personal_connectors WHERE ' +
            condition,
          args
        )
        if (!row.rows[0]) fail('attempt-conflict')
        return row.rows[0]
      }
      const account = await current()
      const token = open(subject, 'personal:' + provider + ':' + action.revision, account.envelope)
      const items = mail.success
        ? await readMailbox(mail.data, account.account, token, action.filter)
        : google && account.sources.includes(action.source)
          ? await google.read(GoogleSourceSchema.parse(action.source), token, action.filter)
          : fail('unsupported-capability')
      await current()
      if (action.question && items.length) {
        if (!options.model) fail('unsupported-capability')
        const answer = await answerFromResults(
          options.model,
          options.modelTransport ?? fetch,
          action.source,
          items,
          action.question
        ).catch(() => undefined)
        await current()
        return { kind: 'results', items, answer, answerFailed: !answer }
      }
      return { kind: 'results', items, answerFailed: false }
    } finally {
      active.delete(subject)
    }
  }

  return {
    googleCallback,
    personalConnector: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'personalConnector'>
    }) => domainResult(() => execute(identity, input))
  }
}
