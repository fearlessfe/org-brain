import { setTimeout } from 'node:timers/promises'

export function check(condition, step) {
  if (!condition) throw new Error(step)
}

export function createAuthTestClient(config) {
  const mailIds = new Set()
  async function request(base, path, { data, token, method, auth = false } = {}) {
    const response = await fetch(`${base}${path}`, {
      method: method ?? (data === undefined ? 'GET' : 'POST'),
      headers: {
        ...(auth ? { apikey: config.anonKey } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(data === undefined ? {} : { 'Content-Type': 'application/json' })
      },
      body: data === undefined ? undefined : JSON.stringify(data),
      redirect: 'error',
      signal: AbortSignal.timeout(15000)
    })
    const text = await response.text()
    return {
      status: response.status,
      body:
        text && response.headers.get('content-type')?.includes('application/json')
          ? JSON.parse(text)
          : undefined
    }
  }
  const auth = (path, options = {}) => request(config.authUrl, path, { ...options, auth: true })
  async function verificationLink(email, type) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const result = await request(
        config.mailpitUrl,
        `/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`
      )
      check(result.status === 200, 'mail-search')
      for (const summary of result.body.messages ?? []) {
        if (!summary.To?.some((recipient) => recipient.Address === email)) continue
        mailIds.add(summary.ID)
        const message = await request(
          config.mailpitUrl,
          `/api/v1/message/${encodeURIComponent(summary.ID)}`
        )
        check(message.status === 200, 'mail-read')
        const html = String(message.body.HTML).replaceAll('&amp;', '&')
        const links = html.match(/https?:\/\/[^\s<>"']+/g) ?? []
        for (const link of links) {
          const url = new URL(link)
          if (url.searchParams.get('type') !== type) continue
          const token = url.searchParams.get('token')
          if (token) return url.href
        }
      }
      await setTimeout(500)
    }
    throw new Error('mail-verification-timeout')
  }
  async function verificationToken(email, type) {
    const token = new URL(await verificationLink(email, type)).searchParams.get('token')
    check(token, 'mail-token')
    return token
  }
  async function cleanupMail() {
    if (mailIds.size === 0) return
    const response = await request(config.mailpitUrl, '/api/v1/messages', {
      method: 'DELETE',
      data: { IDs: [...mailIds] }
    })
    check(response.status === 200 || response.status === 204, 'mail-cleanup')
  }
  return { auth, verificationToken, verificationLink, cleanupMail }
}
