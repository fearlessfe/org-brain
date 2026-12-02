import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import { fetch as expoFetch } from 'expo/fetch'
import * as SecureStore from 'expo-secure-store'
import { createWorkspaceClient } from '../../../src/main/project-assistant/workspace-client'
import {
  StoredSessionSchema,
  PendingAuthSchema
} from '../../../src/main/project-assistant/client-protocol'
import type { Result } from '@orca-cloud/project-assistant-contract'

function serviceUrl(value: string | undefined) {
  if (!value) {
    return null
  }
  try {
    const url = new URL(value)
    const simulator =
      __DEV__ &&
      url.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '10.0.2.2', '[::1]'].includes(url.hostname)
    return (url.protocol === 'https:' || simulator) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash
      ? url.href.replace(/\/$/, '')
      : null
  } catch {
    return null
  }
}

const DEFAULT_WORKSPACE_API_URL = 'https://124.220.176.204'
const DEFAULT_WORKSPACE_AUTH_URL = 'https://124.220.176.204/auth/v1'
const DEFAULT_WORKSPACE_AUTH_ANON_KEY = 'jiesheng-public'

export function openWorkspaceService() {
  const apiUrl = serviceUrl(
    process.env.EXPO_PUBLIC_PROJECT_ASSISTANT_API_URL || DEFAULT_WORKSPACE_API_URL
  )
  const authUrl = serviceUrl(
    process.env.EXPO_PUBLIC_PROJECT_ASSISTANT_AUTH_URL || DEFAULT_WORKSPACE_AUTH_URL
  )
  const anonKey =
    process.env.EXPO_PUBLIC_PROJECT_ASSISTANT_AUTH_ANON_KEY || DEFAULT_WORKSPACE_AUTH_ANON_KEY
  if (!apiUrl || !authUrl || !anonKey) {
    return null
  }
  const key = 'workspace.' + bytesToHex(sha256(utf8ToBytes(apiUrl + '\0' + authUrl)))
  const pending = key + '.email'
  const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
  const read = (name: string): unknown => JSON.parse(SecureStore.getItem(name, options) ?? 'null')
  const write = async (name: string, data: unknown) =>
    SecureStore.setItem(name, JSON.stringify(data), options)
  return createWorkspaceClient({
    config: {
      apiUrl,
      authUrl,
      anonKey,
      realtimeUrl: undefined,
      timeoutMs: 15000,
      callbackUrl: 'orca://workspaces'
    },
    request: (url, init) => expoFetch(String(url), init),
    credentialStore: {
      read: async () => StoredSessionSchema.nullable().parse(read(key)),
      write: (value) => write(key, value),
      clear: () => write(key, null),
      readPendingAuth: async () => PendingAuthSchema.nullable().parse(read(pending)),
      writePendingAuth: (value) => write(pending, value),
      clearPendingAuth: () => write(pending, null)
    }
  })
}

export async function valueOf<T>(request: Promise<Result<T>>): Promise<T> {
  const result = await request
  if (result.kind === 'error') {
    throw new Error(result.error.message)
  }
  return result.value
}
