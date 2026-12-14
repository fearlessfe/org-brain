import { readFile, stat } from 'node:fs/promises'
import path from 'node:path'
import { API_PREFIX } from '@orca-cloud/project-assistant-contract'
import type {
  DeliverableDownloadTarget,
  DeliverableObjectStorage,
  DeliverableUploadTarget
} from './object-storage.js'
import {
  assertDeliverableObjectKey,
  createLocalDeliverableObjectToken
} from './local-object-token.js'

export type LocalDeliverableStorageConfig = {
  kind: 'local'
  root: string
  publicUrl: string
  signingSecret: string
}

export function localDeliverableObjectPath(root: string, objectKey: string): string {
  assertDeliverableObjectKey(objectKey)
  const base = path.resolve(root)
  const resolved = path.resolve(base, ...objectKey.split('/'))
  if (!resolved.startsWith(`${base}${path.sep}`)) throw new Error('Invalid deliverable object path')
  return resolved
}

export function localDeliverableObjectReference(objectKey: string): string {
  assertDeliverableObjectKey(objectKey)
  return Buffer.from(objectKey).toString('base64url')
}

export function parseLocalDeliverableObjectReference(reference: string): string | null {
  try {
    const objectKey = Buffer.from(reference, 'base64url').toString('utf8')
    assertDeliverableObjectKey(objectKey)
    return Buffer.from(objectKey).toString('base64url') === reference ? objectKey : null
  } catch {
    return null
  }
}

export function createLocalDeliverableObjectStorage(
  config: LocalDeliverableStorageConfig
): DeliverableObjectStorage {
  const endpoint = new URL(config.publicUrl)
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error('Invalid local deliverable storage public URL')
  }
  const objectUrl = (
    method: 'GET' | 'PUT',
    input: {
      objectKey: string
      mediaType: string
      byteSize: number
      sha256: string
    }
  ): { url: string; expiresAt: string } => {
    const expiresAt = new Date(Date.now() + 15 * 60_000)
    const token = createLocalDeliverableObjectToken(config.signingSecret, {
      method,
      objectKey: input.objectKey,
      contentType: input.mediaType,
      byteSize: input.byteSize,
      sha256: input.sha256,
      expiresAt: expiresAt.getTime()
    })
    const url = new URL(
      `${API_PREFIX}/deliverable-objects/${localDeliverableObjectReference(input.objectKey)}`,
      endpoint
    )
    url.searchParams.set('token', token)
    return { url: url.toString(), expiresAt: expiresAt.toISOString() }
  }
  return {
    createUpload(input): DeliverableUploadTarget {
      return {
        method: 'PUT',
        ...objectUrl('PUT', input),
        headers: { 'content-type': input.mediaType }
      }
    },
    async inspect({ objectKey }) {
      const info = await stat(localDeliverableObjectPath(config.root, objectKey))
      if (!info.isFile()) throw new Error('Deliverable object is not a file')
      return { byteSize: info.size }
    },
    async readText({ objectKey, maxBytes }) {
      const filePath = localDeliverableObjectPath(config.root, objectKey)
      const info = await stat(filePath)
      if (!info.isFile() || info.size > maxBytes) throw new Error('Deliverable text is too large')
      return await readFile(filePath, 'utf8')
    },
    createDownload(input): DeliverableDownloadTarget {
      return objectUrl('GET', input)
    }
  }
}
