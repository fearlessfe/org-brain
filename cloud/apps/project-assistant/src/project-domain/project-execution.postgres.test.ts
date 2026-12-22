import { randomUUID } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import {
  API_PREFIX,
  OperationSchemas,
  type WorkAction
} from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture, fixtureToken } from '../../test-support/backend-http-fixture.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'paired project execution',
  () => {
    it('claims once, reconciles contact loss, and submits the same report once for human acceptance', async () => {
      const repositoryUrl = 'ssh://git@git.example.test/team/project.git'
      const f = await createBackendHttpFixture({
        checkoutMention(text) {
          if (text.includes(repositoryUrl)) return { repositoryUrl }
          if (text.includes('release/edge')) return { branch: 'release/edge' }
          if (text.includes('release/next')) return { branch: 'release/next' }
        }
      })
      try {
        const project = OperationSchemas.createProject.output.parse(
          (await f.call('createProject', { requestId: randomUUID(), name: 'Execution' })).body
        )
        const room = OperationSchemas.createConversation.output.parse(
          (
            await f.call('createConversation', {
              requestId: randomUUID(),
              projectId: project.id,
              title: 'Work'
            })
          ).body
        )
        async function chat(text: string) {
          const turn = OperationSchemas.submitTurn.output.parse(
            (
              await f.call('submitTurn', {
                requestId: randomUUID(),
                conversationId: room.id,
                mode: { kind: 'chat' },
                text
              })
            ).body
          )
          await expect
            .poll(
              async () =>
                OperationSchemas.getTurn.output.parse(
                  (await f.call('getTurn', { turnId: turn.id })).body
                ).attempt.state.kind,
              { timeout: 20000 }
            )
            .toBe('completed')
        }
        await chat('Use repository ' + repositoryUrl)
        await chat('Use branch release/edge')
        await f.call('submitTurn', {
          requestId: randomUUID(),
          conversationId: room.id,
          mode: { kind: 'new-plan', title: 'Task' },
          text: 'Create a reproducible report'
        })
        await expect
          .poll(
            async () =>
              OperationSchemas.listPlans.output.parse(
                (await f.call('listPlans', { projectId: project.id })).body
              ).items.length,
            { timeout: 20000 }
          )
          .toBe(1)
        const plan = OperationSchemas.listPlans.output.parse(
          (await f.call('listPlans', { projectId: project.id })).body
        ).items[0]
        if (!plan) throw Error('Plan missing')
        let revision = 0
        async function work(action: WorkAction) {
          const response = await f.call('updatePlanWork', {
            requestId: randomUUID(),
            planId: plan?.id,
            version: 1,
            expectedRevision: revision,
            action
          })
          expect(response.status).toBe(200)
          revision++
        }
        await work({
          kind: 'approve',
          reason: 'Reviewed',
          criteria: ['Report includes verification']
        })
        await work({ kind: 'create-task' })
        await work({ kind: 'start' })
        const host = OperationSchemas.pairExecutionHost.output.parse(
          (await f.call('pairExecutionHost', { projectId: project.id, label: 'Test host' })).body
        )
        const dispatch = {
          requestId: randomUUID(),
          planId: plan.id,
          expectedRevision: revision,
          hostId: host.hostId,
          agent: 'codex'
        }
        expect((await f.call('dispatchPlanExecution', { ...dispatch, agent: 'pi' })).status).toBe(
          501
        )
        const [first, again] = await Promise.all([
          f.call('dispatchPlanExecution', dispatch),
          f.call('dispatchPlanExecution', dispatch)
        ])
        expect(first.status).toBe(200)
        expect(first).toEqual(again)
        const { runId } = OperationSchemas.dispatchPlanExecution.output.parse(first.body)
        const workerId = randomUUID()
        const hostCall = (body: Record<string, unknown>, connection = host) =>
          fetch(f.base + connection.endpoint, {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + connection.token,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({ workerId, ...body })
          })
        const a = await (await hostCall({ kind: 'poll' })).json()
        expect(a.job.runId).toBe(runId)
        const ctx = (token: string = a.job.contextToken) =>
          fetch(f.base + API_PREFIX + '/execution-context/mcp', {
            method: 'POST',
            headers: {
              Authorization: 'Bearer ' + token,
              'Content-Type': 'application/json'
            },
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'get_task_context', arguments: {} }
            })
          })
        await chat('Use branch release/next')
        const firstContext = await ctx()
        expect(firstContext.status).toBe(200)
        const dispatched = JSON.parse((await firstContext.json()).result.content[0].text)
        expect(dispatched).not.toHaveProperty('checkout')
        const manual = OperationSchemas.connectExecutionAgent.output.parse(
          (await f.call('connectExecutionAgent', { planId: plan.id, expectedRevision: revision }))
            .body
        )
        const manualContext = await (await ctx(manual.token)).json()
        expect(JSON.parse(manualContext.result.content[0].text)).not.toHaveProperty('checkout')
        expect(dispatched).not.toHaveProperty('rework')
        expect((await hostCall({ kind: 'poll', workerId: randomUUID() })).status).toBe(404)
        expect(await (await hostCall({ kind: 'poll' })).json()).toEqual(a)
        expect((await hostCall({ kind: 'observe', verdict: 'live', runId })).status).toBe(200)
        const runs = async () =>
          OperationSchemas.getPlanExecution.output.parse(
            (await f.call('getPlanExecution', { planId: plan.id })).body
          ).runs
        expect(await runs()).toMatchObject([{ phase: 'running', verdict: 'live' }])
        expect(
          (
            await f.call('dispatchPlanExecution', {
              ...dispatch,
              requestId: randomUUID(),
              replaceRunId: runId
            })
          ).status
        ).toBe(409)
        await f.database.pool.query(
          "UPDATE project_assistant.execution_runs SET last_observed=clock_timestamp()-interval '1 minute' WHERE id=$1",
          [runId]
        )
        expect(await runs()).toMatchObject([{ phase: 'running', verdict: 'unverifiable' }])
        expect(await (await hostCall({ kind: 'poll' })).json()).toEqual(a)
        const result = {
          kind: 'complete',
          runId,
          artifact: 'report.md',
          evidence: 'Compared reference output',
          gitDelivery: {
            worktreePath: '/task/worktree',
            branch: 'orca/task-report',
            baseSha: 'a'.repeat(40),
            headSha: 'b'.repeat(40),
            snapshotSha: 'd'.repeat(40),
            hasUncommittedChanges: true,
            reviewUrl: 'https://git.example.test/team/project/-/merge_requests/7'
          }
        }
        expect((await hostCall(result)).status).toBe(200)
        expect((await hostCall(result)).status).toBe(200)
        expect((await hostCall({ ...result, evidence: 'Mutated' })).status).toBe(409)
        expect(
          (
            await hostCall({
              ...result,
              gitDelivery: { ...result.gitDelivery, headSha: 'c'.repeat(40) }
            })
          ).status
        ).toBe(409)
        const legacy = OperationSchemas.getPlanWork.output.parse(
          (await f.call('getPlanWork', { planId: plan.id, includeGitDelivery: true })).body
        )
        expect(
          legacy.events.find((event) => event.revision === legacy.submission)?.gitDelivery
        ).not.toHaveProperty('snapshotSha')
        const rich = OperationSchemas.getPlanWork.output.parse(
          (
            await f.call('getPlanWork', {
              planId: plan.id,
              includeGitDelivery: true,
              includeDeliverySnapshot: true
            })
          ).body
        )
        expect(
          rich.events.find((event) => event.revision === rich.submission)?.gitDelivery
        ).toEqual(result.gitDelivery)
        expect(await runs()).toMatchObject([
          { phase: 'submitted', verdict: 'exited', artifact: 'report.md' }
        ])
        const submitted = OperationSchemas.getPlanWork.output.parse(
          (await f.call('getPlanWork', { planId: plan.id })).body
        )
        expect(submitted.revision).toBe(++revision)
        expect(submitted.events[0]).not.toHaveProperty('gitDelivery')
        expect(submitted.stage).toBe('submitted')
        const scope = { projectId: project.id, planId: plan.id }
        const review = OperationSchemas.getContributionReview.output.parse(
          (await f.call('getContributionReview', scope)).body
        )
        expect(review.automatedSubmissions).toContain(revision)
        expect(
          (
            await f.call('updateContributionReview', {
              ...scope,
              requestId: randomUUID(),
              action: {
                kind: 'rate',
                version: 1,
                source: { kind: 'work', revision },
                dimension: 'delivery',
                grade: 'meets',
                reason: 'Agent output'
              }
            })
          ).status
        ).toBe(404)
        expect((await ctx()).status).toBe(401)
        await work({
          kind: 'inspect',
          submission: revision,
          checks: [
            { criterion: 'Report includes verification', passed: false, note: 'Add examples' }
          ]
        })
        await work({ kind: 'start' })
        const caps = { agents: ['codex'], checkedAt: new Date().toISOString(), rework: true }
        await hostCall({ kind: 'poll', capabilities: caps })
        const preview = OperationSchemas.getPlanExecution.output.parse(
          (await f.call('getPlanExecution', { planId: plan.id, includeCheckout: true })).body
        ).configuration
        expect(preview).toMatchObject({
          source: 'conversation',
          effective: { repositoryUrl, branch: 'release/edge' },
          previous: { runId, hostId: host.hostId, canResume: true }
        })
        const setPlan = await f.call('setPlanCheckout', {
          planId: plan.id,
          requestId: randomUUID(),
          expected: null,
          checkout: { branch: 'main' }
        })
        expect(setPlan.status).toBe(200)
        const next = await f.call('dispatchPlanExecution', {
          ...dispatch,
          requestId: randomUUID(),
          expectedRevision: revision
        })
        expect(next.status).toBe(200)
        const retry = await (await hostCall({ kind: 'poll', capabilities: caps })).json()
        expect(retry.job.start).toEqual({ kind: 'worktree', runId })
        expect(retry.job.runId).not.toBe(runId)
        const returnedContext = await (await ctx(retry.job.contextToken)).json()
        expect(JSON.parse(returnedContext.result.content[0].text)).not.toHaveProperty('checkout')
        expect(JSON.parse(returnedContext.result.content[0].text).rework).toEqual({
          submission: submitted.revision,
          artifact: result.artifact,
          evidence: result.evidence,
          failedChecks: [{ criterion: 'Report includes verification', note: 'Add examples' }]
        })
        expect(
          (await hostCall({ kind: 'fail', runId: retry.job.runId, evidence: 'Failed to run' }))
            .status
        ).toBe(200)
        const executor = randomUUID()
        const executorToken = await fixtureToken(f.secret, executor)
        const member = async (action: unknown) =>
          expect(
            (
              await f.call('updateContributionReview', {
                ...scope,
                requestId: randomUUID(),
                action
              })
            ).status
          ).toBe(200)
        await member({ kind: 'add-member', subject: executor })
        await member({ kind: 'assign', executor, reviewer: f.subject })
        expect(
          (
            await f.call(
              'dispatchPlanExecution',
              {
                ...dispatch,
                requestId: randomUUID(),
                expectedRevision: revision
              },
              executorToken
            )
          ).status
        ).toBe(403)
        const executorHost = OperationSchemas.pairExecutionHost.output.parse(
          (
            await f.call(
              'pairExecutionHost',
              { projectId: project.id, label: 'Executor host' },
              executorToken
            )
          ).body
        )
        const replacement = await f.call(
          'dispatchPlanExecution',
          {
            ...dispatch,
            hostId: executorHost.hostId,
            requestId: randomUUID(),
            expectedRevision: revision
          },
          executorToken
        )
        expect(replacement.status).toBe(200)
        const oldJob = (
          await (await hostCall({ kind: 'poll', capabilities: caps }, executorHost)).json()
        ).job
        expect(
          (await hostCall({ kind: 'observe', runId: oldJob.runId, verdict: 'live' }, executorHost))
            .status
        ).toBe(200)
        await member({ kind: 'assign', executor: f.subject, reviewer: f.subject })
        await member({ kind: 'assign', executor, reviewer: f.subject })
        expect(await runs()).toContainEqual(
          expect.objectContaining({
            runId: oldJob.runId,
            phase: 'running',
            verdict: 'unverifiable'
          })
        )
        expect((await hostCall({ ...result, runId: oldJob.runId }, executorHost)).status).toBe(409)
        expect(await (await hostCall({ kind: 'poll' }, executorHost)).json()).toEqual({ job: null })

        const capabilities = { agents: ['codex'], checkedAt: '2026-11-26T01:00:00.000Z' }
        const fullCapabilities = {
          ...capabilities,
          hostKind: 'desktop' as const,
          dispatchProtocolV2: true,
          readyRepositoryIds: [randomUUID()]
        }
        await hostCall({ kind: 'poll', capabilities: fullCapabilities })
        expect((await f.call('listExecutionHosts', { projectId: project.id })).body).toEqual({
          hosts: [{ id: host.hostId, label: 'Test host', lastSeen: expect.any(String) }]
        })
        expect(
          (await f.call('listExecutionHosts', { projectId: project.id, includeCapabilities: true }))
            .body
        ).toEqual({
          canReassign: true,
          hosts: [
            { id: host.hostId, label: 'Test host', lastSeen: expect.any(String), capabilities }
          ]
        })
        expect(
          (
            await f.call('listExecutionHosts', {
              projectId: project.id,
              includeCapabilities: true,
              includeProtocolCapabilities: true
            })
          ).body
        ).toMatchObject({ canReassign: true, hosts: [{ capabilities: fullCapabilities }] })
        const reassign = {
          ...dispatch,
          expectedRevision: revision,
          replaceRunId: oldJob.runId,
          requestId: randomUUID()
        }
        expect((await f.call('dispatchPlanExecution', { ...reassign, agent: 'kimi' })).status).toBe(
          501
        )
        const [reassigned, replay] = await Promise.all([
          f.call('dispatchPlanExecution', reassign),
          f.call('dispatchPlanExecution', reassign)
        ])
        expect(reassigned.status).toBe(200)
        expect(replay).toEqual(reassigned)
        expect(
          (await f.call('dispatchPlanExecution', { ...reassign, requestId: randomUUID() })).status
        ).toBe(409)
        expect((await hostCall({ ...result, runId: oldJob.runId })).status).toBe(404)
        expect((await hostCall({ ...result, runId: oldJob.runId }, executorHost)).status).toBe(409)
        const newRun = OperationSchemas.dispatchPlanExecution.output.parse(reassigned.body)
        expect((await (await hostCall({ kind: 'poll', capabilities })).json()).job.runId).toBe(
          newRun.runId
        )
        expect(
          (await hostCall({ kind: 'fail', runId: newRun.runId, evidence: 'Attempt ended' })).status
        ).toBe(200)

        await f.call('submitTurn', {
          requestId: randomUUID(),
          conversationId: room.id,
          mode: { kind: 'new-plan', title: 'Another task' },
          text: 'Start an independent plan'
        })
        const anotherPlan = async () =>
          OperationSchemas.listPlans.output
            .parse((await f.call('listPlans', { projectId: project.id })).body)
            .items.find((value) => value.id !== plan.id)
        await expect.poll(anotherPlan, { timeout: 20000 }).toBeDefined()
        const another = await anotherPlan()
        if (!another) throw Error('Second plan missing')
        const actions: WorkAction[] = [
          { kind: 'approve', criteria: ['Scope', 'Risks', 'Summary'], reason: 'Approved' },
          { kind: 'create-task' },
          { kind: 'start' }
        ]
        for (const [index, action] of actions.entries()) {
          expect(
            (
              await f.call('updatePlanWork', {
                requestId: randomUUID(),
                planId: another.id,
                version: 1,
                expectedRevision: index,
                action
              })
            ).status
          ).toBe(200)
        }
        const queued = OperationSchemas.dispatchPlanExecution.output.parse(
          (
            await f.call('dispatchPlanExecution', {
              ...dispatch,
              planId: another.id,
              requestId: randomUUID(),
              expectedRevision: actions.length
            })
          ).body
        )
        expect((await (await hostCall({ kind: 'poll' })).json()).job.runId).toBe(queued.runId)
        const replacementHost = OperationSchemas.pairExecutionHost.output.parse(
          (await f.call('pairExecutionHost', { projectId: project.id, label: 'Replacement host' }))
            .body
        )
        const reassignClaim = (replaceRunId: string, hostId: string) =>
          f.call('dispatchPlanExecution', {
            planId: another.id,
            expectedRevision: actions.length,
            agent: 'codex',
            hostId,
            replaceRunId,
            requestId: randomUUID()
          })
        expect((await f.call('getPlanExecution', { planId: another.id })).body).toMatchObject({
          runs: [{ runId: queued.runId, phase: 'claimed', verdict: 'live' }]
        })
        expect((await reassignClaim(queued.runId, replacementHost.hostId)).status).toBe(409)
        await f.database.pool.query(
          "UPDATE project_assistant.execution_runs SET last_observed=clock_timestamp()-interval '1 minute' WHERE id=$1",
          [queued.runId]
        )
        const resumed = await reassignClaim(queued.runId, replacementHost.hostId)
        expect(resumed.status).toBe(200)
        const resumedJob = OperationSchemas.dispatchPlanExecution.output.parse(resumed.body)
        expect((await (await hostCall({ kind: 'poll' }, replacementHost)).json()).job.runId).toBe(
          resumedJob.runId
        )
        expect(
          (
            await f.call('revokeExecutionHost', {
              projectId: project.id,
              hostId: replacementHost.hostId
            })
          ).status
        ).toBe(200)
        expect(await (await hostCall({ kind: 'poll' }, replacementHost)).json()).toMatchObject({
          error: { code: 'host-revoked' }
        })
        expect((await hostCall({ kind: 'poll' }, replacementHost)).status).toBe(403)
        expect((await reassignClaim(resumedJob.runId, host.hostId)).status).toBe(200)
        expect((await f.call('getPlanExecution', { planId: another.id })).body).toMatchObject({
          runs: [
            { hostId: host.hostId, phase: 'queued' },
            { runId: resumedJob.runId, phase: 'failed', verdict: 'unverifiable' },
            { runId: queued.runId, phase: 'failed', verdict: 'unverifiable' }
          ]
        })
        const pairPoll = {
          kind: 'poll',
          supportsVerification: true,
          supportsParallel: true,
          capabilities: { ...capabilities, agents: ['codex', 'claude'] }
        }
        const previouslyQueued = (await (await hostCall(pairPoll)).json()).job
        await hostCall({
          kind: 'fail',
          runId: previouslyQueued.runId,
          evidence: 'Switch to paired agents'
        })
        const team = {
          ...dispatch,
          planId: another.id,
          requestId: randomUUID(),
          expectedRevision: actions.length,
          verifier: 'claude'
        }
        const sections = [
          { agent: 'codex', dependsOn: [] },
          { agent: 'claude', dependsOn: [] },
          { agent: 'codex', dependsOn: [0, 1] }
        ]
        const dispatchSections = async (retryOf?: string) => {
          const response = await f.call('dispatchPlanExecution', {
            ...team,
            requestId: randomUUID(),
            start: 'fresh',
            checkout: {},
            parallel: { sections, retryOf }
          })
          expect(response.status).toBe(200)
          return (await (await hostCall(pairPoll)).json()).job
        }
        const initial = await dispatchSections()
        const startedAt = '2026-01-01T00:00:00.000Z'
        const done = {
          state: 'done',
          startedAt,
          finishedAt: '2026-01-01T00:01:00.000Z',
          text: 'Scope'
        }
        const failed = { state: 'failed', startedAt, reason: 'Agent exited' }
        const waiting = { state: 'waiting' }
        const incomplete = {
          runId: initial.runId,
          kind: 'complete',
          artifact: 'Partial',
          evidence: 'Partial',
          verification: { agent: 'claude', findings: 'Partial' }
        }
        expect((await hostCall({ ...incomplete, progress: [done, failed, done] })).status).toBe(400)
        expect((await hostCall({ ...incomplete, progress: [done, failed, waiting] })).status).toBe(
          400
        )
        expect(
          (
            await hostCall({
              kind: 'fail',
              runId: initial.runId,
              progress: [done, failed, waiting],
              evidence: 'Partial'
            })
          ).status
        ).toBe(200)
        const sectionRetry = await dispatchSections(initial.runId)
        expect(sectionRetry.parallel.progress).toEqual([done, waiting, waiting])
        expect(
          (
            await hostCall({
              kind: 'observe',
              runId: sectionRetry.runId,
              verdict: 'live',
              progress: [waiting, waiting, waiting]
            })
          ).status
        ).toBe(409)
        await hostCall({ kind: 'fail', runId: sectionRetry.runId, evidence: 'Stopped' })
        expect((await f.call('dispatchPlanExecution', team)).status).toBe(200)
        const { job } = await (await hostCall(pairPoll)).json()
        expect(job).toMatchObject({ agent: 'codex', verifier: 'claude' })
        const delivery = {
          kind: 'complete',
          runId: job.runId,
          artifact: 'report.md',
          evidence: 'Implemented'
        }
        expect((await hostCall(delivery)).status).toBe(400)
        const signedOff = {
          ...delivery,
          verification: { agent: 'claude', findings: 'Read report' }
        }
        expect((await hostCall(signedOff)).status).toBe(200)
        expect((await hostCall(signedOff)).status).toBe(200)
        expect(
          (await f.call('getPlanExecution', { planId: another.id, includeVerification: true })).body
        ).toMatchObject({
          runs: expect.arrayContaining([
            expect.objectContaining({
              verifier: 'claude',
              phase: 'submitted',
              evidence: '[codex] Implemented\n\n[claude] Read report'
            })
          ])
        })
      } finally {
        await f.close()
      }
    }, 30000)
  }
)
