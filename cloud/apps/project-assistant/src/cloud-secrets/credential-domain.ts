import { randomUUID } from 'node:crypto'
import { createUserRequestStore, type UserRequestStore } from '../user-requests/request-store.js'
import {
  CloudSecretReceiptSchema,
  GitLabProjectSearchSchema,
  GitLabProjectPageSchema,
  CloudSecretRequestSchema,
  CloudSecretUploadDetailsSchema,
  CloudSecretUseDetailsSchema,
  CloudSecretRegistrationSchema,
  CloudCredentialLookupSchema,
  CloudCredentialLookupResultSchema,
  SecretOperationSchemas,
  type UserRequest,
  type Identity,
  type OperationInput
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import type { GenerationClaim } from '../ports/generation.js'
import { requireClaim } from '../generation/generation-claims.js'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { createCredentialCipher } from './encrypted-credentials.js'
import type { CloudSecretExecutor } from './secret-executor.js'
import { credentialIdentity, credentialService } from './credential-identity.js'

type Receipt = z.infer<typeof CloudSecretReceiptSchema>
type Address = {
  turnId: GenerationClaim['turnId']
  expectedAttemptId: GenerationClaim['attemptId']
}

export function createCloudSecrets(options: {
  pool: Pool
  key: string
  serverName: string
  issuer: string
  requests?: UserRequestStore
  executor?: CloudSecretExecutor
}) {
  const cipher = createCredentialCipher(options.key)
  const serverName = z.string().trim().min(1).max(200).parse(options.serverName)
  const issuer = z.string().url().parse(options.issuer)
  const requests =
    options.requests ?? createUserRequestStore({ pool: options.pool, issuer, serverName })
  const transaction = requests.transaction
  async function row(client: PoolClient, identity: Identity, address: Address, id?: string) {
    const value = await requests.row(client, identity, address, id)
    if (!value || value.request.kind === 'question') return null
    return {
      ...value,
      request: value.request,
      receipt: value.receipt ? CloudSecretReceiptSchema.parse(value.receipt) : null
    }
  }
  async function resolve(client: PoolClient, id: string, receipt: Receipt) {
    return CloudSecretReceiptSchema.parse(await requests.resolve(client, id, receipt))
  }
  const receipt = (status: Receipt['status'], credentialName: string): Receipt => ({
    status,
    credentialName
  })
  async function create(
    claim: GenerationClaim,
    details:
      | z.infer<typeof CloudSecretUploadDetailsSchema>
      | z.infer<typeof CloudSecretUseDetailsSchema>,
    kind: 'upload' | 'use'
  ) {
    const use = kind === 'use' ? CloudSecretUseDetailsSchema.parse(details) : null
    return requests.create(claim, (fields) =>
      CloudSecretRequestSchema.parse({
        ...fields,
        credentialName: details.credentialName,
        ...(details.identity ? { identity: details.identity } : {}),
        reason: details.identity
          ? `${details.identity.service}${details.identity.account ? ` · ${details.identity.account}` : ''}: ${details.reason}`.slice(
              0,
              500
            )
          : details.reason,
        ...(use
          ? {
              kind: 'use',
              command: {
                program: use.program,
                argv: use.argv,
                delivery: use.delivery,
                cwd: '/work'
              }
            }
          : { kind: 'upload' })
      })
    )
  }
  async function wait(
    claim: GenerationClaim,
    request: UserRequest,
    signal: AbortSignal,
    execute = options.executor?.execute
  ): Promise<Receipt> {
    return CloudSecretReceiptSchema.parse(
      await requests.wait(claim, request, signal, async (request, signal) => {
        const secret = await transaction(async (client) => {
          await requireClaim(client, claim)
          return client.query<{ envelope: unknown }>(
            'SELECT envelope FROM project_assistant.cloud_credentials WHERE issuer=$1 AND subject=$2 AND name=$3',
            [issuer, claim.identity.subject, request.credentialName]
          )
        })
        if (!secret.rows[0]) return receipt('missing', request.credentialName)
        const bytes = cipher.open(
          issuer,
          claim.identity.subject,
          request.credentialName,
          secret.rows[0].envelope
        )
        let status: Receipt['status'] = 'unavailable'
        try {
          if (!signal.aborted && execute) {
            const result = await execute({
              operationId: request.id,
              subject: claim.identity.subject,
              credentialName: request.credentialName,
              command: request.command,
              value: bytes,
              signal
            })
            status = result === 'unverifiable' ? 'unavailable' : result
          }
        } finally {
          bytes.fill(0)
        }
        return receipt(status, request.credentialName)
      })
    )
  }
  return {
    getSecretCapability: ({
      identity
    }: {
      identity: Identity
      input: OperationInput<'getSecretCapability'>
    }) =>
      domainResult(async () => {
        if (identity.issuer !== issuer) fail('not-found')
        return {
          protocol: 'orca-cloud-secrets-v1' as const,
          input: true,
          use: Boolean(options.executor),
          serverName
        }
      }),
    getSecretRequest: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getSecretRequest'>
    }) =>
      domainResult(() =>
        transaction(async (client) => {
          const command = parseCommand(SecretOperationSchemas.getSecretRequest.input, input)
          const value = await row(client, identity, command)
          if (!value || value.expired) return { request: null }
          // Older clients parse strict v1 objects; identity is displayed through the reason.
          const { identity: _identity, ...request } = value.request
          return { request }
        })
      ),
    submitSecret: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'submitSecret'>
    }) =>
      domainResult(() =>
        transaction(async (client) => {
          const command = parseCommand(SecretOperationSchemas.submitSecret.input, input)
          const value = await row(client, identity, command, command.id)
          if (!value) fail('not-found')
          if (value.state === 'resolved')
            return value.receipt ?? receipt('unavailable', value.request.credentialName)
          if (value.expired)
            return resolve(client, value.id, receipt('expired', value.request.credentialName))
          if (value.state !== 'pending' || value.request.kind !== 'upload') fail('attempt-conflict')
          const name = value.request.credentialName
          const stored = await client.query(
            value.request.identity
              ? `INSERT INTO project_assistant.cloud_credentials(issuer,subject,name,envelope,identity) VALUES($1,$2,$3,$4,$5)
                 ON CONFLICT (issuer,subject,(identity->>'service'),(coalesce(identity->>'account','')),(identity->>'kind')) WHERE identity IS NOT NULL
                 DO UPDATE SET name=EXCLUDED.name,envelope=EXCLUDED.envelope,created_at=clock_timestamp() RETURNING name`
              : 'INSERT INTO project_assistant.cloud_credentials(issuer,subject,name,envelope,identity) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING name',
            [
              issuer,
              identity.subject,
              name,
              JSON.stringify(cipher.seal(issuer, identity.subject, name, command.value)),
              value.request.identity ? JSON.stringify(value.request.identity) : null
            ]
          )
          return resolve(
            client,
            value.id,
            receipt(stored.rows.length ? 'submitted' : 'unavailable', name)
          )
        })
      ),
    resolveSecretRequest: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'resolveSecretRequest'>
    }) =>
      domainResult(() =>
        transaction(async (client) => {
          const command = parseCommand(SecretOperationSchemas.resolveSecretRequest.input, input)
          const value = await row(client, identity, command, command.id)
          if (!value) fail('not-found')
          const name = value.request.credentialName
          if (value.state === 'resolved') return value.receipt ?? receipt('unavailable', name)
          if (value.expired) return resolve(client, value.id, receipt('expired', name))
          if (value.state === 'approved' || value.state === 'executing')
            return receipt('approved', name)
          if (command.decision === 'cancel')
            return resolve(client, value.id, receipt('cancelled', name))
          if (value.request.kind !== 'use' || !options.executor) fail('unsupported-capability')
          await client.query(
            "UPDATE project_assistant.user_requests SET state='approved' WHERE id=$1",
            [value.id]
          )
          return receipt('approved', name)
        })
      ),
    forClaim(claim: GenerationClaim) {
      async function use(
        input: unknown,
        signal: AbortSignal,
        search?: CloudSecretExecutor['execute']
      ) {
        const details = CloudSecretUseDetailsSchema.parse(input)
        if (!options.executor) return receipt('unavailable', details.credentialName)
        const storedIdentity = await transaction(async (client) => {
          await requireClaim(client, claim)
          if (claim.identity.issuer !== issuer) fail('not-found')
          const stored = await client.query<{ identity: unknown }>(
            'SELECT identity FROM project_assistant.cloud_credentials WHERE issuer=$1 AND subject=$2 AND name=$3',
            [issuer, claim.identity.subject, details.credentialName]
          )
          return stored.rows[0]
        })
        if (!storedIdentity) return receipt('missing', details.credentialName)
        if (search) {
          const identity = storedIdentity.identity
            ? credentialIdentity(storedIdentity.identity)
            : undefined
          if (identity?.service !== 'git.cowithai.com' || identity.kind !== 'token')
            return receipt('missing', details.credentialName)
        }
        const { identity: _identity, ...command } = details
        const request = await create(
          claim,
          {
            ...command,
            ...(storedIdentity.identity
              ? { identity: credentialIdentity(storedIdentity.identity) }
              : {})
          },
          'use'
        )
        return request
          ? wait(claim, request, signal, search)
          : receipt('busy', details.credentialName)
      }
      return {
        find: async (input: unknown) => {
          const query = CloudCredentialLookupSchema.parse(input)
          return transaction(async (client) => {
            await requireClaim(client, claim)
            if (claim.identity.issuer !== issuer) fail('not-found')
            const result = await client.query<{ name: string; identity: unknown }>(
              `SELECT name,identity FROM project_assistant.cloud_credentials WHERE issuer=$1 AND subject=$2
               AND identity->>'service'=$3 AND ($4::text IS NULL OR identity->>'account'=$4)
               ORDER BY created_at,name LIMIT 51`,
              [
                issuer,
                claim.identity.subject,
                credentialService(query.service),
                query.account ?? null
              ]
            )
            return CloudCredentialLookupResultSchema.parse({
              credentials: result.rows.slice(0, 50).map((row) => ({
                ...credentialIdentity(row.identity),
                credentialName: row.name
              })),
              more: result.rows.length > 50
            })
          })
        },
        request: async (input: unknown, signal: AbortSignal) => {
          const registration = CloudSecretRegistrationSchema.safeParse(input)
          const details = registration.success
            ? {
                credentialName: `credential-${randomUUID()}`,
                reason: registration.data.reason,
                identity: credentialIdentity({
                  service: registration.data.service,
                  account: registration.data.account,
                  kind: registration.data.kind
                })
              }
            : CloudSecretUploadDetailsSchema.parse(input)
          const request = await create(claim, details, 'upload')
          return request ? wait(claim, request, signal) : receipt('busy', details.credentialName)
        },
        use: (input: unknown, signal: AbortSignal) => use(input, signal),
        projects: async (input: unknown, signal: AbortSignal) => {
          const query = GitLabProjectSearchSchema.parse(input)
          const search = options.executor?.projects
          if (!search) return receipt('unavailable', query.credentialName)
          let page: z.infer<typeof GitLabProjectPageSchema> | undefined
          const status = await use(
            {
              credentialName: query.credentialName,
              reason:
                'Search GitLab and share the matching project paths and links in this conversation.',
              program: '/usr/local/bin/node',
              argv: [
                '/opt/orca/gitlab-projects.mjs',
                'git.cowithai.com',
                query.search,
                String(query.page)
              ],
              delivery: { kind: 'stdin' }
            },
            signal,
            async (input) => {
              page = await search(input)
              if (!page) return 'unavailable'
              return page.status === 'listed' ? 'succeeded' : 'failed'
            }
          )
          if (status.status === 'missing') return { status: 'token_required' } as const
          return page && (status.status === 'succeeded' || status.status === 'failed')
            ? page
            : status
        }
      }
    }
  }
}
export type CloudSecrets = ReturnType<typeof createCloudSecrets>
export type CloudSecretToolSession = ReturnType<CloudSecrets['forClaim']>
