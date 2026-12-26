import { randomUUID } from 'node:crypto'
import { expect, it } from 'vitest'
import {
  IdentitySchema,
  OperationSchemas,
  API_PREFIX
} from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture, fixtureIssuer } from '../../test-support/backend-http-fixture.js'
import { readConversationContinuation } from '../conversation-history/conversation-history.js'
import { readCompletedTurns } from '../generation/turn-events.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import {
  readDispatchRevocationStopState,
  v2HostCapabilities
} from '../../test-support/local-dispatch-fixture.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL).each([
  { explicit: false, repositories: [], persistent: true },
  { explicit: false, repositories: [] },
  { explicit: false, repositories: ['https://github.com/acme/cli-v2.git'] },
  {
    explicit: true,
    repositories: ['https://github.com/acme/cli-v2.git', 'https://github.com/acme/other.git']
  }
])(
  'binds @agent confirmation and claim to the selected workspace ($repositories)',
  async ({ explicit, repositories, persistent }) => {
    const f = await createBackendHttpFixture()
    try {
      const project = OperationSchemas.createProject.output.parse(
        (
          await f.call('createProject', {
            name: 'CLI V2',
            requestId: randomUUID()
          })
        ).body
      )
      expect(
        (
          await f.call('updateProject', {
            projectId: project.id,
            expectedRevision: project.revision,
            requestId: randomUUID(),
            change: {
              kind: 'repositories',
              repositories
            }
          })
        ).status
      ).toBe(200)
      const repos = OperationSchemas.listProjectRepositories.output.parse(
        (await f.call('listProjectRepositories', { projectId: project.id })).body
      ).items
      const repoId = repos.at(-1)?.repositoryId
      const room = OperationSchemas.createConversation.output.parse(
        (
          await f.call('createConversation', {
            projectId: project.id,
            title: 'Discussion',
            requestId: randomUUID()
          })
        ).body
      )
      const pair = async (label: string) =>
        OperationSchemas.pairExecutionHost.output.parse(
          (await f.call('pairExecutionHost', { projectId: project.id, label })).body
        )

      const host = await pair('repo')
      expect(host.projectId).toBe(project.id)
      const other = await pair('other-repo')
      const workerId = randomUUID()
      const otherWorkerId = randomUUID()
      const post = (path: string, token: string, body: unknown) =>
        fetch(f.base + path, {
          method: 'POST',
          headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
          body: JSON.stringify(body)
        })
      const baseCaps = v2HostCapabilities({
        agents: repoId ? ['codex', 'kimi'] : [],
        hostKind: repoId ? 'cli' : 'desktop',
        readyRepositoryIds: repos.map((repo) => repo.repositoryId)
      })
      const v2Caps = {
        ...baseCaps,
        ...(persistent && { projectWorkspace: true }),
        temporaryWorkspaceAgents: ['codex', 'kimi']
      }
      await post(host.endpoint, host.token, {
        kind: 'poll-dispatches',
        workerId,
        capabilities: v2Caps
      })
      await post(other.endpoint, other.token, {
        kind: 'poll-dispatches',
        workerId: otherWorkerId,
        capabilities: {
          ...(repoId ? v2Caps : baseCaps),
          readyRepositoryIds: explicit ? [repos[0]!.repositoryId] : []
        }
      })

      const unreadyTurn = OperationSchemas.submitTurn.output.parse(
        (
          await f.call('submitTurn', {
            requestId: randomUUID(),
            conversationId: room.id,
            mode: { kind: 'chat' },
            text: '@codex check unready',
            roomCli: {
              version: 2,
              hostId: other.hostId,
              ...(explicit && { repositoryId: repoId }),
              stages: [{ agent: 'codex', instruction: 'check unready' }]
            }
          })
        ).body
      )
      await expect
        .poll(
          async () =>
            OperationSchemas.getTurn.output.parse(
              (await f.call('getTurn', { turnId: unreadyTurn.id })).body
            ).attempt.state,
          { timeout: 15000 }
        )
        .toMatchObject({ kind: 'failed', error: { code: 'unsupported-capability' } })
      expect(
        OperationSchemas.listConversationLocalDispatches.output.parse(
          (
            await f.call('listConversationLocalDispatches', {
              projectId: project.id,
              conversationId: room.id
            })
          ).body
        ).items
      ).toHaveLength(0)

      const turn = OperationSchemas.submitTurn.output.parse(
        (
          await f.call('submitTurn', {
            requestId: randomUUID(),
            conversationId: room.id,
            mode: { kind: 'chat' },
            roomCli: {
              version: 2,
              hostId: host.hostId,
              ...(persistent
                ? { projectWorkspace: true }
                : !repoId && { temporaryWorkspace: true }),
              ...(explicit && { repositoryId: repoId }),
              stages: [
                { agent: 'codex', instruction: '出方案' },
                { agent: 'kimi', instruction: '执行' }
              ]
            },
            text: '@codex 出方案\n@kimi 执行'
          })
        ).body
      )
      await expect
        .poll(
          async () =>
            OperationSchemas.getTurn.output.parse(
              (await f.call('getTurn', { turnId: turn.id })).body
            ).attempt.state.kind,
          { timeout: 15000 }
        )
        .toBe('completed')

      const listed = OperationSchemas.listConversationLocalDispatches.output.parse(
        (
          await f.call('listConversationLocalDispatches', {
            projectId: project.id,
            conversationId: room.id
          })
        ).body
      )
      expect(listed.items).toHaveLength(1)
      const dispatch = listed.items[0]!
      expect(dispatch.status).toBe('awaiting-confirmation')
      expect(dispatch.hostId).toBe(host.hostId)
      expect(dispatch.repositoryIds).toEqual(repoId ? [repoId] : [])
      expect(dispatch.gitDelivery).toBe(
        repoId ? 'local-worktree-only' : persistent ? 'project-directory' : 'temporary-directory'
      )

      expect(
        (
          await f.call('confirmLocalDispatch', {
            projectId: project.id,
            dispatchId: dispatch.id,
            expectedProposalHash: dispatch.proposalHash,
            requestId: randomUUID()
          })
        ).status
      ).toBe(200)

      const claimOther = await (
        await post(other.endpoint, other.token, {
          kind: 'poll-dispatches',
          workerId: otherWorkerId,
          capabilities: v2Caps
        })
      ).json()
      expect(claimOther.dispatch).toBeNull()

      const claimRes = await (
        await post(host.endpoint, host.token, {
          kind: 'poll-dispatches',
          workerId,
          capabilities: v2Caps
        })
      ).json()
      expect(claimRes.dispatch).toMatchObject({
        dispatchId: dispatch.id,
        agent: 'codex',
        gitDelivery: dispatch.gitDelivery,
        ...(persistent && { projectName: 'CLI V2' }),
        repositoryId: repoId ?? null,
        repositoryIds: repoId ? [repoId] : []
      })
      const claimed = claimRes.dispatch as {
        dispatchId: string
        attemptId: string
        claimEpoch: number
        contextToken: string
      }

      await domainTransaction(f.database.applicationPool, async (client) => {
        const access = {
          client,
          identity: IdentitySchema.parse({
            kind: 'project-assistant-user',
            issuer: fixtureIssuer,
            subject: f.subject
          }),
          conversationId: room.id,
          beforeSequence: Number.MAX_SAFE_INTEGER
        }
        const history = await readCompletedTurns({
          ...access,
          contextVersion: project.contextVersion,
          limit: 10
        })
        const continuation = await readConversationContinuation(access)
        for (const messages of [history, continuation.history]) {
          expect(messages.filter((m) => m.turnId === turn.id).map((m) => m.text)).toEqual([
            'Local agent codex — Stage 1 (codex): 出方案',
            'Local dispatch: claimed'
          ])
        }
      })

      const mcpRes = await post(API_PREFIX + '/room-cli/mcp', claimed.contextToken, {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_task_context', arguments: {} }
      })
      expect(mcpRes.status).toBe(200)
      const mcpJson = await mcpRes.json()
      expect(JSON.parse(mcpJson.result.content[0].text)).toMatchObject({
        dispatchId: dispatch.id
      })

      expect(
        (
          await f.call('cancelLocalDispatch', {
            projectId: project.id,
            dispatchId: dispatch.id,
            requestId: randomUUID()
          })
        ).status
      ).toBe(200)
      const mcpAfterCancel = await post(API_PREFIX + '/room-cli/mcp', claimed.contextToken, {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'get_task_context', arguments: {} }
      })
      expect(mcpAfterCancel.status).toBe(409)
      expect(await mcpAfterCancel.json()).toMatchObject({ error: { code: 'cancelled' } })

      const pollAfterCancel = await (
        await post(host.endpoint, host.token, {
          kind: 'poll-dispatches',
          workerId,
          activeDispatchIds: [dispatch.id],
          capabilities: v2Caps
        })
      ).json()
      expect(pollAfterCancel.abortDispatchIds).toContain(dispatch.id)
      expect(pollAfterCancel.revokedDispatches).toContainEqual({
        dispatchId: dispatch.id,
        code: 'cancelled'
      })

      const beforeAck = await readDispatchRevocationStopState(f.database.pool, dispatch.id)
      expect(beforeAck).toEqual({ delivered: true, stopped: false })

      expect(
        (
          await post(host.endpoint, host.token, {
            kind: 'ack-dispatch-stop',
            workerId,
            dispatchId: dispatch.id,
            evidence: 'Stopped locally after cancellation'
          })
        ).status
      ).toBe(200)

      const afterAck = await readDispatchRevocationStopState(f.database.pool, dispatch.id)
      expect(afterAck).toEqual({ delivered: true, stopped: true })

      // Non-v2 host fails cleanly with unsupported-capability.
      const legacyHost = await pair('legacy')
      const legacyTurn = OperationSchemas.submitTurn.output.parse(
        (
          await f.call('submitTurn', {
            requestId: randomUUID(),
            conversationId: room.id,
            mode: { kind: 'chat' },
            text: '@codex check legacy',
            roomCli: {
              version: 2,
              hostId: legacyHost.hostId,
              stages: [{ agent: 'codex', instruction: 'check legacy' }]
            }
          })
        ).body
      )
      await expect
        .poll(
          async () =>
            OperationSchemas.getTurn.output.parse(
              (await f.call('getTurn', { turnId: legacyTurn.id })).body
            ).attempt.state,
          { timeout: 15000 }
        )
        .toMatchObject({ kind: 'failed', error: { code: 'unsupported-capability' } })
    } finally {
      await f.close()
    }
  },
  60000
)
