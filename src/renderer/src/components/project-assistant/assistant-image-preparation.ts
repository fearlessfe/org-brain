import {
  MAX_MESSAGE_IMAGE_BYTES,
  base64ByteLength,
  detectMessageImageMediaType,
  type ImageMediaType,
  type MessageImageInput
} from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import {
  AGENT_IMAGE_MAX_LONG_EDGE,
  clipboardImageSizeWithinEdge,
  encodeClipboardImageWithinLimit
} from '../../../../shared/clipboard/clipboard-image'

export type PreparedAssistantImage = MessageImageInput & {
  id: string
  previewUrl: string
  name: string
}

const DATA_URL_PREFIX_RE = /^data:image\/[a-z0-9.+-]+;base64,/i
const JPEG_QUALITY = 0.85

function encodeBytesBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize))
  }
  return btoa(binary)
}

function drawJpegBase64(image: HTMLImageElement, width: number, height: number): string {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  try {
    const context = canvas.getContext('2d')
    if (!context) {
      throw new Error('Could not prepare image')
    }
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, width, height)
    context.imageSmoothingQuality = 'high'
    context.drawImage(image, 0, 0, width, height)
    const encoded = canvas.toDataURL('image/jpeg', JPEG_QUALITY).replace(DATA_URL_PREFIX_RE, '')
    if (!encoded) {
      throw new Error('Could not encode image')
    }
    return encoded
  } finally {
    canvas.width = 0
    canvas.height = 0
  }
}

async function reencodeAsJpeg(blob: Blob): Promise<{ mediaType: ImageMediaType; data: string }> {
  const objectUrl = URL.createObjectURL(blob)
  try {
    const image = new Image()
    image.src = objectUrl
    await image.decode()
    const target = clipboardImageSizeWithinEdge(
      { width: image.naturalWidth, height: image.naturalHeight },
      AGENT_IMAGE_MAX_LONG_EDGE
    )
    const data = await encodeClipboardImageWithinLimit(
      target,
      (size) => drawJpegBase64(image, size.width, size.height),
      base64ByteLength,
      MAX_MESSAGE_IMAGE_BYTES
    )
    return { mediaType: 'image/jpeg', data }
  } finally {
    URL.revokeObjectURL(objectUrl)
  }
}

export function pastedImageFiles(items: DataTransferItemList | null | undefined): File[] {
  return Array.from(items ?? [])
    .filter((item) => item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null)
}

export async function prepareAssistantImage(file: File): Promise<PreparedAssistantImage> {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const detected = detectMessageImageMediaType(bytes)
  let mediaType: ImageMediaType
  let data: string
  if (detected && bytes.byteLength > 0 && bytes.byteLength <= MAX_MESSAGE_IMAGE_BYTES) {
    mediaType = detected
    data = encodeBytesBase64(bytes)
  } else {
    const encoded = await reencodeAsJpeg(file)
    mediaType = encoded.mediaType
    data = encoded.data
  }
  return {
    id: createNonSecureContextUuid(),
    mediaType,
    data,
    previewUrl: `data:${mediaType};base64,${data}`,
    name: file.name || 'image'
  }
}
