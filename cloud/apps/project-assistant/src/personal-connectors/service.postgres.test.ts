import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  ConversationIdSchema,
  PersonalConnectorOperation,
  type PersonalConnectorAction
} from '@orca-cloud/project-assistant-contract'
import {
  generationFixture,
  identity,
  ok,
  stranger
} from '../../test-support/generation-database.js'
import { createCredentialCipher } from '../cloud-secrets/encrypted-credentials.js'
import { createPersonalConnectors } from './service.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'keeps personal access and one-time OAuth confirmations isolated between members of the same agent',
  { timeout: 30000 },
  async () => {
    const fixture = await generationFixture()
    try {
      const { project, conversation } = await fixture.conversation()
      const { pool, applicationPool } = fixture.database
      await pool.query(
        "INSERT INTO project_assistant.project_members(project_id,subject,role,status) VALUES($1,$2,'member','active')",
        [project.id, stranger.subject]
      )
      const room = await pool.query(
        'SELECT id FROM project_assistant.conversations WHERE project_id=$1 AND is_workspace_agent',
        [project.id]
      )
      const conversationId = ConversationIdSchema.parse(room.rows[0].id)
      const key = 'ab'.repeat(32)
      const service = createPersonalConnectors({
        pool: applicationPool,
        key,
        issuer: identity.issuer,
        google: {
          clientId: 'test',
          clientSecret: 'test',
          redirectUri: 'https://example.com/callback'
        }
      })
      const call = (
        actor: typeof identity,
        action: PersonalConnectorAction,
        subject = actor.subject,
        roomId = conversationId
      ) =>
        service.personalConnector({
          identity: actor,
          input: { conversationId: roomId, subject, action }
        })
      const revision = randomUUID()
      const secret = createCredentialCipher(key).seal(
        identity.issuer,
        identity.subject,
        'personal:qq:' + revision,
        'test-mail-secret'
      )
      await pool.query(
        "INSERT INTO project_assistant.personal_connectors (issuer,subject,provider,revision,account,envelope) VALUES ($1,$2,'qq',$3,'example@qq.com',$4)",
        [identity.issuer, identity.subject, revision, secret]
      )
      const list = { kind: 'list' } as const
      expect(ok(await call(identity, list))).toMatchObject({
        accounts: [{ email: 'example@qq.com', revision }]
      })
      expect(ok(await call(stranger, list))).toMatchObject({ accounts: [] })
      expect(await call(stranger, list, identity.subject)).toMatchObject({
        error: { code: 'not-found' }
      })
      expect(await call(identity, list, identity.subject, conversation.id)).toMatchObject({
        error: { code: 'not-found' }
      })
      const disconnect = { kind: 'disconnect', provider: 'qq', revision } as const
      const read = { kind: 'read', source: 'qq', revision, filter: '' } as const
      expect(await call(stranger, read)).toMatchObject({ error: { code: 'attempt-conflict' } })
      expect(await call(stranger, disconnect)).toMatchObject({
        error: { code: 'attempt-conflict' }
      })
      expect(ok(await call(identity, disconnect))).toMatchObject({ accounts: [] })
      expect(await call(identity, read)).toMatchObject({ error: { code: 'attempt-conflict' } })

      const authorization = PersonalConnectorOperation.output.parse(
        ok(await call(identity, { kind: 'startGoogle' }))
      )
      if (authorization.kind !== 'authorize') throw new Error('No Google authorization')
      const state = new URL(authorization.url).searchParams.get('state') ?? ''
      const pin = await service.googleCallback(state, 'test-code')
      expect(pin).toMatch(/^\d{8}$/)
      expect(await service.googleCallback(state, 'test-code')).toBeNull()
      const finish = { kind: 'finishGoogle', code: pin ?? '' } as const
      expect(await call(stranger, finish)).toMatchObject({ error: { code: 'invalid-input' } })
      expect(await call(identity, { ...finish, code: '00000000' })).toMatchObject({
        error: { code: 'invalid-input' }
      })
      expect(await call(identity, finish)).toMatchObject({ error: { code: 'invalid-input' } })
    } finally {
      await fixture.close()
    }
  }
)
