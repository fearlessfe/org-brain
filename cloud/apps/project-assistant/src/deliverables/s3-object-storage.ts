import type { DeliverableObjectStorage } from './object-storage.js'
import { presignS3ObjectUrl, type S3PresignConfig } from './s3-presign.js'

export type S3DeliverableStorageConfig = S3PresignConfig & { kind: 's3' }

export function createS3DeliverableObjectStorage(
  config: S3DeliverableStorageConfig
): DeliverableObjectStorage {
  const expiresInSeconds = 900
  const signed = (
    method: 'GET' | 'HEAD' | 'PUT',
    objectKey: string,
    mediaType?: string,
    checksumSha256?: string
  ) =>
    presignS3ObjectUrl(config, {
      method,
      objectKey,
      contentType: mediaType,
      checksumSha256,
      expiresInSeconds
    })
  return {
    createUpload({ objectKey, mediaType, sha256 }) {
      return {
        method: 'PUT',
        ...signed('PUT', objectKey, mediaType, sha256),
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      }
    },
    async inspect({ objectKey }) {
      const target = signed('HEAD', objectKey)
      const response = await fetch(target.url, { method: 'HEAD', headers: target.headers })
      if (!response.ok) throw new Error('Deliverable object upload is not available')
      const byteSize = Number(response.headers.get('content-length'))
      if (!Number.isSafeInteger(byteSize) || byteSize <= 0) {
        throw new Error('Deliverable object has an invalid size')
      }
      return { byteSize }
    },
    async readText({ objectKey, maxBytes }) {
      const target = signed('GET', objectKey)
      const response = await fetch(target.url, { headers: target.headers })
      if (!response.ok) throw new Error('Deliverable object text is not available')
      const declared = Number(response.headers.get('content-length'))
      if (Number.isFinite(declared) && declared > maxBytes) {
        throw new Error('Deliverable object text is too large')
      }
      const bytes = await response.arrayBuffer()
      if (bytes.byteLength > maxBytes) throw new Error('Deliverable object text is too large')
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    },
    createDownload({ objectKey }) {
      return {
        ...signed('GET', objectKey),
        expiresAt: new Date(Date.now() + expiresInSeconds * 1000).toISOString()
      }
    }
  }
}
