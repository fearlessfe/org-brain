import { describe, expect, it } from 'vitest'
import {
  MAX_MESSAGE_IMAGES,
  MAX_MESSAGE_IMAGE_BYTES,
  MessageImageInputSchema,
  SubmitTurnSchema,
  base64ByteLength,
  detectMessageImageMediaType
} from './index.js'

const conversationId = '11111111-1111-4111-8111-111111111111'
const requestId = '22222222-2222-4222-8222-222222222222'
const tinyPngBase64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('message image contract', () => {
  it('accepts image-only and text-plus-image turns while rejecting empty turns', () => {
    expect(
      SubmitTurnSchema.safeParse({
        conversationId,
        requestId,
        text: '',
        images: [{ mediaType: 'image/png', data: tinyPngBase64 }],
        mode: { kind: 'chat' }
      }).success
    ).toBe(true)

    expect(
      SubmitTurnSchema.safeParse({
        conversationId,
        requestId,
        text: '   ',
        mode: { kind: 'chat' }
      }).success
    ).toBe(false)

    expect(
      SubmitTurnSchema.safeParse({
        conversationId,
        requestId,
        text: '',
        images: [],
        mode: { kind: 'chat' }
      }).success
    ).toBe(false)
  })

  it('enforces image count, media types, base64 validity, and byte limit', () => {
    expect(
      SubmitTurnSchema.safeParse({
        conversationId,
        requestId,
        text: 'too many',
        images: Array.from({ length: MAX_MESSAGE_IMAGES + 1 }, () => ({
          mediaType: 'image/png',
          data: tinyPngBase64
        })),
        mode: { kind: 'chat' }
      }).success
    ).toBe(false)

    expect(
      MessageImageInputSchema.safeParse({ mediaType: 'image/svg+xml', data: tinyPngBase64 }).success
    ).toBe(false)
    expect(
      MessageImageInputSchema.safeParse({ mediaType: 'image/png', data: 'not-valid-base64!' })
        .success
    ).toBe(false)

    const oversized = Buffer.alloc(MAX_MESSAGE_IMAGE_BYTES + 1, 0xaa).toString('base64')
    expect(base64ByteLength(oversized)).toBe(MAX_MESSAGE_IMAGE_BYTES + 1)
    expect(
      MessageImageInputSchema.safeParse({ mediaType: 'image/jpeg', data: oversized }).success
    ).toBe(false)

    expect(detectMessageImageMediaType(Buffer.from(tinyPngBase64, 'base64'))).toBe('image/png')
    expect(detectMessageImageMediaType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg')
    expect(detectMessageImageMediaType(Buffer.from('GIF89a'))).toBe('image/gif')
    expect(detectMessageImageMediaType(Buffer.from('RIFF\x00\x00\x00\x00WEBP'))).toBe('image/webp')
    expect(detectMessageImageMediaType(Buffer.from('<svg></svg>'))).toBeNull()
  })
})
