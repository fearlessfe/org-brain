import * as ImageManipulator from 'expo-image-manipulator'
import * as ImagePicker from 'expo-image-picker'
import { Platform } from 'react-native'
import {
  MAX_MESSAGE_IMAGE_BYTES,
  base64ByteLength,
  detectMessageImageMediaType,
  type MessageImageInput
} from '@orca-cloud/project-assistant-contract'
import {
  AGENT_IMAGE_MAX_LONG_EDGE,
  CLIPBOARD_IMAGE_TOO_LARGE_ERROR,
  clipboardImageSizeWithinEdge,
  encodeClipboardImageWithinLimit
} from '../../../src/shared/clipboard/clipboard-image'
import {
  defaultMobileImageFileFactory,
  readUriAsBase64
} from '../files/attachments/mobile-image-source-picker'
import { decodeBase64Bytes } from '../transport/encryption/base64-byte-codec'

export type PickedWorkspaceImage = MessageImageInput & {
  id: string
  previewUri: string
}

export class WorkspaceImagePermissionError extends Error {
  constructor() {
    super('Photo library permission denied')
    this.name = 'WorkspaceImagePermissionError'
  }
}

export class WorkspaceImageTooLargeError extends Error {
  constructor() {
    super('Image exceeds maximum size')
    this.name = 'WorkspaceImageTooLargeError'
  }
}

export class WorkspaceImageUnsupportedError extends Error {
  constructor() {
    super('Unsupported image format')
    this.name = 'WorkspaceImageUnsupportedError'
  }
}

const SIGNATURE_BASE64_CHARS = 16

function assertWorkspaceImageBytes(byteLength: number): void {
  if (!Number.isFinite(byteLength) || byteLength <= 0 || byteLength > MAX_MESSAGE_IMAGE_BYTES) {
    throw new WorkspaceImageTooLargeError()
  }
}

async function readWorkspaceImage(
  asset: ImagePicker.ImagePickerAsset
): Promise<Pick<PickedWorkspaceImage, 'data' | 'mediaType' | 'previewUri'>> {
  try {
    const data = await readUriAsBase64(
      asset.uri,
      asset.fileSize,
      defaultMobileImageFileFactory,
      assertWorkspaceImageBytes
    )
    const header = decodeBase64Bytes(data.slice(0, SIGNATURE_BASE64_CHARS))
    const mediaType = detectMessageImageMediaType(header)
    if (!mediaType) {
      throw new WorkspaceImageUnsupportedError()
    }
    return { data, mediaType, previewUri: asset.uri }
  } catch (error) {
    if (!(error instanceof WorkspaceImageTooLargeError)) {
      throw error
    }
  }

  const initialSize = clipboardImageSizeWithinEdge(asset, AGENT_IMAGE_MAX_LONG_EDGE)
  try {
    const encoded = await encodeClipboardImageWithinLimit(
      initialSize,
      (size) =>
        ImageManipulator.manipulateAsync(asset.uri, [{ resize: size }], {
          base64: true,
          compress: 0.85,
          format: ImageManipulator.SaveFormat.JPEG
        }),
      (result) =>
        result.base64 === undefined ? Number.POSITIVE_INFINITY : base64ByteLength(result.base64),
      MAX_MESSAGE_IMAGE_BYTES
    )
    if (!encoded.base64) {
      throw new WorkspaceImageUnsupportedError()
    }
    return { data: encoded.base64, mediaType: 'image/jpeg', previewUri: encoded.uri }
  } catch (error) {
    if (error instanceof Error && error.message === CLIPBOARD_IMAGE_TOO_LARGE_ERROR) {
      throw new WorkspaceImageTooLargeError()
    }
    throw error
  }
}

export async function pickWorkspaceImages(limit: number): Promise<PickedWorkspaceImage[]> {
  if (limit <= 0) {
    return []
  }
  const permission = await ImagePicker.requestMediaLibraryPermissionsAsync()
  if (!permission.granted) {
    throw new WorkspaceImagePermissionError()
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes: ['images'],
    base64: false,
    allowsMultipleSelection: limit > 1,
    ...(limit > 1 ? { selectionLimit: limit, orderedSelection: true } : {}),
    // Re-encodes HEIC and compresses large Android camera photos to stay within the message image cap.
    quality: Platform.OS === 'android' ? 0.75 : 0.85,
    preferredAssetRepresentationMode:
      ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible
  })
  if (result.canceled) {
    return []
  }
  const picked: PickedWorkspaceImage[] = []
  const assets = result.assets.filter((asset) => Boolean(asset.uri)).slice(0, limit)
  for (const asset of assets) {
    const image = await readWorkspaceImage(asset)
    picked.push({
      id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
      ...image
    })
  }
  return picked
}
