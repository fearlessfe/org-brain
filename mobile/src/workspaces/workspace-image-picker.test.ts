import { beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ImagePicker from 'expo-image-picker'

vi.mock('react-native', () => ({
  Platform: { OS: 'android' }
}))
vi.mock('expo-document-picker', () => ({ getDocumentAsync: vi.fn() }))
vi.mock('expo-file-system', () => ({ File: class {} }))
vi.mock('expo-image-manipulator', () => ({
  manipulateAsync: vi.fn(),
  SaveFormat: { JPEG: 'jpeg' }
}))
vi.mock('expo-image-picker', () => ({
  PermissionStatus: { GRANTED: 'granted', DENIED: 'denied' },
  requestMediaLibraryPermissionsAsync: vi.fn(),
  launchImageLibraryAsync: vi.fn(),
  UIImagePickerPreferredAssetRepresentationMode: { Compatible: 'compatible' }
}))
vi.mock('../files/attachments/mobile-image-source-picker', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../files/attachments/mobile-image-source-picker')>()),
  defaultMobileImageFileFactory: vi.fn()
}))

import { manipulateAsync } from 'expo-image-manipulator'
import {
  PermissionStatus,
  launchImageLibraryAsync,
  requestMediaLibraryPermissionsAsync
} from 'expo-image-picker'
import { MAX_MESSAGE_IMAGE_BYTES } from '@orca-cloud/project-assistant-contract'
import {
  defaultMobileImageFileFactory,
  type MobileImageFileFactory
} from '../files/attachments/mobile-image-source-picker'
import {
  WorkspaceImagePermissionError,
  WorkspaceImageUnsupportedError,
  pickWorkspaceImages
} from './workspace-image-picker'

const grantedPermission: ImagePicker.MediaLibraryPermissionResponse = {
  status: PermissionStatus.GRANTED,
  granted: true,
  canAskAgain: true,
  expires: 'never'
}

const deniedPermission: ImagePicker.MediaLibraryPermissionResponse = {
  status: PermissionStatus.DENIED,
  granted: false,
  canAskAgain: false,
  expires: 'never'
}

const PNG_BYTES = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d
])

function fakeFileFactory(bytesByUri: Record<string, Uint8Array>): MobileImageFileFactory {
  return (uri: string) => {
    const data = bytesByUri[uri] ?? new Uint8Array()
    return {
      size: data.byteLength,
      open: () => {
        let offset = 0
        return {
          size: data.byteLength,
          readBytesSync: (length: number) => {
            const slice = data.subarray(offset, offset + length)
            offset += slice.byteLength
            return slice
          },
          close: () => {}
        }
      }
    }
  }
}

function asset(
  uri: string,
  options: { fileSize?: number; width?: number; height?: number } = {}
): ImagePicker.ImagePickerAsset {
  return {
    uri,
    width: options.width ?? 100,
    height: options.height ?? 100,
    assetId: null,
    type: 'image',
    fileName: 'photo.png',
    fileSize: options.fileSize,
    exif: null,
    base64: null,
    duration: null,
    mimeType: 'image/png'
  }
}

describe('pickWorkspaceImages', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(requestMediaLibraryPermissionsAsync).mockResolvedValue(grantedPermission)
  })

  it('reads valid images, detects MIME from magic bytes, and caps selection to limit', async () => {
    vi.mocked(launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [asset('file:///a.png'), asset('file:///b.png'), asset('file:///c.png')]
    })
    vi.mocked(defaultMobileImageFileFactory).mockImplementation(
      fakeFileFactory({
        'file:///a.png': PNG_BYTES,
        'file:///b.png': PNG_BYTES,
        'file:///c.png': PNG_BYTES
      })
    )

    const picked = await pickWorkspaceImages(2)

    expect(picked).toHaveLength(2)
    expect(picked[0]?.mediaType).toBe('image/png')
    expect(picked[0]?.data).toBe(Buffer.from(PNG_BYTES).toString('base64'))
    expect(picked[0]?.previewUri).toBe('file:///a.png')
  })

  it('rejects permission denials', async () => {
    vi.mocked(requestMediaLibraryPermissionsAsync).mockResolvedValue(deniedPermission)

    await expect(pickWorkspaceImages(1)).rejects.toBeInstanceOf(WorkspaceImagePermissionError)
  })

  it('downscales and re-encodes oversized photos instead of rejecting them', async () => {
    vi.mocked(launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [
        asset('file:///large.png', {
          fileSize: MAX_MESSAGE_IMAGE_BYTES + 1,
          width: 4000,
          height: 3000
        })
      ]
    })
    vi.mocked(manipulateAsync).mockResolvedValue({
      uri: 'file:///resized.jpg',
      width: 2000,
      height: 1500,
      base64: Buffer.from('resized-jpeg').toString('base64')
    })

    const picked = await pickWorkspaceImages(1)

    expect(manipulateAsync).toHaveBeenCalledWith(
      'file:///large.png',
      [{ resize: { width: 2000, height: 1500 } }],
      { base64: true, compress: 0.85, format: 'jpeg' }
    )
    expect(picked[0]).toMatchObject({
      mediaType: 'image/jpeg',
      data: Buffer.from('resized-jpeg').toString('base64'),
      previewUri: 'file:///resized.jpg'
    })
  })

  it('rejects unsupported formats', async () => {
    vi.mocked(launchImageLibraryAsync).mockResolvedValue({
      canceled: false,
      assets: [asset('file:///bad.svg')]
    })
    vi.mocked(defaultMobileImageFileFactory).mockImplementation(
      fakeFileFactory({
        'file:///bad.svg': new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
      })
    )

    await expect(pickWorkspaceImages(1)).rejects.toBeInstanceOf(WorkspaceImageUnsupportedError)
  })
})
