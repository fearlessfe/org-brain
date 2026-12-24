import { expect, it } from 'vitest'
import {
  ConversationIdSchema,
  OfficeConnectorOperation,
  type OfficeConnectorInput
} from '@orca-cloud/project-assistant-contract'
import {
  generationFixture,
  identity,
  stranger,
  ok
} from '../../test-support/generation-database.js'
import { createOfficeConnectors } from './service.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'binds personal calendars to a user and shared directories to the owner of one workspace',
  { timeout: 30000 },
  async () => {
    const f = await generationFixture()
    try {
      const { pool, applicationPool } = f.database
      async function room() {
        const { project } = await f.conversation()
        await pool.query(
          "INSERT INTO project_assistant.project_members(project_id,subject,role,status) VALUES($1,$2,'member','active')",
          [project.id, stranger.subject]
        )
        const { rows } = await pool.query(
          'SELECT id FROM project_assistant.conversations WHERE project_id=$1 AND is_workspace_agent',
          [project.id]
        )
        return ConversationIdSchema.parse(rows[0].id)
      }
      const first = await room()
      const second = await room()
      const service = createOfficeConnectors({
        pool: applicationPool,
        issuer: identity.issuer,
        key: 'ab'.repeat(32),
        transport: async (url) => {
          switch (new URL(String(url)).pathname) {
            case '/cgi-bin/gettoken':
              return Response.json({ errcode: 0, access_token: 'enterprise-token' })
            case '/cgi-bin/user/simplelist':
              return Response.json({
                errcode: 0,
                userlist: [{ name: 'Lin', userid: 'private-id', email: 'private@example.com' }]
              })
            case '/cgi-bin/aibot/cli/get_cli_config':
              return Response.json({ errcode: 0, token: 'personal-token' })
            case '/cli/calendar/schedules/list':
              return Response.json({
                errcode: 0,
                results_json: JSON.stringify({
                  result: JSON.stringify({ schedule_list: [{ subject: 'Private meeting' }] })
                })
              })
            default:
              throw new Error('Unexpected endpoint')
          }
        }
      })
      const call = (
        actor: typeof identity,
        conversationId: typeof first,
        scope: 'personal' | 'workspace',
        action: OfficeConnectorInput['action']
      ) =>
        service.officeConnector({
          identity: actor,
          input: OfficeConnectorOperation.input.parse({
            subject: actor.subject,
            scope,
            conversationId,
            action
          })
        })
      const setup = {
        kind: 'connectDirectory',
        provider: 'wecom',
        appId: 'app',
        secret: 'directory-secret',
        department: '18'
      } as const
      const list = { kind: 'list' } as const
      expect(
        OfficeConnectorOperation.input.safeParse({
          subject: identity.subject,
          conversationId: first,
          scope: 'personal',
          action: setup
        }).success
      ).toBe(false)
      expect(await call(stranger, first, 'workspace', setup)).toMatchObject({
        error: { code: 'forbidden' }
      })
      const shared = ok(await call(identity, first, 'workspace', setup))
      const personal = ok(
        await call(identity, first, 'personal', {
          kind: 'connectBot',
          provider: 'wecom',
          botId: 'bot',
          secret: 'private-secret'
        })
      )
      if (shared.kind !== 'officeCatalog' || personal.kind !== 'officeCatalog')
        throw new Error('Expected catalog')
      const sharedRevision = shared.accounts[0]!.revision
      const ownRevision = personal.accounts[0]!.revision
      expect(ok(await call(stranger, first, 'workspace', list))).toMatchObject({
        manage: false,
        accounts: [{ label: '18', revision: sharedRevision }]
      })
      expect(ok(await call(stranger, first, 'personal', list))).toMatchObject({ accounts: [] })
      expect(ok(await call(identity, second, 'workspace', list))).toMatchObject({ accounts: [] })
      const read = {
        kind: 'read',
        provider: 'wecom',
        revision: sharedRevision,
        filter: ''
      } as const
      const mine = { ...read, revision: ownRevision }
      expect(ok(await call(stranger, first, 'workspace', read))).toEqual({
        kind: 'results',
        items: [{ title: 'Lin', detail: '', excerpt: '' }],
        answerFailed: false
      })
      expect(ok(await call(identity, second, 'personal', mine))).toMatchObject({
        items: [{ title: 'Private meeting' }]
      })
      expect(await call(stranger, first, 'personal', mine)).toMatchObject({
        error: { code: 'attempt-conflict' }
      })
      expect(await call(identity, first, 'workspace', mine)).toMatchObject({
        error: { code: 'attempt-conflict' }
      })
      expect(await call(identity, second, 'workspace', read)).toMatchObject({
        error: { code: 'attempt-conflict' }
      })
      const remove = { kind: 'disconnect', provider: 'wecom', revision: sharedRevision } as const
      expect(await call(stranger, first, 'workspace', remove)).toMatchObject({
        error: { code: 'forbidden' }
      })
      const stored = await pool.query('SELECT * FROM project_assistant.office_connectors')
      expect(JSON.stringify(stored.rows)).not.toMatch(
        /directory-secret|private-secret|Private meeting|private-id/
      )
      ok(await call(identity, first, 'workspace', remove))
      expect(await call(stranger, first, 'workspace', read)).toMatchObject({
        error: { code: 'attempt-conflict' }
      })
      expect(ok(await call(identity, first, 'personal', list))).toMatchObject({
        accounts: [{ revision: ownRevision }]
      })
    } finally {
      await f.close()
    }
  }
)
