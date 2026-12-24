import { z } from 'zod'

export const ding = 'https://api.dingtalk.com/v1.0'
export const lark = 'https://open.feishu.cn/open-apis'
export const wecom = 'https://qyapi.weixin.qq.com'
export const token = z.string().min(1).max(8192)
export const feishuResponse = z.object({ code: z.literal(0), data: z.unknown() })

export function vendorRequest(transport: typeof fetch) {
  const signal = AbortSignal.timeout(18000)
  return async (
    url: string,
    body?: object,
    headers: Record<string, string> = {}
  ): Promise<unknown> => {
    const response = await transport(url, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      signal,
      headers: { ...headers, ...(body && { 'Content-Type': 'application/json' }) },
      ...(body && { body: JSON.stringify(body) })
    })
    if (!response.ok || !response.body) {
      await response.body?.cancel()
      throw new Error('Provider unavailable')
    }
    const reader = response.body.getReader()
    const bytes: Uint8Array[] = []
    let size = 0
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) break
      size += chunk.value.byteLength
      if (size > 4 * 1024 * 1024) {
        await reader.cancel()
        throw new Error('Provider response too large')
      }
      bytes.push(chunk.value)
    }
    return JSON.parse(Buffer.concat(bytes).toString('utf8'))
  }
}
export type RequestVendor = ReturnType<typeof vendorRequest>
