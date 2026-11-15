import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createCheckpointModel } from '../dist/conversation-history/checkpoint-model.js'
import {
  checkpointInput,
  checkCheckpointContent,
  CheckpointSchema
} from '../dist/conversation-history/checkpoint-contract.js'
import { parseModelConfiguration } from '../dist/conversation-agent/model-configuration.js'
import { ConversationSchema, MessageSchema } from '@orca-cloud/project-assistant-contract'
const configuration = parseModelConfiguration({
  apiKey: process.env.PROJECT_ASSISTANT_ANTHROPIC_API_KEY,
  model: process.env.PROJECT_ASSISTANT_MODEL,
  baseUrl: process.env.PROJECT_ASSISTANT_ANTHROPIC_BASE_URL,
  timeoutMs: 120000
})
const projectId = randomUUID(),
  conversationId = randomUUID(),
  subject = randomUUID()
const conversation = ConversationSchema.parse({
  id: conversationId,
  projectId,
  title: 'Synthetic continuity validation',
  threadId: `proof:${conversationId}`,
  resourceId: `proof:${conversationId}`,
  createdAt: new Date().toISOString()
})
let sequence = 0,
  serial = 0
const event = (question, answer) => {
  const turnId = randomUUID(),
    attemptId = randomUUID()
  const message = (text, author) =>
    MessageSchema.parse({
      id: randomUUID(),
      conversationId,
      turnId,
      text,
      author,
      sequence: ++sequence,
      createdAt: new Date().toISOString()
    })
  return {
    id: ++serial,
    attemptId,
    messages: [
      message(question, { kind: 'user', subject }),
      message(answer, { kind: 'assistant', assistantId: 'proof' })
    ]
  }
}
const model = createCheckpointModel({ conversation, configuration })
const signal = AbortSignal.timeout(240000)
let previous = null
const phases = [
  [
    event(
      '目标：迁移文档站。预算最初为731元，输出路径 /docs/migration。先评估React，不代表已决定。',
      '建议先比较React和Vue。尚未实施。'
    )
  ],
  [
    event(
      '明确改为Vue，预算更新为915元。已完成目录盘点。下一步整理链接，不要声称已完成迁移。',
      '当前下一步是整理链接，迁移还没完成。'
    )
  ],
  [
    event(
      '链接列表已整理，下一步校验重定向。保留输出路径 /docs/migration。',
      '已整理链接列表；重定向仍待校验。'
    )
  ]
]
const evidence = []
for (const events of phases) {
  const input = checkpointInput({ previous, events, model: configuration.model })
  const counted = await model.countTokens({ input, signal })
  assert.equal(counted.kind, 'ok')
  const content = checkCheckpointContent(
    await model.summarize({ input, signal }),
    previous?.content ?? null,
    events
  )
  previous = CheckpointSchema.parse({
    kind: 'conversation-checkpoint',
    version: 1,
    revision: 1,
    id: randomUUID(),
    conversationId,
    epoch: 0,
    cursor: events.at(-1).id,
    coveredTurns: (previous?.coveredTurns ?? 0) + events.length,
    throughSequence: Math.max(
      ...events.flatMap((event) => event.messages.map((message) => message.sequence))
    ),
    content
  })
  evidence.push({ inputTokens: counted.value.tokens, summary: content })
}
const final = JSON.stringify(previous.content)
assert.match(final, /915/)
assert.match(final, /Vue/i)
assert.match(final, /docs\/migration/)
assert.match(final, /重定向/)
assert.match(final, /迁移/)
console.log(JSON.stringify({ kind: 'passed', model: configuration.model, phases: 3, evidence }))
const { createMastraModelPort } = await import('../dist/conversation-agent/mastra-model.js')
const { snapshotInput, fingerprintModelInput, CONTINUATION_TEMPLATE_VERSION } =
  await import('../dist/project-context/snapshot-input.js')
const { ContextVersionSchema, SnapshotSchema } =
  await import('@orca-cloud/project-assistant-contract')
const currentMessage = MessageSchema.parse({
  id: randomUUID(),
  conversationId,
  turnId: randomUUID(),
  author: { kind: 'user', subject },
  sequence: ++sequence,
  text: '继续。简要复述当前目标、已完成进展、下一步、当前预算和输出路径。不要声称已经执行待办步骤。',
  createdAt: new Date().toISOString()
})
const formal = '文档站使用Vue，当前预算915元，输出路径 /docs/migration。'
const context = ContextVersionSchema.parse({
  projectId,
  version: 1,
  entries: [{ id: randomUUID(), category: 'decision', text: formal, source: { kind: 'manual' } }],
  actor: subject,
  createdAt: new Date().toISOString(),
  change: {
    kind: 'patch',
    operations: [{ kind: 'add', category: 'decision', text: formal, source: { kind: 'manual' } }]
  }
})
const input = snapshotInput({
  projectName: 'Synthetic continuity validation',
  context,
  memory: { kind: 'degraded', reason: 'timeout', records: [] },
  history: [],
  currentMessage,
  plan: null,
  model: configuration.model,
  templateVersion: CONTINUATION_TEMPLATE_VERSION,
  outputTokens: 8000,
  checkpoint: previous
})
const port = createMastraModelPort({ conversation, configuration })
const counted = await port.countTokens({ input, signal })
assert.equal(counted.kind, 'ok')
const snapshot = SnapshotSchema.parse({
  id: randomUUID(),
  subject,
  projectId,
  attemptId: randomUUID(),
  context,
  memory: { kind: 'degraded', reason: 'timeout', records: [] },
  history: [],
  currentMessage,
  plan: null,
  input,
  inputFingerprint: fingerprintModelInput(input),
  budget: {
    inputTokens: 24000,
    contextTokens: 12000,
    countedInputTokens: counted.value.tokens,
    counterVersion: counted.value.counterVersion
  }
})
let answer = '',
  complete = false
for await (const event of port.stream({ snapshot, signal })) {
  if (event.kind === 'delta') {
    answer += event.text
  }
  if (event.kind === 'finished') {
    complete = event.reason === 'complete'
  }
  if (event.kind === 'error') {
    throw new Error(event.error.code)
  }
}
assert.ok(complete)
for (const expected of [/Vue/i, /915/, /docs\/migration/, /重定向/, /链接/]) {
  assert.match(answer, expected)
}
console.log(
  JSON.stringify({
    kind: 'passed',
    task: 'continue-after-three-summaries-with-recall-timeout',
    model: configuration.model,
    inputTokens: counted.value.tokens,
    answer
  })
)
