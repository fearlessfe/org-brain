import { createHmac, timingSafeEqual } from 'node:crypto'
import { DELIVERABLE_MAX_FILE_BYTES } from '@orca-cloud/project-assistant-contract'

export type LocalDeliverableObjectToken = {
  method: 'GET' | 'PUT'
  objectKey: string
  contentType: string
  byteSize: number
  sha256: string
  expiresAt: number
}

export function assertDeliverableObjectKey(objectKey: string): void {
  if (
    !objectKey ||
    objectKey.length > 1024 ||
    objectKey.startsWith('/') ||
    objectKey.includes('..') ||
    objectKey.includes('\\') ||
    !/^[A-Za-z0-9/_-]+$/.test(objectKey)
  ) {
    throw new Error('Invalid deliverable object key')
  }
}

function signature(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

export function createLocalDeliverableObjectToken(
  secret: string,
  value: LocalDeliverableObjectToken
): string {
  assertDeliverableObjectKey(value.objectKey)
  if (!Number.isInteger(value.expiresAt) || value.expiresAt <= Date.now()) {
    throw new Error('Invalid deliverable object token expiry')
  }
  const payload = Buffer.from(JSON.stringify(value)).toString('base64url')
  return `${payload}.${signature(secret, payload)}`
}

export function verifyLocalDeliverableObjectToken(
  secret: string,
  token: string,
  expected: { method: 'GET' | 'PUT'; objectKey: string },
  now = Date.now()
): LocalDeliverableObjectToken | null {
  const [payload, provided] = token.split('.')
  if (!payload || !provided) return null
  const expectedSignature = signature(secret, payload)
  const left = Buffer.from(provided)
  const right = Buffer.from(expectedSignature)
  if (left.length !== right.length || !timingSafeEqual(left, right)) return null
  try {
    const value = JSON.parse(
      Buffer.from(payload, 'base64url').toString('utf8')
    ) as LocalDeliverableObjectToken
    assertDeliverableObjectKey(value.objectKey)
    if (
      value.method !== expected.method ||
      value.objectKey !== expected.objectKey ||
      typeof value.contentType !== 'string' ||
      !value.contentType ||
      value.contentType.length > 255 ||
      !Number.isInteger(value.byteSize) ||
      value.byteSize <= 0 ||
      value.byteSize > DELIVERABLE_MAX_FILE_BYTES ||
      typeof value.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(value.sha256) ||
      !Number.isInteger(value.expiresAt) ||
      value.expiresAt <= now
    ) {
      return null
    }
    return value
  } catch {
    return null
  }
}
