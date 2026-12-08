// Stacked so a screen pushed over another (e.g. /workspaces over /workspaces/[hostId]) hands
// callbacks back to the screen underneath when it pops.
const consumers: ((url: string) => void)[] = []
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
  if (consumers.length === 0) {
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
  const consumer = consumers.at(-1)
  if (consumer) {
    consumer(url)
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
  consumers.push(onCallback)
  if (pendingCallbackUrl !== null) {
    const queued = pendingCallbackUrl
    pendingCallbackUrl = null
    onCallback(queued)
  }
  return () => {
    const index = consumers.lastIndexOf(onCallback)
    if (index !== -1) {
      consumers.splice(index, 1)
    }
  }
}
