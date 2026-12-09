import { randomUUID } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import {
  API_PREFIX,
  OperationSchemas,
  type WorkAction
} from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture, fixtureToken } from '../../test-support/backend-http-fixture.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'AC-3 multi-member execution host isolation and 5-source active revocation',
  () => {
    it('lets non-owner members pair and run room CLI on own host, isolates hosts, and revokes on all 5 triggers', async () => {
      const f = await createBackendHttpFixture()
      const listener = await f.database.pool.connect()
      const notifications: Array<{ channel: string; payload?: string }> = []
      listener.on('notification', (msg) =>
        notifications.push({ channel: msg.channel, payload: msg.payload })
      )
      await listener.query('LISTEN orca_room_stage')
      await listener.query('LISTEN orca_execution_revocation')

      try {
        const memberSubject = randomUUID()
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
        const postRoomMcp = (contextToken: string, method = 'tools/call') =>
          fetch(f.base + API_PREFIX + '/room-cli/mcp', {
            method: 'POST',
            headers: {
              authorization: 'Bearer ' + contextToken,
              'content-type': 'application/json'
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method,
              ...(method === 'tools/call'
                ? { params: { name: 'get_task_context', arguments: {} } }
                : { params: { protocolVersion: '2025-11-25' } })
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
          (await f.call('createProject', { name: 'AC-3 Project', requestId: randomUUID() })).body
        )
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

        // Owner and non-owner pair their own hosts; listExecutionHosts strictly isolates by subject.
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

        // Cross-member host hijack rejected on revoke, submitTurn, and DB triggers.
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
        const memberPoll = {
          kind: 'poll',
          workerId: memberWorkerId,
          roomStageAgents: ['codex', 'kimi', 'agy'],
          capabilities: {
            agents: ['codex'],
            checkedAt: new Date().toISOString(),
            hostKind: 'desktop' as const,
            dispatchProtocolV2: true
          }
        }
        await postHost(memberHost, memberPoll)

        const startRoomCli = async (conversationId: string, instruction: string) => {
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
                    hostId: memberHost.hostId,
                    stages: [{ agent: 'codex', instruction }]
                  }
                },
                memberToken
              )
            ).body
          )
          let claimed: { runId: string; contextToken: string } | null = null
          await expect
            .poll(
              async () => {
                const res = await (await postHost(memberHost, memberPoll)).json()
                claimed = res.job
                return Boolean(claimed?.runId)
              },
              { timeout: 15000 }
            )
            .toBe(true)
          const startRes = await fetch(f.base + API_PREFIX + '/room-cli/start', {
            method: 'POST',
            headers: { authorization: 'Bearer ' + claimed!.contextToken }
          })
          expect(startRes.status).toBe(200)
          expect((await postRoomMcp(claimed!.contextToken)).status).toBe(200)
          return { turn, claim: claimed! }
        }

        // Non-owner completes a room CLI turn on own paired host.
        const firstRun = await startRoomCli(privateRoom.id, 'summarize repo')
        expect(
          (
            await postHost(memberHost, {
              kind: 'room-result',
              workerId: memberWorkerId,
              runId: firstRun.claim.runId,
              answer: 'Member completed stage'
            })
          ).status
        ).toBe(200)
        await expect
          .poll(
            async () =>
              OperationSchemas.getTurn.output.parse(
                (await f.call('getTurn', { turnId: firstRun.turn.id }, memberToken)).body
              ).attempt.state.kind,
            { timeout: 15000 }
          )
          .toBe('completed')

        // Trigger 5: Requester cancellation (cancelTurn).
        const cancelledRun = await startRoomCli(privateRoom.id, 'to cancel')
        notifications.length = 0
        expect(
          (
            await f.call(
              'cancelTurn',
              {
                turnId: cancelledRun.turn.id,
                expectedAttemptId: cancelledRun.turn.attempt.id,
                requestId: randomUUID()
              },
              memberToken
            )
          ).status
        ).toBe(200)
        expect(
          (
            await postHost(memberHost, {
              kind: 'observe',
              workerId: memberWorkerId,
              runId: cancelledRun.claim.runId,
              verdict: 'live'
            })
          ).status
        ).toBe(409)
        const cancelledMcp = await postRoomMcp(cancelledRun.claim.contextToken)
        expect(cancelledMcp.status).toBe(409)
        expect(await cancelledMcp.json()).toMatchObject({ error: { code: 'run-revoked' } })
        expect(await (await postHost(memberHost, memberPoll)).json()).toMatchObject({
          job: null,
          abortRunIds: [cancelledRun.claim.runId],
          revokedRuns: [{ runId: cancelledRun.claim.runId, code: 'run-revoked' }]
        })
        expect(notifications.some((n) => n.channel === 'orca_room_stage')).toBe(true)
        const stageStop = async (id: string) =>
          (
            await f.database.pool.query<{ delivered: boolean; stopped: boolean }>(
              `SELECT revocation_delivered_at IS NOT NULL AS delivered,
                      revocation_stopped_at IS NOT NULL AS stopped
               FROM project_assistant.room_cli_stages WHERE id=$1`,
              [id]
            )
          ).rows[0]
        // Delivering the abort is not proof of a local stop; the host's stop-ack is.
        expect(await stageStop(cancelledRun.claim.runId)).toEqual({
          delivered: true,
          stopped: false
        })
        const stopAck = {
          kind: 'fail',
          workerId: memberWorkerId,
          runId: cancelledRun.claim.runId,
          evidence: 'Stopped locally after revocation: run-revoked'
        }
        expect((await postHost(memberHost, stopAck)).status).toBe(200)
        expect((await postHost(memberHost, stopAck)).status).toBe(200)
        expect(await stageStop(cancelledRun.claim.runId)).toEqual({ delivered: true, stopped: true })

        // Trigger 2: Private room access revoked (member still active in General).
        const roomRevokeRun = await startRoomCli(privateRoom.id, 'private work')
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
        const roomObserve = await postHost(memberHost, {
          kind: 'observe',
          workerId: memberWorkerId,
          runId: roomRevokeRun.claim.runId,
          verdict: 'live'
        })
        expect(roomObserve.status).toBe(403)
        expect(await roomObserve.json()).toMatchObject({
          error: { code: 'room-access-revoked' }
        })
        const roomMcp = await postRoomMcp(roomRevokeRun.claim.contextToken)
        expect(roomMcp.status).toBe(403)
        expect(await roomMcp.json()).toMatchObject({ error: { code: 'room-access-revoked' } })
        expect(await (await postHost(memberHost, memberPoll)).json()).toMatchObject({
          job: null,
          abortRunIds: [roomRevokeRun.claim.runId],
          revokedRuns: [{ runId: roomRevokeRun.claim.runId, code: 'room-access-revoked' }]
        })
        expect(notifications.some((n) => n.channel === 'orca_execution_revocation')).toBe(true)
        expect(
          await (
            await postHost(memberHost, { ...memberPoll, activeRunIds: [roomRevokeRun.claim.runId] })
          ).json()
        ).toMatchObject({ abortRunIds: [roomRevokeRun.claim.runId] })
        expect(await stageStop(roomRevokeRun.claim.runId)).toEqual({ delivered: true, stopped: false })
        // Absence from activeRunIds (e.g. after a crash/restart) never confirms a local stop; only explicit stop-ack does.
        await postHost(memberHost, { ...memberPoll, activeRunIds: [] })
        expect(await stageStop(roomRevokeRun.claim.runId)).toEqual({ delivered: true, stopped: false })
        expect(
          (
            await postHost(memberHost, {
              kind: 'fail',
              workerId: memberWorkerId,
              runId: roomRevokeRun.claim.runId,
              evidence: 'Stopped locally after revocation: room-access-revoked'
            })
          ).status
        ).toBe(200)
        expect(await stageStop(roomRevokeRun.claim.runId)).toEqual({ delivered: true, stopped: true })

        // Host remains active for General after private room eviction.
        const generalRun = await startRoomCli(generalRoom.id, 'general work')

        // Trigger 4: Host revoked (revokeExecutionHost) on General run.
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
        const revokedHostPoll = await postHost(memberHost, memberPoll)
        expect(revokedHostPoll.status).toBe(403)
        expect(await revokedHostPoll.json()).toMatchObject({ error: { code: 'host-revoked' } })
        const revokedHostMcp = await postRoomMcp(generalRun.claim.contextToken)
        expect(revokedHostMcp.status).toBe(403)
        expect(await revokedHostMcp.json()).toMatchObject({ error: { code: 'host-revoked' } })
        expect(notifications.some((n) => n.channel === 'orca_room_stage')).toBe(true)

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
        expect(notifications.some((n) => n.channel === 'orca_execution_revocation')).toBe(true)
        // Before the removed member's host sends stop-ack, the run stays revoked with stopConfirmed: false.
        expect(
          OperationSchemas.getPlanExecution.output.parse(
            (await f.call('getPlanExecution', { planId: plan.id, includeRevocation: true })).body
          ).runs.find((run) => run.runId === execDispatch.runId)
        ).toMatchObject({
          phase: 'claimed',
          revocation: { code: 'forbidden', stopConfirmed: false }
        })
        expect(
          OperationSchemas.getPlanExecution.output.parse(
            (await f.call('getPlanExecution', { planId: plan.id })).body
          ).runs.find((run) => run.runId === execDispatch.runId)
        ).not.toHaveProperty('revocation')
        // Non-ack or unknown-run fail calls remain rejected, while stop-ack on the revoked run is accepted.
        expect(
          (
            await postHost(memberHost2, {
              kind: 'fail',
              workerId: memberWorker2,
              runId: randomUUID(),
              evidence: 'Unrelated run'
            })
          ).status
        ).toBe(403)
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
        expect(
          OperationSchemas.getPlanExecution.output.parse(
            (await f.call('getPlanExecution', { planId: plan.id, includeRevocation: true })).body
          ).runs.find((run) => run.runId === execDispatch.runId)
        ).toMatchObject({
          phase: 'failed',
          revocation: { code: 'forbidden', stopConfirmed: true }
        })

        // Trigger 3: Project archive while a room CLI turn is active succeeds and revokes it.
        const ownerWorker = randomUUID()
        const ownerPoll = {
          kind: 'poll',
          workerId: ownerWorker,
          roomStageAgents: ['codex']
        }
        await postHost(ownerHost, ownerPoll)
        const archiveTurn = OperationSchemas.submitTurn.output.parse(
          (
            await f.call('submitTurn', {
              conversationId: generalRoom.id,
              requestId: randomUUID(),
              mode: { kind: 'chat' },
              text: '@codex archive target',
              roomCli: {
                version: 2,
                hostId: ownerHost.hostId,
                stages: [{ agent: 'codex', instruction: 'archive target' }]
              }
            })
          ).body
        )
        let archiveClaim: { runId: string; contextToken: string } | null = null
        await expect
          .poll(
            async () => {
              const res = await (await postHost(ownerHost, ownerPoll)).json()
              archiveClaim = res.job
              return Boolean(archiveClaim?.runId)
            },
            { timeout: 15000 }
          )
          .toBe(true)
        expect(
          (
            await fetch(f.base + API_PREFIX + '/room-cli/start', {
              method: 'POST',
              headers: { authorization: 'Bearer ' + archiveClaim!.contextToken }
            })
          ).status
        ).toBe(200)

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
        const archivedPoll = await postHost(ownerHost, ownerPoll)
        expect(archivedPoll.status).toBe(409)
        expect(await archivedPoll.json()).toMatchObject({ error: { code: 'project-archived' } })
        const archivedMcp = await postRoomMcp(archiveClaim!.contextToken)
        expect(archivedMcp.status).toBe(409)
        expect(await archivedMcp.json()).toMatchObject({ error: { code: 'project-archived' } })
        expect(
          OperationSchemas.getTurn.output.parse(
            (await f.call('getTurn', { turnId: archiveTurn.id })).body
          ).attempt.state
        ).toMatchObject({ kind: 'failed', error: { code: 'project-archived' } })
        expect(notifications.some((n) => n.channel === 'orca_room_stage')).toBe(true)
      } finally {
        listener.release()
        await f.close()
      }
    }, 60000)
  }
)
