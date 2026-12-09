const DEFAULT_WORKSPACE_API_URL = 'https://124.220.176.204'

export function parseWorkspaceServiceUrl(value: string | undefined): string | null {
  if (!value) {
    return null
  }
  try {
    const url = new URL(value)
    const isDev = typeof __DEV__ !== 'undefined' && __DEV__
    const simulator =
      isDev &&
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

export function resolveWorkspaceApiUrl(): string | null {
  return parseWorkspaceServiceUrl(
    process.env.EXPO_PUBLIC_PROJECT_ASSISTANT_API_URL || DEFAULT_WORKSPACE_API_URL
  )
}

export function resolveWorkspaceApiOrigin(): string | null {
  const apiUrl = resolveWorkspaceApiUrl()
  return apiUrl ? new URL(apiUrl).origin : null
}
