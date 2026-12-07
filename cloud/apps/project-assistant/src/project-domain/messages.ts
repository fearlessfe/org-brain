import { randomUUID } from 'node:crypto'
import {
  ConversationIdSchema,
  ImageIdSchema,
  ImageMediaTypeSchema,
  MAX_MESSAGE_IMAGES,
  MAX_MESSAGE_IMAGE_BYTES,
  MessageImageDataSchema,
  OperationSchemas,
  TurnIdSchema,
  detectMessageImageMediaType,
  type ConversationId,
  type Identity,
  type ImageId,
  type ImageMediaType,
  type MessageImageInput,
  type OperationInput,
  type TurnId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail, parseCommand } from './domain-error.js'
import {
  MaximumPositionSchema,
  MessageRowSchema,
  MessageRowsSchema,
  messageColumns
} from './domain-rows.js'
import { nextPageCursor, readPageCursor } from './page-cursor.js'
import { requireConversation } from './project-access.js'

export async function getMessage(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'getMessage'>
) {
  const command = parseCommand(OperationSchemas.getMessage.input, input)
  const scope = await client.query<Record<string, unknown>>(
    'SELECT conversation_id FROM project_assistant.messages WHERE id=$1',
    [command.messageId]
  )
  const row = z.object({ conversation_id: z.string().uuid() }).safeParse(scope.rows[0])
  if (!row.success) fail('not-found')
  await requireConversation({
    client,
    identity,
    lock: 'shared',
    conversationId: ConversationIdSchema.parse(row.data.conversation_id)
  })
  const result = await client.query<Record<string, unknown>>(
    `SELECT ${messageColumns} FROM project_assistant.messages m
    JOIN project_assistant.conversation_participants cp ON cp.id=m.participant_id WHERE m.id=$1
    AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)`,
    [command.messageId]
  )
  if (!result.rows[0]) fail('not-found')
  return MessageRowSchema.parse(result.rows[0])
}

export async function getMessageImage(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'getMessageImage'>
) {
  const command = parseCommand(OperationSchemas.getMessageImage.input, input)
  const result = await client.query<Record<string, unknown>>(
    `SELECT mi.id, mi.media_type AS "mediaType", mi.byte_size AS "byteSize", mi.data, m.conversation_id AS "conversationId"
     FROM project_assistant.message_images mi
     JOIN project_assistant.messages m ON m.id = mi.message_id
     WHERE mi.id = $1
       AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id = m.id)`,
    [command.imageId]
  )
  const row = z
    .object({
      id: ImageIdSchema,
      mediaType: ImageMediaTypeSchema,
      byteSize: z.coerce.number().int().positive().max(MAX_MESSAGE_IMAGE_BYTES),
      data: z.instanceof(Buffer),
      conversationId: ConversationIdSchema
    })
    .safeParse(result.rows[0])
  if (!row.success) fail('not-found')
  await requireConversation({
    client,
    identity,
    lock: 'shared',
    conversationId: row.data.conversationId
  })
  return MessageImageDataSchema.parse({
    id: row.data.id,
    mediaType: row.data.mediaType,
    byteSize: row.data.byteSize,
    data: row.data.data.toString('base64')
  })
}

export async function loadConversationMessageImages(
  client: PoolClient,
  conversationId: ConversationId,
  imageIds: readonly ImageId[]
): Promise<Map<ImageId, { mediaType: ImageMediaType; data: string }>> {
  const images = new Map<ImageId, { mediaType: ImageMediaType; data: string }>()
  if (imageIds.length === 0) return images
  const result = await client.query<Record<string, unknown>>(
    `SELECT mi.id, mi.media_type AS "mediaType", mi.data
     FROM project_assistant.message_images mi
     JOIN project_assistant.messages m ON m.id = mi.message_id
     WHERE m.conversation_id = $1 AND mi.id = ANY($2::uuid[])`,
    [conversationId, [...new Set(imageIds)]]
  )
  for (const raw of result.rows) {
    const row = z
      .object({ id: ImageIdSchema, mediaType: ImageMediaTypeSchema, data: z.instanceof(Buffer) })
      .parse(raw)
    images.set(row.id, { mediaType: row.mediaType, data: row.data.toString('base64') })
  }
  return images
}

export async function listMessages(
  client: PoolClient,
  identity: Identity,
  input: OperationInput<'listMessages'>
) {
  const page = parseCommand(OperationSchemas.listMessages.input, input)
  await requireConversation({
    client,
    identity,
    conversationId: page.conversationId,
    lock: 'shared'
  })
  const latest = page.direction === 'latest'
  const scope = {
    kind: 'messages',
    subject: identity.subject,
    scope: latest ? `latest:${page.conversationId}` : page.conversationId
  } as const
  const cursor = readPageCursor({ ...scope, cursor: page.cursor })
  const maximum =
    cursor?.upper ??
    MaximumPositionSchema.parse(
      (
        await client.query<Record<string, unknown>>(
          'SELECT COALESCE(MAX(sequence), 0) AS maximum FROM project_assistant.messages WHERE conversation_id = $1',
          [page.conversationId]
        )
      ).rows[0]
    ).maximum
  const rows = MessageRowsSchema.parse(
    (
      await client.query<Record<string, unknown>>(
        `SELECT ${messageColumns}, (
       SELECT e.event->'parts' FROM project_assistant.generation_attempts a
       JOIN project_assistant.turn_events e ON e.turn_id=a.turn_id AND e.sequence=a.checkpoint_sequence
       WHERE a.turn_id=m.turn_id AND a.state->>'messageId'=m.id::text
       LIMIT 1) AS parts FROM project_assistant.messages m
     JOIN project_assistant.conversation_participants cp ON cp.id = m.participant_id AND cp.conversation_id = m.conversation_id
     WHERE m.conversation_id = $1 AND ${latest ? '($2::bigint IS NULL OR m.sequence < $2)' : 'm.sequence > $2'}
     AND NOT EXISTS(SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id)
     AND m.sequence <= $3 ORDER BY m.sequence ${latest ? 'DESC' : 'ASC'} LIMIT $4`,
        [page.conversationId, cursor?.after ?? (latest ? null : 0), maximum, page.limit + 1]
      )
    ).rows.map(({ parts, ...message }) => (parts === null ? message : { ...message, parts }))
  )
  const head =
    page.includeActiveTurn &&
    (await client.query<{ turn_id: string }>(
      'SELECT turn_id FROM project_assistant.generation_heads_v2 WHERE conversation_id=$1',
      [page.conversationId]
    ))
  const items = rows.slice(0, page.limit)
  const last = items.at(-1)
  return {
    ...(head && { activeTurnId: TurnIdSchema.nullable().parse(head.rows[0]?.turn_id ?? null) }),
    items: latest ? items.toReversed() : items,
    nextCursor:
      rows.length > page.limit && last
        ? nextPageCursor({ ...scope, after: last.sequence, upper: maximum })
        : null
  }
}

type AppendMessage = {
  client: PoolClient
  identity: Identity
  conversationId: ConversationId
  turnId: TurnId
  text: string
  images?: readonly MessageImageInput[]
}

function decodeValidatedImages(images: readonly MessageImageInput[] | undefined) {
  if (!images?.length) return []
  if (images.length > MAX_MESSAGE_IMAGES) fail('invalid-input')
  return images.map((image) => {
    const buffer = Buffer.from(image.data, 'base64')
    if (
      buffer.byteLength === 0 ||
      buffer.byteLength > MAX_MESSAGE_IMAGE_BYTES ||
      buffer.toString('base64') !== image.data ||
      detectMessageImageMediaType(buffer) !== image.mediaType
    ) {
      fail('invalid-input')
    }
    return { mediaType: image.mediaType, byteSize: buffer.byteLength, data: buffer }
  })
}

async function appendMessage(input: AppendMessage, kind: 'user' | 'assistant') {
  const { client } = input
  const access = await requireConversation({ ...input, write: true })
  const text = z
    .string()
    .max(kind === 'user' ? 48_000 : 128_000)
    .parse(input.text)
  const decodedImages = kind === 'user' ? decodeValidatedImages(input.images) : []
  if (kind === 'user' && text.trim().length === 0 && decodedImages.length === 0) fail('invalid-input')
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `project-assistant:message-turn:${input.turnId}`
  ])
  const turnRows = await client.query<Record<string, unknown>>(
    'SELECT conversation_id FROM project_assistant.messages WHERE turn_id = $1 LIMIT 1',
    [input.turnId]
  )
  if (
    turnRows.rows.length > 0 &&
    z.object({ conversation_id: z.string().uuid() }).parse(turnRows.rows[0]).conversation_id !==
      input.conversationId
  )
    fail('not-found')
  const participantId =
    kind === 'user'
      ? access.participantId
      : z
          .object({ id: z.string().uuid() })
          .parse(
            (
              await client.query<Record<string, unknown>>(
                "SELECT id FROM project_assistant.conversation_participants WHERE conversation_id = $1 AND kind = 'assistant' FOR SHARE",
                [input.conversationId]
              )
            ).rows[0]
          ).id
  const existing = MessageRowsSchema.parse(
    (
      await client.query<Record<string, unknown>>(
        `SELECT ${messageColumns} FROM project_assistant.messages m
     JOIN project_assistant.conversation_participants cp ON cp.id = m.participant_id
     WHERE m.turn_id = $1 AND m.participant_id = $2`,
        [input.turnId, participantId]
      )
    ).rows
  )[0]
  if (existing) {
    const existingImages = existing.images ?? []
    if (
      existing.text !== text ||
      existingImages.length !== decodedImages.length ||
      existingImages.some(
        (image, index) =>
          image.mediaType !== decodedImages[index]?.mediaType ||
          image.byteSize !== decodedImages[index]?.byteSize
      )
    )
      fail('idempotency-conflict')
    return existing
  }
  const sequence = z
    .object({ sequence: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER) })
    .parse(
      (
        await client.query<Record<string, unknown>>(
          `UPDATE project_assistant.conversations SET next_message_sequence = next_message_sequence + 1, updated_at = clock_timestamp()
     WHERE id = $1 RETURNING next_message_sequence - 1 AS sequence`,
          [input.conversationId]
        )
      ).rows[0]
    ).sequence
  const id = randomUUID()
  await client.query(
    'INSERT INTO project_assistant.messages(id, conversation_id, turn_id, participant_id, text, sequence) VALUES ($1, $2, $3, $4, $5, $6)',
    [id, input.conversationId, input.turnId, participantId, text, sequence]
  )
  for (let position = 0; position < decodedImages.length; position += 1) {
    const image = decodedImages[position]!
    await client.query(
      'INSERT INTO project_assistant.message_images(id, message_id, position, media_type, byte_size, data) VALUES ($1, $2, $3, $4, $5, $6)',
      [randomUUID(), id, position, image.mediaType, image.byteSize, image.data]
    )
  }
  const row = (
    await client.query<Record<string, unknown>>(
      `SELECT ${messageColumns} FROM project_assistant.messages m JOIN project_assistant.conversation_participants cp ON cp.id = m.participant_id WHERE m.id = $1`,
      [id]
    )
  ).rows[0]
  return MessageRowSchema.parse(row)
}

// P05 calls these only inside its turn/attempt commit transaction; neither is an HTTP action.
export function appendUserMessage(input: AppendMessage) {
  return appendMessage(input, 'user')
}
export function appendAssistantMessage(input: AppendMessage) {
  return appendMessage(input, 'assistant')
}
