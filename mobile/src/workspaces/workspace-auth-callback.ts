let activeConsumer: ((url: string) => void) | null = null
let pendingCallbackUrl: string | null = null
let claimedInitialUrl: string | null = null

export function isWorkspaceAuthCallbackUrl(value: string): boolean {
  try {
    const url = new URL(value.trim())
    return (
      url.protocol === 'orca:' &&
      url.host === 'workspaces' &&
      (url.pathname === '' || url.pathname === '/') &&
      url.search.length > 1
    )
  } catch {
    return false
  }
}

export function shouldSuppressWorkspaceCallbackRoute(path: string): boolean {
  if (activeConsumer === null) {
    return false
  }
  return isWorkspaceAuthCallbackUrl(path) || /^\/workspaces\/?\?.+/.test(path.trim())
}

export function takeWorkspaceAuthCallback(url: string, options?: { initial?: boolean }): boolean {
  if (!isWorkspaceAuthCallbackUrl(url)) {
    return false
  }
  if (options?.initial) {
    if (claimedInitialUrl === url) {
      return true
    }
    claimedInitialUrl = url
  }
  if (activeConsumer) {
    activeConsumer(url)
  } else {
    pendingCallbackUrl = url
  }
  return true
}

export function claimInitialWorkspaceAuthCallback(url: string): boolean {
  if (!isWorkspaceAuthCallbackUrl(url) || claimedInitialUrl === url) {
    return false
  }
  claimedInitialUrl = url
  return true
}

export function subscribeWorkspaceAuthCallback(onCallback: (url: string) => void): () => void {
  activeConsumer = onCallback
  if (pendingCallbackUrl !== null) {
    const queued = pendingCallbackUrl
    pendingCallbackUrl = null
    onCallback(queued)
  }
  return () => {
    if (activeConsumer === onCallback) {
      activeConsumer = null
    }
  }
}
