import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  API_PREFIX,
  OperationSchemas,
  type WorkAction
} from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture, fixtureToken } from '../../test-support/backend-http-fixture.js'
import {
  readDispatchRevocationStopState,
  v2HostCapabilities
} from '../../test-support/local-dispatch-fixture.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'AC-3 multi-member execution host isolation and 5-source active revocation',
  () => {
    it('lets non-owner members pair and run v2 local dispatches on own host, isolates hosts, and revokes on all 5 triggers', async () => {
      const memberSubject = randomUUID()
      const email = 'member@example.test'
      const owner = randomUUID()
      const f = await createBackendHttpFixture({
        owner,
        directoryUsers: [
          { id: owner, email: 'owner@example.test' },
          { id: memberSubject, email }
        ]
      })
      const listener = await f.database.pool.connect()
      const notifications: Array<{ channel: string; payload?: string }> = []
      listener.on('notification', (msg) =>
        notifications.push({ channel: msg.channel, payload: msg.payload })
      )
      await listener.query('LISTEN orca_execution_revocation')

      try {
        const memberToken = await fixtureToken(f.secret, memberSubject)
        const postHost = (
          connection: { endpoint: string; token: string },
          body: Record<string, unknown>
        ) =>
          fetch(f.base + connection.endpoint, {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + connection.token,
              'content-type': 'application/json'
            },
            body: JSON.stringify(body)
          })
        const postRoomMcp = (contextToken: string) =>
          fetch(f.base + API_PREFIX + '/room-cli/mcp', {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + contextToken,
              'content-type': 'application/json'
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'get_task_context', arguments: {} }
            })
          })
        const postExecMcp = (contextToken: string) =>
          fetch(f.base + API_PREFIX + '/execution-context/mcp', {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + contextToken,
              'content-type': 'application/json'
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'get_task_context', arguments: {} }
            })
          })

        const project = OperationSchemas.createProject.output.parse(
          (
            await f.call('createProject', {
              name: 'AC-3 Project',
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
                repositories: ['https://github.com/acme/ac3.git']
              }
            })
          ).status
        ).toBe(200)
        const repoId = OperationSchemas.listProjectRepositories.output.parse(
          (await f.call('listProjectRepositories', { projectId: project.id })).body
        ).items[0]!.repositoryId
        const privateRoom = OperationSchemas.createConversation.output.parse(
          (
            await f.call('createConversation', {
              projectId: project.id,
              title: 'Private Room',
              requestId: randomUUID()
            })
          ).body
        )
        const generalRoom = OperationSchemas.listConversations.output
          .parse((await f.call('listConversations', { projectId: project.id })).body)
          .items.find((r) => r.title === 'General')!

        const invite = OperationSchemas.createProjectInvitation.output.parse(
          (
            await f.call('createProjectInvitation', {
              projectId: project.id,
              requestId: randomUUID(),
              target: { kind: 'token', maxUses: 1 },
              role: 'member',
              conversationIds: [privateRoom.id]
            })
          ).body
        )
        expect(
          (
            await f.call(
              'acceptProjectInvitation',
              { token: invite.token, requestId: randomUUID() },
              memberToken
            )
          ).status
        ).toBe(200)

        const ownerHost = OperationSchemas.pairExecutionHost.output.parse(
          (await f.call('pairExecutionHost', { projectId: project.id, label: 'Owner Mac' })).body
        )
        const memberHost = OperationSchemas.pairExecutionHost.output.parse(
          (
            await f.call(
              'pairExecutionHost',
              { projectId: project.id, label: 'Member Linux' },
              memberToken
            )
          ).body
        )
        expect(
          OperationSchemas.listExecutionHosts.output
            .parse((await f.call('listExecutionHosts', { projectId: project.id })).body)
            .hosts.map((h) => h.id)
        ).toEqual([ownerHost.hostId])
        expect(
          OperationSchemas.listExecutionHosts.output
            .parse(
              (await f.call('listExecutionHosts', { projectId: project.id }, memberToken)).body
            )
            .hosts.map((h) => h.id)
        ).toEqual([memberHost.hostId])

        expect(
          (
            await f.call(
              'revokeExecutionHost',
              { projectId: project.id, hostId: ownerHost.hostId },
              memberToken
            )
          ).status
        ).toBe(403)
        expect(
          (
            await f.call(
              'submitTurn',
              {
                conversationId: privateRoom.id,
                requestId: randomUUID(),
                mode: { kind: 'chat' },
                text: '@codex hijack',
                roomCli: {
                  version: 2,
                  hostId: ownerHost.hostId,
                  stages: [{ agent: 'codex', instruction: 'hijack' }]
                }
              },
              memberToken
            )
          ).status
        ).toBe(403)

        const memberWorkerId = randomUUID()
        const v2Caps = v2HostCapabilities({
          agents: ['codex'],
          hostKind: 'desktop',
          readyRepositoryIds: [repoId]
        })
        const pollV2 = (
          hostConn: { endpoint: string; token: string },
          workerId: string,
          activeDispatchIds?: string[]
        ) =>
          postHost(hostConn, {
            kind: 'poll-dispatches',
            workerId,
            ...(activeDispatchIds ? { activeDispatchIds } : {}),
            capabilities: v2Caps
          })

        await pollV2(memberHost, memberWorkerId)

        const startV2Dispatch = async (
          hostConn: { hostId: string; endpoint: string; token: string },
          workerId: string,
          conversationId: string,
          instruction: string,
          callerToken?: string
        ) => {
          const turn = OperationSchemas.submitTurn.output.parse(
            (
              await f.call(
                'submitTurn',
                {
                  conversationId,
                  requestId: randomUUID(),
                  mode: { kind: 'chat' },
                  text: `@codex ${instruction}`,
                  roomCli: {
                    version: 2,
                    hostId: hostConn.hostId,
                    stages: [{ agent: 'codex', instruction }]
                  }
                },
                callerToken
              )
            ).body
          )
          await expect
            .poll(
              async () =>
                OperationSchemas.getTurn.output.parse(
                  (await f.call('getTurn', { turnId: turn.id }, callerToken)).body
                ).attempt.state.kind,
              { timeout: 15000 }
            )
            .toBe('completed')

          const dispatches = OperationSchemas.listConversationLocalDispatches.output.parse(
            (
              await f.call(
                'listConversationLocalDispatches',
                { projectId: project.id, conversationId },
                callerToken
              )
            ).body
          ).items
          const created = dispatches.find((d) => d.turnId === turn.id)!
          expect(created).toBeDefined()
          expect(
            (
              await f.call(
                'confirmLocalDispatch',
                {
                  projectId: project.id,
                  dispatchId: created.id,
                  expectedProposalHash: created.proposalHash,
                  requestId: randomUUID()
                },
                callerToken
              )
            ).status
          ).toBe(200)

          const pollJson = await (await pollV2(hostConn, workerId)).json()
          const claimed = pollJson.dispatch as {
            dispatchId: string
            attemptId: string
            claimEpoch: number
            contextToken: string
          }
          expect(claimed?.dispatchId).toBe(created.id)
          expect((await postRoomMcp(claimed.contextToken)).status).toBe(200)
          return { turn, dispatch: created, claim: claimed }
        }

        const dispatchStopState = (dispatchId: string) =>
          readDispatchRevocationStopState(f.database.pool, dispatchId)

        // Non-owner completes a v2 local dispatch on own paired host.
        const firstRun = await startV2Dispatch(
          memberHost,
          memberWorkerId,
          privateRoom.id,
          'summarize repo',
          memberToken
        )
        expect(
          (
            await postHost(memberHost, {
              kind: 'complete-dispatch',
              workerId: memberWorkerId,
              dispatchId: firstRun.claim.dispatchId,
              attemptId: firstRun.claim.attemptId,
              claimEpoch: firstRun.claim.claimEpoch,
              summary: 'Member completed v2 dispatch'
            })
          ).status
        ).toBe(200)

        // Trigger 5: Requester cancellation (cancelLocalDispatch).
        const cancelledRun = await startV2Dispatch(
          memberHost,
          memberWorkerId,
          privateRoom.id,
          'to cancel',
          memberToken
        )
        notifications.length = 0
        expect(
          (
            await f.call(
              'cancelLocalDispatch',
              {
                projectId: project.id,
                dispatchId: cancelledRun.dispatch.id,
                requestId: randomUUID()
              },
              memberToken
            )
          ).status
        ).toBe(200)
        const cancelledMcp = await postRoomMcp(cancelledRun.claim.contextToken)
        expect(cancelledMcp.status).toBe(409)
        expect(await cancelledMcp.json()).toMatchObject({ error: { code: 'cancelled' } })
        expect(
          await (await pollV2(memberHost, memberWorkerId, [cancelledRun.dispatch.id])).json()
        ).toMatchObject({
          dispatch: null,
          abortDispatchIds: [cancelledRun.dispatch.id],
          revokedDispatches: [{ dispatchId: cancelledRun.dispatch.id, code: 'cancelled' }]
        })
        expect(await dispatchStopState(cancelledRun.dispatch.id)).toEqual({
          delivered: true,
          stopped: false
        })
        expect(
          (
            await postHost(memberHost, {
              kind: 'ack-dispatch-stop',
              workerId: memberWorkerId,
              dispatchId: cancelledRun.dispatch.id,
              evidence: 'Stopped locally after cancellation'
            })
          ).status
        ).toBe(200)
        expect(await dispatchStopState(cancelledRun.dispatch.id)).toEqual({
          delivered: true,
          stopped: true
        })

        // Trigger 2: Private room access revoked (member still active in General).
        const roomRevokeRun = await startV2Dispatch(
          memberHost,
          memberWorkerId,
          privateRoom.id,
          'private work',
          memberToken
        )
        notifications.length = 0
        expect(
          (
            await f.call('revokeProjectRoomAccess', {
              projectId: project.id,
              conversationId: privateRoom.id,
              subject: memberSubject,
              requestId: randomUUID()
            })
          ).status
        ).toBe(200)
        const roomMcp = await postRoomMcp(roomRevokeRun.claim.contextToken)
        expect(roomMcp.status).toBe(403)
        expect(await roomMcp.json()).toMatchObject({ error: { code: 'room-access-revoked' } })
        expect(
          await (await pollV2(memberHost, memberWorkerId, [roomRevokeRun.dispatch.id])).json()
        ).toMatchObject({
          dispatch: null,
          abortDispatchIds: [roomRevokeRun.dispatch.id],
          revokedDispatches: [{ dispatchId: roomRevokeRun.dispatch.id, code: 'room-access-revoked' }]
        })
        expect(notifications.some((n) => n.channel === 'orca_execution_revocation')).toBe(true)
        expect(await dispatchStopState(roomRevokeRun.dispatch.id)).toEqual({
          delivered: true,
          stopped: false
        })
        expect(
          (
            await postHost(memberHost, {
              kind: 'ack-dispatch-stop',
              workerId: memberWorkerId,
              dispatchId: roomRevokeRun.dispatch.id,
              evidence: 'Stopped locally after room access revocation'
            })
          ).status
        ).toBe(200)
        expect(await dispatchStopState(roomRevokeRun.dispatch.id)).toEqual({
          delivered: true,
          stopped: true
        })

        // Host remains active for General after private room eviction.
        const generalRun = await startV2Dispatch(
          memberHost,
          memberWorkerId,
          generalRoom.id,
          'general work',
          memberToken
        )

        // Trigger 4: Host revoked (revokeExecutionHost) on General dispatch.
        notifications.length = 0
        expect(
          (
            await f.call(
              'revokeExecutionHost',
              { projectId: project.id, hostId: memberHost.hostId },
              memberToken
            )
          ).status
        ).toBe(200)
        const revokedHostPoll = await pollV2(memberHost, memberWorkerId)
        expect(revokedHostPoll.status).toBe(403)
        expect(await revokedHostPoll.json()).toMatchObject({ error: { code: 'host-revoked' } })
        const revokedHostMcp = await postRoomMcp(generalRun.claim.contextToken)
        expect(revokedHostMcp.status).toBe(403)
        expect(await revokedHostMcp.json()).toMatchObject({ error: { code: 'host-revoked' } })

        // Trigger 1: Project member removed (removeProjectMember) on an active plan execution_run.
        const memberHost2 = OperationSchemas.pairExecutionHost.output.parse(
          (
            await f.call(
              'pairExecutionHost',
              { projectId: project.id, label: 'Member Host 2' },
              memberToken
            )
          ).body
        )
        const memberWorker2 = randomUUID()
        await postHost(memberHost2, {
          kind: 'poll',
          workerId: memberWorker2,
          capabilities: { agents: ['codex'], checkedAt: new Date().toISOString() }
        })
        await f.call('submitTurn', {
          requestId: randomUUID(),
          conversationId: generalRoom.id,
          mode: { kind: 'new-plan', title: 'AC-3 Plan' },
          text: 'Create plan for member'
        })
        await expect
          .poll(
            async () =>
              OperationSchemas.listPlans.output.parse(
                (await f.call('listPlans', { projectId: project.id })).body
              ).items.length,
            { timeout: 15000 }
          )
          .toBe(1)
        const plan = OperationSchemas.listPlans.output.parse(
          (await f.call('listPlans', { projectId: project.id })).body
        ).items[0]!
        const actions: WorkAction[] = [
          { kind: 'approve', reason: 'Ok', criteria: ['Done'] },
          { kind: 'create-task' },
          { kind: 'start' }
        ]
        for (const [rev, action] of actions.entries()) {
          expect(
            (
              await f.call('updatePlanWork', {
                planId: plan.id,
                version: 1,
                expectedRevision: rev,
                requestId: randomUUID(),
                action
              })
            ).status
          ).toBe(200)
        }
        expect(
          (
            await f.call('updateContributionReview', {
              projectId: project.id,
              planId: plan.id,
              requestId: randomUUID(),
              action: { kind: 'assign', executor: memberSubject, reviewer: f.subject }
            })
          ).status
        ).toBe(200)
        const execDispatch = OperationSchemas.dispatchPlanExecution.output.parse(
          (
            await f.call(
              'dispatchPlanExecution',
              {
                planId: plan.id,
                expectedRevision: actions.length,
                hostId: memberHost2.hostId,
                agent: 'codex',
                requestId: randomUUID()
              },
              memberToken
            )
          ).body
        )
        const execClaim = (
          await (
            await postHost(memberHost2, { kind: 'poll', workerId: memberWorker2 })
          ).json()
        ).job
        expect(execClaim.runId).toBe(execDispatch.runId)
        expect((await postExecMcp(execClaim.contextToken)).status).toBe(200)
        const manualGrant = OperationSchemas.connectExecutionAgent.output.parse(
          (
            await f.call(
              'connectExecutionAgent',
              { planId: plan.id, expectedRevision: actions.length },
              memberToken
            )
          ).body
        )
        expect((await postExecMcp(manualGrant.token)).status).toBe(200)

        notifications.length = 0
        expect(
          (
            await f.call('removeProjectMember', {
              projectId: project.id,
              subject: memberSubject,
              requestId: randomUUID()
            })
          ).status
        ).toBe(200)
        const removedPoll = await postHost(memberHost2, {
          kind: 'poll',
          workerId: memberWorker2
        })
        expect(removedPoll.status).toBe(403)
        expect(await removedPoll.json()).toMatchObject({ error: { code: 'forbidden' } })
        const removedMcp = await postExecMcp(execClaim.contextToken)
        expect(removedMcp.status).toBe(403)
        expect(await removedMcp.json()).toMatchObject({ error: { code: 'forbidden' } })
        // Manual execution-context grant must be expired by revoke_active_executions even if membership is restored.
        expect((await postExecMcp(manualGrant.token)).status).toBe(401)
        const reinvite = OperationSchemas.createProjectInvitation.output.parse(
          (
            await f.call('createProjectInvitation', {
              projectId: project.id,
              requestId: randomUUID(),
              target: { kind: 'email', email },
              role: 'member',
              conversationIds: []
            })
          ).body
        )
        expect(
          (
            await f.call(
              'acceptProjectInvitation',
              { token: reinvite.token, requestId: randomUUID() },
              memberToken
            )
          ).status
        ).toBe(200)
        expect((await postExecMcp(manualGrant.token)).status).toBe(401)
        expect(notifications.some((n) => n.channel === 'orca_execution_revocation')).toBe(true)
        expect(
          (
            await postHost(memberHost2, {
              kind: 'fail',
              workerId: memberWorker2,
              runId: execDispatch.runId,
              evidence: 'Stopped locally after revocation: forbidden'
            })
          ).status
        ).toBe(200)

        // Trigger 3: Project archive while a v2 dispatch is active revokes it.
        const ownerWorker = randomUUID()
        await pollV2(ownerHost, ownerWorker)
        const archiveRun = await startV2Dispatch(
          ownerHost,
          ownerWorker,
          generalRoom.id,
          'archive target'
        )
        notifications.length = 0
        const latestProj = OperationSchemas.listProjects.output
          .parse((await f.call('listProjects', {})).body)
          .items.find((p) => p.id === project.id)!
        expect(
          (
            await f.call('updateProject', {
              projectId: project.id,
              requestId: randomUUID(),
              expectedRevision: latestProj.revision,
              change: { kind: 'archive' }
            })
          ).status
        ).toBe(200)
        const archivedPoll = await pollV2(ownerHost, ownerWorker)
        expect(archivedPoll.status).toBe(409)
        expect(await archivedPoll.json()).toMatchObject({ error: { code: 'project-archived' } })
        const archivedMcp = await postRoomMcp(archiveRun.claim.contextToken)
        expect(archivedMcp.status).toBe(409)
        expect(await archivedMcp.json()).toMatchObject({ error: { code: 'project-archived' } })
        expect(notifications.some((n) => n.channel === 'orca_execution_revocation')).toBe(true)
      } finally {
        listener.release()
        await f.close()
      }
    }, 60000)
  }
)
