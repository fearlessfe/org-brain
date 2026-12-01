import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  OperationSchemas,
  type ContextProposal,
  type Turn
} from '@orca-cloud/project-assistant-contract'
import { createBackendHttpFixture, fixtureToken } from '../../test-support/backend-http-fixture.js'

const enabled = Boolean(process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)
describe.skipIf(!enabled)('context extraction transactions', { timeout: 30_000 }, () => {
  let fixture: Awaited<ReturnType<typeof createBackendHttpFixture>>
  beforeAll(async () => {
    fixture = await createBackendHttpFixture()
  })
  afterAll(async () => {
    await fixture?.close()
  })
  async function start(
    text: string,
    plan = false,
    extraction?: Parameters<typeof fixture.setExtraction>[0]
  ) {
    const project = OperationSchemas.createProject.output.parse(
      (await fixture.call('createProject', { requestId: randomUUID(), name: 'P08' })).body
    )
    const conversation = OperationSchemas.createConversation.output.parse(
      (
        await fixture.call('createConversation', {
          projectId: project.id,
          requestId: randomUUID(),
          title: 'P08'
        })
      ).body
    )
    fixture.setExtraction(
      extraction ??
        (({ context, newMessage }) => ({
          kind: 'patch',
          disposition: 'explicit',
          baseVersion: context.version,
          mode: { kind: 'chat' },
          patch: [
            {
              kind: 'add',
              category: 'constraint',
              text: '只做桌面端',
              source: { kind: 'message', messageId: newMessage.id }
            }
          ]
        }))
    )
    const turn = OperationSchemas.submitTurn.output.parse(
      (
        await fixture.call('submitTurn', {
          conversationId: conversation.id,
          requestId: randomUUID(),
          text,
          mode: plan ? { kind: 'new-plan', title: 'Desktop plan' } : { kind: 'chat' }
        })
      ).body
    )
    return { project, conversation, turn }
  }
  async function wait(turn: Turn) {
    await expect
      .poll(
        async () =>
          OperationSchemas.getTurn.output.parse(
            (await fixture.call('getTurn', { turnId: turn.id })).body
          ).attempt.state.kind,
        { timeout: 20_000 }
      )
      .toSatisfy((state: string) =>
        ['completed', 'failed', 'cancelled', 'interrupted'].includes(state)
      )
    return OperationSchemas.getTurn.output.parse(
      (await fixture.call('getTurn', { turnId: turn.id })).body
    )
  }
  async function context(projectId: string) {
    return OperationSchemas.getContext.output.parse(
      (await fixture.call('getContext', { projectId })).body
    )
  }
  async function proposals(projectId: string) {
    return OperationSchemas.listProposals.output.parse(
      (await fixture.call('listProposals', { projectId, limit: 100 })).body
    ).items
  }
  async function resolve(
    proposal: ContextProposal,
    decision: 'accept' | 'reject',
    requestId = randomUUID(),
    expectedVersion = proposal.baseVersion
  ) {
    return fixture.call('resolveProposal', {
      proposalId: proposal.id,
      decision,
      requestId,
      expectedVersion
    })
  }
  it('saves before generating a plan, snapshots the new version and emits a durable receipt', async () => {
    const { project, turn } = await start('记住：只做桌面端；并生成方案', true)
    expect((await wait(turn)).attempt.state.kind).toBe('completed')
    expect(await context(project.id)).toMatchObject({
      version: 1,
      entries: [{ text: '只做桌面端', source: { messageId: turn.messageId } }]
    })
    const rows = await fixture.database.pool.query(
      'SELECT payload FROM project_assistant.context_snapshots WHERE attempt_id=$1',
      [turn.attempt.id]
    )
    expect(rows.rows[0]?.payload).toMatchObject({
      context: { version: 1, entries: [{ text: '只做桌面端' }] }
    })
    expect(JSON.stringify(rows.rows[0]?.payload.input)).toContain('只做桌面端')
    const plans = OperationSchemas.listPlans.output.parse(
      (await fixture.call('listPlans', { projectId: project.id, limit: 100 })).body
    )
    expect(plans.items).toMatchObject([{ contextVersion: 1 }])
    const events = await fixture.database.pool.query(
      "SELECT event FROM project_assistant.turn_events WHERE turn_id=$1 AND event->>'kind'='context-saved'",
      [turn.id]
    )
    expect(events.rows).toEqual([{ event: { kind: 'context-saved', version: 1 } }])
    expect(await proposals(project.id)).toEqual([])
  })
  it('omits private context from extraction and final model input in a different room', async () => {
    const { project, turn } = await start('记住：只做桌面端')
    expect((await wait(turn)).attempt.state.kind).toBe('completed')
    expect((await context(project.id)).entries.map((entry) => entry.text)).toEqual(['只做桌面端'])
    const general = OperationSchemas.listConversations.output
      .parse((await fixture.call('listConversations', { projectId: project.id })).body)
      .items.find((room) => room.title === 'General')
    if (!general) throw Error('Missing general room')
    fixture.setExtraction(({ context: view }) => {
      expect(view).toMatchObject({ version: 1, entries: [], change: { kind: 'initial' } })
      return { kind: 'none', mode: { kind: 'chat' } }
    })
    const next = OperationSchemas.submitTurn.output.parse(
      (
        await fixture.call('submitTurn', {
          conversationId: general.id,
          requestId: randomUUID(),
          text: 'What is our scope?',
          mode: { kind: 'chat' }
        })
      ).body
    )
    expect((await wait(next)).attempt.state.kind).toBe('completed')
    const saved = OperationSchemas.getTurnSnapshot.output.parse(
      (await fixture.call('getTurnSnapshot', { turnId: next.id })).body
    )
    expect(saved.context.entries).toEqual([])
    expect(JSON.stringify(saved.input)).not.toContain('只做桌面端')
  })

  it('keeps tentative context out of snapshots, accepts exactly once and rejects without saving', async () => {
    const { project, turn } = await start('也许第一版只做桌面端')
    expect((await wait(turn)).attempt.state.kind).toBe('completed')
    expect((await context(project.id)).version).toBe(0)
    expect(
      (
        await fixture.database.pool.query(
          "SELECT kind FROM project_assistant.project_changes WHERE project_id=$1 AND kind='proposal'",
          [project.id]
        )
      ).rows
    ).toHaveLength(1)
    expect(
      (
        await fixture.database.pool.query(
          'SELECT payload FROM project_assistant.context_snapshots WHERE attempt_id=$1',
          [turn.attempt.id]
        )
      ).rows[0]?.payload.context.entries
    ).toEqual([])

    const proposal = (await proposals(project.id))[0]
    if (!proposal) throw new Error('Missing proposal')
    const requestId = randomUUID()
    const accepted = await resolve(proposal, 'accept', requestId)
    expect(accepted.status).toBe(200)
    expect(accepted.body).toMatchObject({ status: 'accepted' })
    expect(await resolve(proposal, 'accept', requestId)).toEqual(accepted)
    expect(await resolve(proposal, 'accept')).toEqual(accepted)
    expect((await context(project.id)).version).toBe(1)
    expect(
      (
        await fixture.database.pool.query(
          'SELECT count(*)::int AS count FROM project_assistant.context_versions WHERE project_id=$1 AND version>0',
          [project.id]
        )
      ).rows[0]?.count
    ).toBe(1)
    const next = await start('也许只做桌面端')
    await wait(next.turn)
    const rejected = (await proposals(next.project.id))[0]
    if (!rejected) throw new Error('Missing rejection proposal')
    expect((await resolve(rejected, 'reject')).body).toMatchObject({ status: 'rejected' })
    expect((await context(next.project.id)).version).toBe(0)
  })
  it('never overwrites a manual edit when confirming an old proposal', async () => {
    const { project, turn } = await start('可能只做桌面端')
    await wait(turn)
    const proposal = (await proposals(project.id))[0]
    if (!proposal) throw new Error('Missing conflict proposal')
    expect(
      (
        await fixture.call('patchContext', {
          projectId: project.id,
          requestId: randomUUID(),
          expectedVersion: 0,
          patch: [
            { kind: 'add', category: 'constraint', text: '只做网页', source: { kind: 'manual' } }
          ]
        })
      ).status
    ).toBe(200)
    expect((await resolve(proposal, 'accept', randomUUID(), 1)).body).toMatchObject({
      status: 'conflicted'
    })
    expect(await context(project.id)).toMatchObject({ version: 1, entries: [{ text: '只做网页' }] })
  })
  it('protects confirmation and listing from another account', async () => {
    const { project, turn } = await start('可能只做桌面端')
    await wait(turn)
    const proposal = (await proposals(project.id))[0]
    if (!proposal) throw new Error('Missing proposal')
    const subject = randomUUID()
    const token = await fixtureToken(fixture.secret, subject)
    expect(
      (await fixture.call('listProposals', { projectId: project.id, limit: 100 }, token)).status
    ).toBe(404)
    expect(
      (
        await fixture.call(
          'resolveProposal',
          {
            proposalId: proposal.id,
            requestId: randomUUID(),
            expectedVersion: 0,
            decision: 'accept'
          },
          token
        )
      ).status
    ).toBe(404)
    await fixture.database.pool.query(
      "INSERT INTO project_assistant.project_members(project_id,subject,role,status) VALUES($1,$2,'member','active')",
      [project.id, subject]
    )
    const list = await fixture.call('listProposals', { projectId: project.id, limit: 100 }, token)
    expect(list.status).toBe(200)
    expect(list.body).toMatchObject({ items: [] })
    const requestId = randomUUID()
    expect((await resolve(proposal, 'reject', requestId)).body).toMatchObject({
      status: 'rejected'
    })
    expect(
      (
        await fixture.call(
          'resolveProposal',
          {
            proposalId: proposal.id,
            requestId: randomUUID(),
            expectedVersion: 0,
            decision: 'reject'
          },
          token
        )
      ).status
    ).toBe(404)
    await fixture.database.pool.query(
      'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
      [proposal.messageId]
    )
    expect((await resolve(proposal, 'reject', requestId)).status).toBe(404)
    expect((await context(project.id)).version).toBe(0)
  })
  it('turns extraction based on a stale version into a proposal without overwriting an edit', async () => {
    const { project, turn } = await start(
      '记住：只做桌面端',
      false,
      async ({ context: base, newMessage }) => {
        expect(
          (
            await fixture.call('patchContext', {
              projectId: base.projectId,
              requestId: randomUUID(),
              expectedVersion: base.version,
              patch: [
                {
                  kind: 'add',
                  category: 'constraint',
                  text: '只做网页',
                  source: { kind: 'manual' }
                }
              ]
            })
          ).status
        ).toBe(200)
        return {
          kind: 'patch',
          disposition: 'explicit',
          baseVersion: base.version,
          mode: { kind: 'chat' },
          patch: [
            {
              kind: 'add',
              category: 'constraint',
              text: '只做桌面端',
              source: { kind: 'message', messageId: newMessage.id }
            }
          ]
        }
      }
    )
    expect((await wait(turn)).attempt.state.kind).toBe('completed')
    expect(await context(project.id)).toMatchObject({ version: 1, entries: [{ text: '只做网页' }] })
    expect(await proposals(project.id)).toMatchObject([{ status: 'pending', baseVersion: 0 }])
    const snapshot = (
      await fixture.database.pool.query(
        'SELECT payload FROM project_assistant.context_snapshots WHERE attempt_id=$1',
        [turn.attempt.id]
      )
    ).rows[0]?.payload
    expect(snapshot.context.entries).toMatchObject([{ text: '只做网页' }])
  })
  it.each(['记住：只做桌面端', '也许只做桌面端'])(
    'rejects a late extraction after stopping: %s',
    async (text) => {
      let begin: () => void = () => {
        throw new Error('Extraction gate missing')
      }
      let release: () => void = () => {
        throw new Error('Extraction release missing')
      }
      const started = new Promise<void>((resolve) => {
        begin = resolve
      })
      const blocked = new Promise<void>((resolve) => {
        release = resolve
      })
      const { project, turn } = await start(text, false, async ({ context: base, newMessage }) => {
        begin()
        await blocked
        return {
          kind: 'patch',
          disposition: 'explicit',
          baseVersion: base.version,
          mode: { kind: 'chat' },
          patch: [
            {
              kind: 'add',
              category: 'constraint',
              text: '只做桌面端',
              source: { kind: 'message', messageId: newMessage.id }
            }
          ]
        }
      })
      await started
      try {
        expect(
          (
            await fixture.call('cancelTurn', {
              turnId: turn.id,
              expectedAttemptId: turn.attempt.id,
              requestId: randomUUID()
            })
          ).status
        ).toBe(200)
      } finally {
        release()
      }
      await expect
        .poll(
          async () =>
            (
              await fixture.database.pool.query(
                'SELECT active FROM project_assistant.turns WHERE id=$1',
                [turn.id]
              )
            ).rows[0]?.active
        )
        .toBe(false)
      expect((await wait(turn)).attempt.state.kind).toBe('cancelled')
      expect((await context(project.id)).version).toBe(0)
      expect(await proposals(project.id)).toEqual([])
      expect(
        (
          await fixture.database.pool.query(
            'SELECT * FROM project_assistant.generation_effects WHERE turn_id=$1',
            [turn.id]
          )
        ).rows
      ).toEqual([])
    }
  )
  it('rolls back a failed save with no success receipt or generated answer', async () => {
    await fixture.database.pool
      .query(`CREATE FUNCTION project_assistant.p08_fail_save() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
      RAISE EXCEPTION 'P08 save rejected'; END; $$;
      CREATE TRIGGER p08_save_rejected BEFORE INSERT ON project_assistant.context_versions
      FOR EACH ROW WHEN (NEW.version > 0) EXECUTE FUNCTION project_assistant.p08_fail_save();`)
    try {
      const { project, turn } = await start('记住：只做桌面端')
      expect((await wait(turn)).attempt.state.kind).toBe('failed')
      expect((await context(project.id)).version).toBe(0)
      expect(
        (
          await fixture.database.pool.query(
            'SELECT * FROM project_assistant.generation_effects WHERE turn_id=$1',
            [turn.id]
          )
        ).rows
      ).toEqual([])
      expect(
        (
          await fixture.database.pool.query(
            "SELECT event FROM project_assistant.turn_events WHERE turn_id=$1 AND event->>'kind'='context-saved'",
            [turn.id]
          )
        ).rows
      ).toEqual([])
      expect(
        (
          await fixture.database.pool.query(
            'SELECT * FROM project_assistant.context_snapshots WHERE attempt_id=$1',
            [turn.attempt.id]
          )
        ).rows
      ).toEqual([])
    } finally {
      await fixture.database.pool.query(
        'DROP TRIGGER p08_save_rejected ON project_assistant.context_versions; DROP FUNCTION project_assistant.p08_fail_save()'
      )
    }
  })
  it('preserves a saved context after answer failure and skips extraction when retrying', async () => {
    fixture.setModelMode('length')
    let extractions = 0
    const { project, turn } = await start(
      '记住：只做桌面端',
      false,
      ({ context: base, newMessage }) => {
        extractions++
        return {
          kind: 'patch',
          disposition: 'explicit',
          baseVersion: base.version,
          mode: { kind: 'chat' },
          patch: [
            {
              kind: 'add',
              category: 'constraint',
              text: '只做桌面端',
              source: { kind: 'message', messageId: newMessage.id }
            }
          ]
        }
      }
    )
    expect((await wait(turn)).attempt.state.kind).toBe('failed')
    expect((await context(project.id)).version).toBe(1)
    fixture.setModelMode('complete')
    expect(
      (
        await fixture.call('retryTurn', {
          turnId: turn.id,
          expectedAttemptId: turn.attempt.id,
          requestId: randomUUID()
        })
      ).status
    ).toBe(200)
    expect((await wait(turn)).attempt.state.kind).toBe('completed')
    expect((await context(project.id)).entries).toHaveLength(1)
    expect(extractions).toBe(1)
  })
  it('paginates proposals once within their project and rejects a cursor from another project', async () => {
    const { project, conversation, turn } = await start('可能只做桌面端')
    await wait(turn)
    const next = OperationSchemas.submitTurn.output.parse(
      (
        await fixture.call('submitTurn', {
          conversationId: conversation.id,
          requestId: randomUUID(),
          text: '也许只做桌面端',
          mode: { kind: 'chat' }
        })
      ).body
    )
    await wait(next)
    const first = OperationSchemas.listProposals.output.parse(
      (
        await fixture.call('listProposals', {
          projectId: project.id,
          limit: 1
        })
      ).body
    )
    expect(first.items).toHaveLength(1)
    expect(first.nextCursor).not.toBeNull()
    const second = OperationSchemas.listProposals.output.parse(
      (
        await fixture.call('listProposals', {
          projectId: project.id,
          limit: 1,
          cursor: first.nextCursor
        })
      ).body
    )
    expect(second.items).toHaveLength(1)
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id)
    expect(second.nextCursor).toBeNull()
    const other = OperationSchemas.createProject.output.parse(
      (
        await fixture.call('createProject', {
          requestId: randomUUID(),
          name: 'Other project'
        })
      ).body
    )
    expect(
      (
        await fixture.call('listProposals', {
          projectId: other.id,
          limit: 1,
          cursor: first.nextCursor
        })
      ).status
    ).toBe(400)
  })
  it('does not reinterpret a previous none extraction after a failed answer and manual edit', async () => {
    fixture.setModelMode('length')
    let extractions = 0
    const { project, turn } = await start(
      '记住：只做桌面端',
      false,
      ({ context: base, newMessage }) => {
        extractions++
        if (extractions === 1) return { kind: 'none', mode: { kind: 'chat' } }
        const entry = base.entries[0]
        if (!entry) throw new Error('Missing manually corrected context')
        return {
          kind: 'patch',
          disposition: 'explicit',
          baseVersion: base.version,
          mode: { kind: 'chat' },
          patch: [
            {
              kind: 'replace',
              entryId: entry.id,
              text: '只做桌面端',
              source: { kind: 'message', messageId: newMessage.id }
            }
          ]
        }
      }
    )
    expect((await wait(turn)).attempt.state.kind).toBe('failed')
    const edited = OperationSchemas.patchContext.output.parse(
      (
        await fixture.call('patchContext', {
          projectId: project.id,
          requestId: randomUUID(),
          expectedVersion: 0,
          patch: [
            { kind: 'add', category: 'constraint', text: '只做网页', source: { kind: 'manual' } }
          ]
        })
      ).body
    )
    expect(edited.version).toBe(1)
    fixture.setModelMode('complete')
    expect(
      (
        await fixture.call('retryTurn', {
          turnId: turn.id,
          expectedAttemptId: turn.attempt.id,
          requestId: randomUUID()
        })
      ).status
    ).toBe(200)
    expect((await wait(turn)).attempt.state.kind).toBe('completed')
    expect(await context(project.id)).toEqual(edited)
    expect(extractions).toBe(1)
    expect(
      (
        await fixture.database.pool.query(
          'SELECT kind FROM project_assistant.generation_effects WHERE turn_id=$1',
          [turn.id]
        )
      ).rows
    ).toEqual([{ kind: 'extraction' }])
    expect(
      (
        await fixture.database.pool.query(
          "SELECT event FROM project_assistant.turn_events WHERE turn_id=$1 AND event->>'kind'='context-saved'",
          [turn.id]
        )
      ).rows
    ).toEqual([])
    const snapshots = (
      await fixture.database.pool.query(
        'SELECT payload FROM project_assistant.context_snapshots WHERE attempt_id=$1',
        [(await wait(turn)).attempt.id]
      )
    ).rows
    expect(snapshots[0]?.payload.context).toEqual(edited)
  })
})
