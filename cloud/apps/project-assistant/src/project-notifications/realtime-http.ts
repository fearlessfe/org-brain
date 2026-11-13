import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

type PublicationOptions = {
  method: 'POST'
  redirect: 'error'
  headers: Record<string, string>
  body: string
  signal: AbortSignal
}

export function requestRealtimePublication(url: string, options: PublicationOptions) {
  const target = new URL(url)
  const request = target.protocol === 'https:' ? httpsRequest : httpRequest
  // Node fetch discards Host, which self-hosted Realtime uses to select the tenant.
  return new Promise<{ ok: boolean; body: { cancel(): Promise<void> } }>((resolve, reject) => {
    const outgoing = request(
      target,
      { method: options.method, headers: options.headers, signal: options.signal },
      (response) => {
        response.on('error', reject)
        resolve({
          ok:
            response.statusCode !== undefined &&
            response.statusCode >= 200 &&
            response.statusCode < 300,
          body: {
            async cancel() {
              response.destroy()
            }
          }
        })
      }
    )
    outgoing.on('error', reject)
    outgoing.end(options.body)
  })
}
