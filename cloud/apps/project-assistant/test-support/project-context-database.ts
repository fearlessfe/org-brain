import { randomUUID } from 'node:crypto'
import {
  AttemptIdSchema,
  IdentitySchema,
  TurnIdSchema,
  type Identity,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { applyMigrations } from '../src/postgres/apply-migrations.js'
import { migrations } from '../src/postgres/migrations.js'
import { domainTransaction } from '../src/postgres/domain-transaction.js'
import { createProjectDomain } from '../src/project-domain/project-domain.js'
import { appendUserMessage } from '../src/project-domain/messages.js'
import { createContextDomain } from '../src/project-context/context-domain.js'
import { createContextSnapshotPort } from '../src/project-context/context-snapshot.js'
import { CONTEXT_TEMPLATE_VERSION } from '../src/project-context/snapshot-input.js'
import { requireProject } from '../src/project-domain/project-access.js'
import { createTestDatabase } from './project-database.js'

export const contextIdentity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: randomUUID()
})
export const otherContextIdentity = IdentitySchema.parse({
  ...contextIdentity,
  subject: randomUUID()
})
export function contextOk<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}
export function contextMigrations() {
  return [...migrations]
}
export async function createContextDatabase(migrationSet = contextMigrations()) {
  const database = await createTestDatabase()
  try {
    await applyMigrations(database.pool, migrationSet)
    await database.grantRuntime()
  } catch (error) {
    await database.close()
    throw error
  }
  const domain = createProjectDomain({
    pool: database.applicationPool,
    assertProjectCanArchive: async () => {}
  })
  const contextDomain = createContextDomain({ pool: database.applicationPool })
  async function project(identity = contextIdentity) {
    return domain
      .createProject({ identity, input: { requestId: randomUUID(), name: 'Context fixture' } })
      .then(contextOk)
  }
  async function turn(
    identity = contextIdentity,
    existingProject?: Awaited<ReturnType<typeof project>>
  ) {
    const currentProject = existingProject ?? (await project(identity))
    const conversation = contextOk(
      await domain.createConversation({
        identity,
        input: { projectId: currentProject.id, requestId: randomUUID(), title: 'Context thread' }
      })
    )
    const turnId = TurnIdSchema.parse(randomUUID())
    const attemptId = AttemptIdSchema.parse(randomUUID())
    const message = await domainTransaction(database.applicationPool, async (client) => {
      await client.query(
        `INSERT INTO project_assistant.turns(id,project_id,conversation_id,requested_by,request_id,input_fingerprint,mode,current_attempt_id)
        VALUES ($1,$2,$3,$4,$5,$6,'{"kind":"chat"}',$7)`,
        [
          turnId,
          currentProject.id,
          conversation.id,
          identity.subject,
          randomUUID(),
          'a'.repeat(64),
          attemptId
        ]
      )
      await client.query(
        `INSERT INTO project_assistant.generation_attempts(id,turn_id,number,state) VALUES ($1,$2,1,'{"kind":"queued"}')`,
        [attemptId, turnId]
      )
      const message = await appendUserMessage({
        client,
        identity,
        conversationId: conversation.id,
        turnId,
        text: 'The current question'
      })
      await client.query('UPDATE project_assistant.turns SET message_id=$2 WHERE id=$1', [
        turnId,
        message.id
      ])
      return message
    })
    return { project: currentProject, conversation, message, turnId, attemptId }
  }
  async function snapshot(
    fixture: Awaited<ReturnType<typeof turn>>,
    identity: Identity = contextIdentity
  ) {
    const context = contextOk(
      await contextDomain.getContext({ identity, input: { projectId: fixture.project.id } })
    )
    const port = createContextSnapshotPort({
      model: {
        async countTokens() {
          return { kind: 'ok', value: { tokens: 20, counterVersion: 'fixture' } }
        }
      },
      readProject: (input) =>
        domainTransaction(database.applicationPool, (client) =>
          requireProject({ ...input, client })
        ),
      readCompletedTurns: async () => []
    })
    return port
      .assemble({
        identity,
        projectId: fixture.project.id,
        attemptId: fixture.attemptId,
        context,
        memory: { kind: 'degraded', reason: 'unverified', records: [] },
        history: [],
        currentMessage: fixture.message,
        plan: null,
        model: 'glm-5.3',
        templateVersion: CONTEXT_TEMPLATE_VERSION,
        budget: { inputTokens: 1000, contextTokens: 500, outputTokens: 100 },
        signal: new AbortController().signal
      })
      .then(contextOk)
  }
  return { ...database, domain, contextDomain, project, turn, snapshot }
}
