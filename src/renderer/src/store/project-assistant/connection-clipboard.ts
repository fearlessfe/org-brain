export type ConnectionCopyResult = { kind: 'copied' } | { kind: 'manual'; payload: string }

export async function copyConnectionDetails(details: unknown): Promise<ConnectionCopyResult> {
  const payload = JSON.stringify(details)
  try {
    await window.api.ui.writeClipboardText(payload)
    return { kind: 'copied' }
  } catch {
    return { kind: 'manual', payload }
  }
}
