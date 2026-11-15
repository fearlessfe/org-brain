import { z } from 'zod'

export type CloudSecretExecutor = {
  execute(input: {
    operationId: string
    subject: string
    credentialName: string
    command: {
      program: string
      argv: string[]
      cwd: string
      delivery: { kind: 'stdin' } | { kind: 'env'; name: string }
    }
    value: Uint8Array
    signal: AbortSignal
  }): Promise<'succeeded' | 'failed' | 'unavailable' | 'unverifiable'>
}

const PROTOCOL = 'orca-cloud-secret-executor-v1'
const ReceiptSchema = z
  .object({
    protocol: z.literal(PROTOCOL),
    status: z.enum(['succeeded', 'failed', 'unavailable', 'unverifiable'])
  })
  .strict()
const ConfigurationSchema = z.object({
  url: z.string().url(),
  key: z.string().min(32).max(1024),
  timeoutMs: z.number().int().min(1000).max(60_000).default(45_000)
})

async function readReceipt(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing executor receipt')
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      bytes += result.value.byteLength
      if (bytes > 1024) throw new Error('Invalid executor receipt')
      chunks.push(result.value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally {
    await reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

export function createCloudSecretExecutor(options: {
  url: string
  key: string
  timeoutMs?: number
  transport?: typeof fetch
}): CloudSecretExecutor {
  const parsed = ConfigurationSchema.safeParse(options)
  if (!parsed.success) throw new Error('Invalid secret executor configuration')
  const config = parsed.data
  const url = new URL(config.url)
  if (
    url.protocol !== 'http:' ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('Secret executor requires a private loopback endpoint')
  }
  const transport = options.transport ?? fetch
  const endpoint = new URL('/execute', url).href
  return {
    async execute(input) {
      if (input.signal.aborted) return 'unavailable'
      if (input.value.byteLength < 1 || input.value.byteLength > 64 * 1024) return 'unavailable'
      const bytes = Buffer.from(input.value)
      try {
        const response = await transport(endpoint, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.key}`,
            'Content-Type': 'application/json'
          },
          redirect: 'error',
          signal: AbortSignal.any([input.signal, AbortSignal.timeout(config.timeoutMs)]),
          body: JSON.stringify({
            protocol: PROTOCOL,
            operationId: input.operationId,
            subject: input.subject,
            credentialName: input.credentialName,
            command: input.command,
            valueBase64: bytes.toString('base64')
          })
        })
        if (!response.ok) {
          await response.body?.cancel()
          return [400, 401, 403, 413, 429].includes(response.status)
            ? 'unavailable'
            : 'unverifiable'
        }
        const receipt = ReceiptSchema.safeParse(await readReceipt(response))
        return receipt.success ? receipt.data.status : 'unverifiable'
      } catch {
        // A lost response cannot prove whether the isolated command already ran.
        return 'unverifiable'
      } finally {
        bytes.fill(0)
      }
    }
  }
}
