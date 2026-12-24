import { McpClient, StreamableHttpTransport } from '@earendil-works/pi-mcp'
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library'
import { z } from 'zod'
import {
  API_PREFIX,
  GoogleSourceSchema,
  type GoogleSource,
  type PersonalConnectorItem
} from '@orca-cloud/project-assistant-contract'

export const googleCallbackPath = API_PREFIX + '/connectors/google/callback'
const scopes = {
  gmail: 'https://www.googleapis.com/auth/gmail.readonly',
  calendar: 'https://www.googleapis.com/auth/calendar.events.readonly',
  drive: 'https://www.googleapis.com/auth/drive.readonly'
}

export function googleConfiguration(env: NodeJS.ProcessEnv) {
  const clientId = env.PROJECT_ASSISTANT_GOOGLE_CLIENT_ID
  const clientSecret = env.PROJECT_ASSISTANT_GOOGLE_CLIENT_SECRET
  const redirectUri = env.PROJECT_ASSISTANT_GOOGLE_REDIRECT_URI
  if (!clientId && !clientSecret && !redirectUri) return undefined
  if (!clientId || !clientSecret || !redirectUri || !URL.canParse(redirectUri)) {
    throw new Error('Incomplete Google connector configuration')
  }
  const uri = new URL(redirectUri)
  if (
    uri.protocol !== 'https:' ||
    uri.username ||
    uri.password ||
    uri.search ||
    uri.hash ||
    !uri.pathname.endsWith(googleCallbackPath)
  )
    throw new Error('Invalid Google connector callback')
  return { clientId, clientSecret, redirectUri }
}

export function createGoogleConnector(config: NonNullable<ReturnType<typeof googleConfiguration>>) {
  const client = () =>
    new OAuth2Client({ ...config, transporterOptions: { signal: AbortSignal.timeout(12000) } })
  return {
    async authorize(state: string) {
      const auth = client()
      const { codeVerifier, codeChallenge } = await auth.generateCodeVerifierAsync()
      const url = auth.generateAuthUrl({
        state,
        access_type: 'offline',
        prompt: 'consent select_account',
        code_challenge_method: CodeChallengeMethod.S256,
        code_challenge: codeChallenge,
        scope: ['openid', 'email', ...Object.values(scopes)]
      })
      return { url, codeVerifier }
    },
    async exchange(code: string, codeVerifier: string) {
      const auth = client()
      const { tokens } = await auth.getToken({ code, codeVerifier })
      if (!tokens.id_token || !tokens.refresh_token) throw new Error('Missing offline grant')
      const ticket = await auth.verifyIdToken({
        idToken: tokens.id_token,
        audience: config.clientId
      })
      const profile = ticket.getPayload()
      const granted = new Set(tokens.scope?.split(' '))
      const sources = GoogleSourceSchema.options.filter((source) => granted.has(scopes[source]))
      if (!profile?.email_verified || !profile.email || !sources.length)
        throw new Error('Missing scope')
      return { email: profile.email, secret: tokens.refresh_token, sources }
    },
    async read(source: GoogleSource, refreshToken: string, filter: string) {
      const auth = client()
      auth.setCredentials({ refresh_token: refreshToken })
      const { token } = await auth.getAccessToken()
      if (!token) throw new Error('Missing Google access')
      return readGoogle(source, token, filter)
    }
  }
}

const message = z.object({
  subject: z.string().optional(),
  sender: z.string().optional(),
  date: z.string().optional(),
  snippet: z.string().optional()
})
const event = z.object({
  summary: z.string().optional(),
  location: z.string().optional(),
  start: z
    .object({
      date: z.string().optional(),
      dateTime: z.string().optional(),
      timeZone: z.string().optional()
    })
    .optional()
})
const file = z.object({
  title: z.string().optional(),
  modifiedTime: z.string().optional(),
  ownerName: z.string().optional(),
  contentSnippet: z.string().optional()
})

function item(
  title: string | undefined,
  detail: (string | undefined)[],
  excerpt?: string
): PersonalConnectorItem {
  return {
    title: (title ?? '').slice(0, 320),
    detail: detail.filter(Boolean).join(' · ').slice(0, 400),
    excerpt: (excerpt ?? '').slice(0, 800)
  }
}

export async function readGoogle(
  source: GoogleSource,
  token: string,
  filter: string,
  request: typeof fetch = fetch
): Promise<PersonalConnectorItem[]> {
  const client = new McpClient({ name: 'Orca', version: '1.0', requestTimeoutMs: 10000 })
  const signal = AbortSignal.timeout(12000)
  const url = 'https://' + GoogleSourceSchema.parse(source) + 'mcp.googleapis.com/mcp/v1self'
  const transport = new StreamableHttpTransport({
    url,
    headers: { Authorization: 'Bearer ' + token },
    openGetStream: false,
    maxMessageBytes: 1024 * 1024,
    fetch: (target, init) =>
      request(target, {
        ...init,
        redirect: 'error',
        signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal
      })
  })
  try {
    await client.connect(transport)
    const result =
      source === 'gmail'
        ? await client.callTool('search_threads', {
            query: filter,
            pageSize: 10,
            view: 'THREAD_VIEW_SUMMARY'
          })
        : source === 'calendar'
          ? await client.callTool('list_events', {
              fullText: filter,
              orderBy: 'startTime',
              pageSize: 10
            })
          : filter
            ? await client.callTool('search_files', {
                query:
                  "fullText contains '" +
                  filter.replaceAll('\\', '\\\\').replaceAll("'", "\\'") +
                  "'",
                snippetVerbosity: 'BRIEF',
                pageSize: 10
              })
            : await client.callTool('list_recent_files', { pageSize: 10 })
    if (result.isError) throw new Error('Google tool failed')
    const block = result.content?.find((part) => part.type === 'text')
    const data: unknown = result.structuredContent ?? JSON.parse(block?.text ?? 'null')
    if (source === 'calendar') {
      return z
        .object({ events: z.array(event).default([]) })
        .parse(data)
        .events.slice(0, 10)
        .map((e) =>
          item(e.summary, [e.start?.dateTime ?? e.start?.date, e.start?.timeZone, e.location])
        )
    }
    if (source === 'drive') {
      return z
        .object({ files: z.array(file).default([]) })
        .parse(data)
        .files.slice(0, 10)
        .map((f) => item(f.title, [f.ownerName, f.modifiedTime], f.contentSnippet))
    }
    return z
      .object({ threads: z.array(z.object({ messages: z.array(message) })).default([]) })
      .parse(data)
      .threads.slice(0, 10)
      .map((thread) => {
        const m = thread.messages.at(-1)
        return item(m?.subject, [m?.sender, m?.date], m?.snippet)
      })
  } finally {
    await client.close()
  }
}
