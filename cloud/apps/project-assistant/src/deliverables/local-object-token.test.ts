import { describe, expect, it } from 'vitest'
import {
  createLocalDeliverableObjectToken,
  verifyLocalDeliverableObjectToken
} from './local-object-token.js'

const secret = 'test-only-deliverable-object-signing-secret'
const value = {
  method: 'PUT' as const,
  objectKey:
    'projects/8ca73467-6d3a-4a70-90a9-13e7b12de2b2/revisions/0c34f2d7-48ae-4bfe-9a0d-2f72088c394f',
  contentType: 'video/mp4',
  byteSize: 12345,
  sha256: 'a'.repeat(64),
  expiresAt: 2_000_000_000_000
}

describe('local deliverable object tokens', () => {
  it('binds the method, object, content type and expiry', () => {
    const token = createLocalDeliverableObjectToken(secret, value)
    expect(
      verifyLocalDeliverableObjectToken(
        secret,
        token,
        { method: 'PUT', objectKey: value.objectKey },
        2_000_000_000_000 - 1
      )
    ).toEqual(value)
    expect(
      verifyLocalDeliverableObjectToken(
        secret,
        token,
        { method: 'GET', objectKey: value.objectKey },
        2_000_000_000_000 - 1
      )
    ).toBeNull()
    expect(
      verifyLocalDeliverableObjectToken(
        secret,
        token,
        { method: 'PUT', objectKey: value.objectKey },
        2_000_000_000_000
      )
    ).toBeNull()
    expect(
      verifyLocalDeliverableObjectToken(
        `${secret}-wrong`,
        token,
        { method: 'PUT', objectKey: value.objectKey },
        2_000_000_000_000 - 1
      )
    ).toBeNull()
  })
})
