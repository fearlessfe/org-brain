import { z } from 'zod'
import { ImageIdSchema } from './identity.js'

export const MESSAGE_IMAGE_MEDIA_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp'
] as const
export const MAX_MESSAGE_IMAGES = 4
// Safely below Anthropic's 5 MiB base64 image limit (~4.67 MB base64).
export const MAX_MESSAGE_IMAGE_BYTES = 3_500_000
export const MAX_MESSAGE_IMAGE_BASE64_LENGTH = Math.ceil(MAX_MESSAGE_IMAGE_BYTES / 3) * 4

export const ImageMediaTypeSchema = z.enum(MESSAGE_IMAGE_MEDIA_TYPES)

export function base64ByteLength(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0
  return Math.floor((data.length * 3) / 4) - padding
}

export function detectMessageImageMediaType(bytes: Uint8Array): ImageMediaType | null {
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png'
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg'
  }
  if (
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61
  ) {
    return 'image/gif'
  }
  if (
    bytes.length >= 12 &&
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

export const MessageImageInputSchema = z
  .object({
    mediaType: ImageMediaTypeSchema,
    data: z
      .string()
      .min(4)
      .max(MAX_MESSAGE_IMAGE_BASE64_LENGTH)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Invalid base64 image data')
      .refine((value) => value.length % 4 === 0, 'Invalid base64 image padding')
      .refine(
        (value) => {
          const bytes = base64ByteLength(value)
          return bytes > 0 && bytes <= MAX_MESSAGE_IMAGE_BYTES
        },
        'Image exceeds size limit'
      )
  })
  .strict()

export const MessageImageSchema = z
  .object({
    id: ImageIdSchema,
    mediaType: ImageMediaTypeSchema,
    byteSize: z.number().int().positive().max(MAX_MESSAGE_IMAGE_BYTES)
  })
  .strict()

export const MessageImageDataSchema = MessageImageSchema.extend({
  data: z
    .string()
    .min(4)
    .max(MAX_MESSAGE_IMAGE_BASE64_LENGTH)
    .regex(/^[A-Za-z0-9+/]+={0,2}$/, 'Invalid base64 image data')
}).strict()

export type ImageMediaType = z.infer<typeof ImageMediaTypeSchema>
export type MessageImageInput = z.infer<typeof MessageImageInputSchema>
export type MessageImage = z.infer<typeof MessageImageSchema>
export type MessageImageData = z.infer<typeof MessageImageDataSchema>
