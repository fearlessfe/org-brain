import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { API_PREFIX } from '@orca-cloud/project-assistant-contract'
import { ding, lark, token, type RequestVendor } from './http.js'

export const browserProviders = ['dingtalk', 'feishu'] as const
export type BrowserProvider = (typeof browserProviders)[number]
type App = { clientId: string; clientSecret: string; redirectUri: string }
export type OfficeApps = Partial<Record<BrowserProvider, App>>
export const callbackPath = (provider: BrowserProvider) =>
  API_PREFIX + '/connectors/' + provider + '/callback'

export function officeConfiguration(env: NodeJS.ProcessEnv): OfficeApps {
  const apps: OfficeApps = {}
  for (const provider of browserProviders) {
    const prefix = 'PROJECT_ASSISTANT_' + provider.toUpperCase() + '_'
    const clientId = env[prefix + 'CLIENT_ID']
    const clientSecret = env[prefix + 'CLIENT_SECRET']
    const redirectUri = env[prefix + 'REDIRECT_URI']
    if (!clientId && !clientSecret && !redirectUri) continue
    if (!clientId || !clientSecret || !redirectUri || !URL.canParse(redirectUri))
      throw new Error('Incomplete ' + provider + ' OAuth configuration')
    const uri = new URL(redirectUri)
    if (
      uri.protocol !== 'https:' ||
      uri.username ||
      uri.password ||
      uri.hash ||
      uri.search ||
      !uri.pathname.endsWith(callbackPath(provider))
    )
      throw new Error('Invalid ' + provider + ' OAuth redirect')
    apps[provider] = { clientId, clientSecret, redirectUri }
  }
  return apps
}

export const OAuthTokens = z.object({
  app: token,
  access: token,
  refresh: token,
  expires: z.number()
})

export function authorize(provider: BrowserProvider, app: App, state: string) {
  const verifier = randomBytes(48).toString('base64url')
  const params = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    response_type: 'code',
    state
  })
  if (provider === 'dingtalk') {
    params.set('scope', 'openid')
    params.set('prompt', 'consent')
    return { url: 'https://login.dingtalk.com/oauth2/auth?' + params, verifier }
  }
  params.set('code_challenge_method', 'S256')
  params.set('code_challenge', createHash('sha256').update(verifier).digest('base64url'))
  params.set('scope', 'calendar:calendar.event:read offline_access')
  return { url: 'https://accounts.feishu.cn/open-apis/authen/v1/authorize?' + params, verifier }
}

export async function exchange(
  provider: BrowserProvider,
  app: App,
  request: RequestVendor,
  grant: { code: string; verifier: string } | { refresh: string }
) {
  const { clientId, clientSecret, redirectUri } = app
  const grantType = 'code' in grant ? 'authorization_code' : 'refresh_token'
  const fallback = 'refresh' in grant ? grant.refresh : undefined
  if (provider === 'dingtalk') {
    const data = await request(ding + '/oauth2/userAccessToken', {
      clientId,
      clientSecret,
      grantType,
      ...('code' in grant ? { code: grant.code } : { refreshToken: grant.refresh })
    })
    const result = z
      .object({
        accessToken: token,
        refreshToken: token.optional(),
        expireIn: z.number().positive()
      })
      .parse(data)
    return OAuthTokens.parse({
      app: clientId,
      access: result.accessToken,
      refresh: result.refreshToken ?? fallback,
      expires: Date.now() + result.expireIn * 1000
    })
  }
  const data = await request(lark + '/authen/v2/oauth/token', {
    grant_type: grantType,
    client_id: clientId,
    client_secret: clientSecret,
    ...('code' in grant
      ? { code: grant.code, code_verifier: grant.verifier, redirect_uri: redirectUri }
      : { refresh_token: grant.refresh })
  })
  const result = z
    .object({
      code: z.literal(0),
      access_token: token,
      refresh_token: token.optional(),
      expires_in: z.number().positive()
    })
    .parse(data)
  return OAuthTokens.parse({
    app: clientId,
    access: result.access_token,
    refresh: result.refresh_token ?? fallback,
    expires: Date.now() + result.expires_in * 1000
  })
}
