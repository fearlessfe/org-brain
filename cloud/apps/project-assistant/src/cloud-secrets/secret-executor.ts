import { GitLabProjectPageSchema } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'

type ExecutionInput = {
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
}
export type CloudSecretExecutor = {
  projects?(input: ExecutionInput): Promise<z.infer<typeof GitLabProjectPageSchema> | undefined>
  execute(input: ExecutionInput): Promise<'succeeded' | 'failed' | 'unavailable' | 'unverifiable'>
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

async function readReceipt(response: Response, limit: number): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing executor receipt')
  const chunks: Uint8Array[] = []
  let bytes = 0
  try {
    for (;;) {
      const result = await reader.read()
      if (result.done) break
      bytes += result.value.byteLength
      if (bytes > limit) throw new Error('Invalid executor receipt')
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
  async function send(path: string, input: ExecutionInput, limit: number): Promise<unknown> {
    const endpoint = new URL(path, url)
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
        return {
          protocol: PROTOCOL,
          status: [400, 401, 403, 413, 429].includes(response.status)
            ? 'unavailable'
            : 'unverifiable'
        }
      }
      return await readReceipt(response, limit)
    } finally {
      bytes.fill(0)
    }
  }
  function ready(input: ExecutionInput) {
    return (
      !input.signal.aborted && input.value.byteLength >= 1 && input.value.byteLength <= 64 * 1024
    )
  }
  return {
    async execute(input) {
      if (!ready(input)) return 'unavailable'
      try {
        return ReceiptSchema.parse(await send('/execute', input, 1024)).status
      } catch {
        return 'unverifiable'
      }
    },
    async projects(input) {
      if (!ready(input)) return undefined
      try {
        return ReceiptSchema.extend({
          status: z.literal('succeeded'),
          result: GitLabProjectPageSchema
        })
          .strict()
          .parse(await send('/gitlab-projects', input, 65536)).result
      } catch {
        return undefined
      }
    }
  }
}
