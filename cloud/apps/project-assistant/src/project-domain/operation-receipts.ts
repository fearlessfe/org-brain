import { createHash } from 'node:crypto'
import type { RequestId, Subject } from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import { fail } from './domain-error.js'

const ReceiptSchema = z.object({
  operation: z.string(),
  fingerprint: z.string(),
  response: z.unknown()
})

type ReceiptRequest<T> = {
  client: PoolClient
  subject: Subject
  requestId: RequestId
  operation: string
  payload: unknown
  response: z.ZodType<T, z.ZodTypeDef, unknown>
  authorizeReplay: (value: T) => Promise<void>
}

function commandFingerprint(payload: unknown) {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex')
}

export async function readOperationReceipt<T>(input: ReceiptRequest<T>) {
  const previous = await input.client.query<Record<string, unknown>>(
    'SELECT operation, fingerprint, response FROM project_assistant.operation_receipts WHERE subject = $1 AND request_id = $2',
    [input.subject, input.requestId]
  )
  if (previous.rows.length > 0) {
    const receipt = ReceiptSchema.parse(previous.rows[0])
    if (
      receipt.operation !== input.operation ||
      receipt.fingerprint !== commandFingerprint(input.payload)
    )
      fail('idempotency-conflict')
    const response = input.response.parse(receipt.response)
    await input.authorizeReplay(response)
    return { value: response }
  }
  return null
}

export async function withOperationReceipt<T>(
  input: ReceiptRequest<T> & { execute: () => Promise<T> }
): Promise<T> {
  await input.client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [
    `project-assistant:request:${input.subject}:${input.requestId}`
  ])
  const previous = await readOperationReceipt(input)
  if (previous) return previous.value
  const response = input.response.parse(await input.execute())
  await input.client.query(
    'INSERT INTO project_assistant.operation_receipts(subject, request_id, operation, fingerprint, response) VALUES ($1, $2, $3, $4, $5)',
    [
      input.subject,
      input.requestId,
      input.operation,
      commandFingerprint(input.payload),
      JSON.stringify(response)
    ]
  )
  return response
}
