import { BACKGROUND_CONTEXT, withAbortSignal } from '@earendil-works/chord/context'
import { Harness, createRegistry, defineDocFamily } from '@earendil-works/pi-durable'
import { openPiRoomStorage } from './pi-room-storage.js'
import {
  ApiErrorSchema,
  ResponsePartsSchema,
  UsageSchema,
  appendResponseText,
  applyResponseActivity,
  type ResponsePart,
  type Snapshot
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import type { ModelPort, ModelStreamEvent } from '../ports/model.js'
import { createRoomModels, roomModel } from './pi-room-provider.js'

type RoomExecution = {
  directory: string
  bindStore: (id: string) => Promise<void>
  snapshot: Snapshot
  signal: AbortSignal
  stream: ModelPort['stream']
}

const ReceiptSchema = z.object({
  parts: ResponsePartsSchema,
  end: z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('finished'),
      reason: z.enum(['complete', 'length']),
      usage: UsageSchema
    }),
    z.object({ kind: z.literal('error'), error: ApiErrorSchema })
  ])
})
type Receipt = z.infer<typeof ReceiptSchema>

const RoomAttempt = defineDocFamily<{ snapshotId: string; receipt?: string }, string>({
  kind: 'orca.room-attempt',
  scope: 'session',
  version: 1,
  family: true,
  initial: (snapshotId) => ({ snapshotId }),
  checkpointWhen: () => false
})

function* receiptEvents(receipt: Receipt): Generator<ModelStreamEvent> {
  for (const part of receipt.parts) {
    if (part.kind === 'text') yield { kind: 'delta', text: part.text }
    else yield { kind: 'activity', activity: part }
  }
  yield receipt.end
}

async function executeRoom(
  options: RoomExecution,
  publish: (event: ModelStreamEvent) => Promise<void>
) {
  const { snapshot, signal } = options
  const context = withAbortSignal(signal, BACKGROUND_CONTEXT)
  const content = JSON.stringify({
    attemptId: snapshot.attemptId,
    messageId: snapshot.currentMessage.id,
    author: snapshot.currentMessage.author,
    text: snapshot.currentMessage.text
  })
  let receipt: Receipt | undefined
  let streamed = false
  async function* answer(providerSignal?: AbortSignal): AsyncGenerator<ModelStreamEvent> {
    if (receipt) {
      yield* receiptEvents(receipt)
      return
    }
    const parts: ResponsePart[] = []
    const runSignal = providerSignal ? AbortSignal.any([signal, providerSignal]) : signal
    for await (const event of options.stream({ snapshot, signal: runSignal })) {
      runSignal.throwIfAborted()
      if (event.kind === 'delta') appendResponseText(parts, event.text)
      else if (event.kind === 'activity') applyResponseActivity(parts, event.activity)
      else {
        const result = ReceiptSchema.parse({ parts, end: event })
        await harness.commit(async (tx) => {
          const attempt = await tx.doc(RoomAttempt, snapshot.attemptId, snapshot.id)
          attempt.receipt = JSON.stringify(result)
        }, context)
        receipt = result
        yield event
        return
      }
      streamed = true
      await publish(event)
      yield event
    }
  }
  signal.throwIfAborted()
  const storage = await openPiRoomStorage(
    options.directory,
    snapshot.currentMessage.conversationId,
    options.bindStore
  )
  const provider = createRoomModels(snapshot, content, answer)
  const harness = await Harness.open(
    storage,
    {
      models: provider.models,
      registry: createRegistry(),
      settings: { compaction: { enabled: false } }
    },
    BACKGROUND_CONTEXT
  )
  try {
    const room = await harness.root(context, { agent: { model: roomModel } })
    const pending = await harness.inspect(context)
    if (pending.submissions.some((submission) => submission.requestId !== snapshot.attemptId))
      await room.abort(context)
    const id = await room.commit(async (tx) => {
      const attempt = await tx.doc(RoomAttempt, snapshot.attemptId, snapshot.id)
      if (attempt.snapshotId !== snapshot.id) throw new Error('Room attempt snapshot changed')
      if (attempt.receipt) receipt = ReceiptSchema.parse(JSON.parse(attempt.receipt))
      return room.admit(tx, {
        type: 'input',
        requestId: snapshot.attemptId,
        content,
        whenBusy: 'reject'
      })
    }, context)
    const submission = await harness.submission(id, context)
    const settled = await submission?.wait(context)
    signal.throwIfAborted()
    if (!receipt || (receipt.end.kind === 'finished' && settled?.status !== 'done'))
      throw new Error('Room submission incomplete')
    if (streamed) await publish(receipt.end)
    else for (const event of receiptEvents(receipt)) await publish(event)
  } finally {
    try {
      await harness.close(BACKGROUND_CONTEXT)
    } finally {
      await provider.drain()
    }
  }
}

/** The caller holds the room's exclusive execution lock through iterator cleanup. */
export async function* streamPiRoom(options: RoomExecution): AsyncGenerator<ModelStreamEvent> {
  const local = new AbortController()
  const signal = AbortSignal.any([options.signal, local.signal])
  const channel = new TransformStream<ModelStreamEvent, ModelStreamEvent>()
  const reader = channel.readable.getReader()
  const writer = channel.writable.getWriter()
  const done = executeRoom({ ...options, signal }, (event) => writer.write(event)).then(
    () => (local.signal.aborted ? undefined : writer.close()),
    (error: unknown) => writer.abort(error)
  )
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) return
      yield result.value
    }
  } finally {
    local.abort()
    // Release a producer waiting for its next event to be consumed.
    await reader.cancel().catch(() => {})
    await done
    reader.releaseLock()
    writer.releaseLock()
  }
}
