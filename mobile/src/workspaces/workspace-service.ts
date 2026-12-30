import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils'
import { fetch as expoFetch } from 'expo/fetch'
import * as SecureStore from 'expo-secure-store'
import { createWorkspaceClient } from '../../../src/main/project-assistant/workspace-client'
import {
  AssistantClientError,
  StoredSessionSchema,
  PendingAuthSchema
} from '../../../src/main/project-assistant/client-protocol'
import type { Result } from '@orca-cloud/project-assistant-contract'
import { parseWorkspaceServiceUrl, resolveWorkspaceApiUrl } from './workspace-api-origin'

const DEFAULT_WORKSPACE_AUTH_URL = 'https://124.220.176.204/auth/v1'
const DEFAULT_WORKSPACE_AUTH_ANON_KEY = 'jiesheng-public'

export function openWorkspaceService() {
  const apiUrl = resolveWorkspaceApiUrl()
  const authUrl = parseWorkspaceServiceUrl(
    process.env.EXPO_PUBLIC_PROJECT_ASSISTANT_AUTH_URL || DEFAULT_WORKSPACE_AUTH_URL
  )
  const anonKey =
    process.env.EXPO_PUBLIC_PROJECT_ASSISTANT_AUTH_ANON_KEY || DEFAULT_WORKSPACE_AUTH_ANON_KEY
  if (!apiUrl || !authUrl || !anonKey) {
    return null
  }
  const apiOrigin = new URL(apiUrl).origin
  const key = 'workspace.' + bytesToHex(sha256(utf8ToBytes(apiUrl + '\0' + authUrl)))
  const pending = key + '.email'
  const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }
  const read = (name: string): unknown => JSON.parse(SecureStore.getItem(name, options) ?? 'null')
  const write = async (name: string, data: unknown) =>
    SecureStore.setItem(name, JSON.stringify(data), options)
  return {
    ...createWorkspaceClient({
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
    }),
    apiOrigin
  }
}

export async function valueOf<T>(request: Promise<Result<T>>): Promise<T> {
  const result = await request
  if (result.kind === 'error') {
    throw new AssistantClientError(result.error)
  }
  return result.value
}
