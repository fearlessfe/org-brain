import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'

const scenarioSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]{1,80}$/),
    projectName: z.string().min(1).max(200),
    initialMessage: z.string().min(1).max(12000),
    contextTerms: z.array(z.string().min(1)).min(1),
    planRequest: z.string().min(1).max(4000),
    planTerms: z.array(z.string().min(1)).min(1),
    revisionRequest: z.string().min(1).max(4000),
    repetitions: z.number().int().min(1).max(3).default(3),
    acceptanceBaseline: z.string().min(1).max(16000).optional(),
    tentativeMessage: z.string().min(1).max(2000).optional(),
    revisionContextTerm: z.string().min(1).max(2000).optional()
  })
  .strict()

const synthetic = {
  id: 'synthetic',
  repetitions: 3,
  projectName: 'Synthetic P14 project',
  initialMessage: '记住：第一版只做桌面端，不做移动端。请简短确认。',
  contextTerms: ['桌面'],
  planRequest: '按已保存的范围生成一个简短方案，包含实现步骤、验收标准和未知事项。',
  planTerms: ['桌面'],
  revisionRequest: '修订方案：把实现步骤拆得更细，保持当前已确认范围。'
}

export async function loadBusinessScenario(env = process.env) {
  if (!env.PROJECT_ASSISTANT_REAL_BUSINESS_CASE_FILE)
    return { definition: synthetic, artifacts: null }
  try {
    const definition = scenarioSchema.parse(
      JSON.parse(await readFile(env.PROJECT_ASSISTANT_REAL_BUSINESS_CASE_FILE, 'utf8'))
    )
    if (!env.PROJECT_ASSISTANT_REAL_BUSINESS_ARTIFACT_DIR) throw new Error('missing-directory')
    const artifacts = join(
      env.PROJECT_ASSISTANT_REAL_BUSINESS_ARTIFACT_DIR,
      `${definition.id}-${randomUUID()}`
    )
    await mkdir(artifacts, { recursive: true, mode: 0o700 })
    await writeFile(join(artifacts, 'scenario.json'), JSON.stringify(definition, null, 2), {
      mode: 0o600
    })
    return { definition, artifacts }
  } catch {
    throw new Error('invalid-private-business-scenario')
  }
}

export async function saveBusinessArtifact(scenario, filename, content) {
  if (scenario.artifacts)
    await writeFile(join(scenario.artifacts, filename), content, { mode: 0o600 })
}

function assertTerms(value, terms, reason) {
  for (const term of terms) assert(value.includes(term), reason)
}

function assertDocument(markdown, terms) {
  assert.match(markdown, /^# /, 'plan-must-start-with-markdown-heading')
  assert(markdown.includes('\n'), 'plan-must-have-real-line-breaks')
  assertTerms(markdown, terms, 'plan-missing-required-topic')
}

export async function runBusinessScenario({
  scenario,
  repetition,
  call,
  turn,
  restart,
  requests,
  record
}) {
  const { definition: value, artifacts } = scenario
  const project = await call('createProject', { requestId: randomUUID(), name: value.projectName })
  const conversation = await call('createConversation', {
    projectId: project.id,
    requestId: randomUUID(),
    title: 'Decisions'
  })
  const saved = await turn(conversation.id, value.initialMessage, { kind: 'chat' })
  let context = await call('getContext', { projectId: project.id })
  await saveBusinessArtifact(
    scenario,
    `round-${repetition}-initial-context.json`,
    JSON.stringify(context, null, 2)
  )
  await saveBusinessArtifact(
    scenario,
    `round-${repetition}-initial-proposals.json`,
    JSON.stringify(await call('listProposals', { projectId: project.id, limit: 100 }), null, 2)
  )
  assert(context.version > 0, 'explicit-context-not-saved')
  assertTerms(JSON.stringify(context.entries), value.contextTerms, 'context-missing-required-fact')
  assert(
    context.entries.every(
      (entry) => entry.source.kind === 'message' && entry.source.messageId === saved.messageId
    ),
    'context-source-not-original-message'
  )
  record('A02-context-persisted', { repetition, version: context.version })

  if (value.acceptanceBaseline) {
    context = await call('patchContext', {
      projectId: project.id,
      requestId: randomUUID(),
      expectedVersion: context.version,
      patch: [
        {
          kind: 'add',
          category: 'constraint',
          text: value.acceptanceBaseline,
          source: { kind: 'manual' }
        }
      ]
    })
    assert(
      context.entries.some(
        (entry) => entry.source.kind === 'manual' && entry.text === value.acceptanceBaseline
      )
    )
    record('acceptance-baseline-persisted', { repetition, contextVersion: context.version })
  }

  if (value.tentativeMessage) {
    const tentative = await turn(conversation.id, value.tentativeMessage, { kind: 'chat' })
    assert.deepEqual(await call('getContext', { projectId: project.id }), context)
    const proposals = await call('listProposals', { projectId: project.id, limit: 100 })
    assert(
      proposals.items
        .filter((item) => item.messageId === tentative.messageId)
        .every((item) => item.status === 'pending')
    )
    record('A04-tentative-discussion-not-saved', {
      repetition,
      pendingProposals: proposals.items.length
    })
  }

  await restart()
  assert.deepEqual(await call('getContext', { projectId: project.id }), context)
  const next = await call('createConversation', {
    projectId: project.id,
    requestId: randomUUID(),
    title: 'Planning'
  })
  const before = requests.length
  await turn(next.id, value.planRequest, { kind: 'new-plan', title: 'MVP acceptance plan' })
  const plans = await call('listPlans', { projectId: project.id, limit: 100 })
  assert.equal(plans.items.length, 1)
  const planId = plans.items[0].id
  const v1 = await call('getPlanVersion', { planId, version: 1 })
  await saveBusinessArtifact(scenario, `round-${repetition}-v1.md`, v1.markdown)
  const snapshot1 = await call('getSnapshot', { snapshotId: v1.snapshotId })
  await saveBusinessArtifact(
    scenario,
    `round-${repetition}-snapshot1.json`,
    JSON.stringify(snapshot1, null, 2)
  )
  assert.deepEqual(snapshot1.context, context)
  assertTerms(JSON.stringify(snapshot1.input), value.contextTerms, 'snapshot-missing-context')
  assert(
    requests
      .slice(before)
      .some(
        (body) =>
          body.stream === true &&
          value.contextTerms.every((term) => JSON.stringify(body).includes(term))
      ),
    'provider-input-missing-context'
  )
  assertDocument(v1.markdown, value.planTerms)
  record('A03-provider-input-and-plan', {
    repetition,
    contextVersion: v1.contextVersion,
    memory: snapshot1.memory.kind
  })

  await turn(next.id, value.revisionRequest, {
    kind: 'revise-plan',
    planId,
    expectedPlanVersion: 1
  })
  const v2 = await call('getPlanVersion', { planId, version: 2 })
  await saveBusinessArtifact(scenario, `round-${repetition}-v2.md`, v2.markdown)
  const snapshot2 = await call('getSnapshot', { snapshotId: v2.snapshotId })
  await saveBusinessArtifact(
    scenario,
    `round-${repetition}-snapshot2.json`,
    JSON.stringify(snapshot2, null, 2)
  )
  const revisedContext = await call('getContext', { projectId: project.id })
  assert.equal(v2.version, 2)
  assertDocument(v2.markdown, value.planTerms)
  if (value.revisionContextTerm) {
    assert(revisedContext.version > context.version, 'same-turn-context-not-updated')
    assertTerms(
      JSON.stringify(revisedContext.entries),
      [value.revisionContextTerm],
      'same-turn-context-missing-fact'
    )
    assert.equal(snapshot2.context.version, revisedContext.version)
    assert.equal(v2.contextVersion, revisedContext.version)
    assertTerms(
      JSON.stringify(snapshot2.input),
      [value.revisionContextTerm],
      'same-turn-input-missing-fact'
    )
    record('A08-same-turn-context-and-plan', { repetition, contextVersion: revisedContext.version })
  }
  assert.deepEqual(await call('getPlanVersion', { planId, version: 1 }), v1)
  assert.equal((await call('listPlanVersions', { planId, limit: 100 })).items.length, 2)
  record('A09-immutable-revision', { repetition })
  if (artifacts) {
    for (const [name, content] of [
      ['v1.md', v1.markdown],
      ['v2.md', v2.markdown],
      [
        'evidence.json',
        JSON.stringify(
          {
            context,
            revisedContext,
            v1,
            v2,
            snapshot1,
            snapshot2,
            providerRequests: requests.slice(before)
          },
          null,
          2
        )
      ]
    ])
      await writeFile(join(artifacts, `round-${repetition}-${name}`), content, { mode: 0o600 })
    record('private-review-artifacts-saved', { repetition, scenario: value.id })
  } else {
    console.log(
      JSON.stringify({
        name: 'synthetic-plan-for-review',
        repetition,
        v1: v1.markdown,
        v2: v2.markdown
      })
    )
  }
  return { projectId: project.id, planId, context: revisedContext, v1, v2 }
}
