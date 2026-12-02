import {
  AuthOperationSchemas,
  type ProjectAssistantBridge,
  type Result
} from '@orca-cloud/project-assistant-contract'
import {
  clientError,
  parseInput,
  resultOf,
  UserSchema,
  type CredentialStore,
  type PendingAuth,
  type PublicSession
} from './client-protocol'
import type { WorkspaceConnection } from './client-config'
import type { HttpTransport } from './http-transport'
import type { SessionOwner } from './session-owner'

type PendingCallback = PendingAuth & { generation: number }
type AuthActions = Pick<ProjectAssistantBridge, keyof typeof AuthOperationSchemas> & {
  acceptAuthCallback(input: string): Promise<Result<PublicSession>>
}
export function createAuthActions(
  config: WorkspaceConnection,
  http: HttpTransport,
  owner: SessionOwner,
  store: CredentialStore
): AuthActions {
  let pending: PendingCallback | undefined
  let restored = false
  function clearPending() {
    pending = undefined
    restored = true
    store.clearPendingAuth()
  }
  function restorePending() {
    if (restored) {
      return
    }
    restored = true
    const flow = store.readPendingAuth()
    if (flow) {
      pending = { ...flow, generation: owner.snapshot().generation }
    }
  }
  function base64url(bytes: Uint8Array) {
    return btoa(String.fromCharCode(...bytes))
      .replaceAll('+', '-')
      .replaceAll('/', '_')
      .replace(/=+$/, '')
  }
  async function begin(generation: number) {
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)))
    const state = base64url(crypto.getRandomValues(new Uint8Array(32)))
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
    owner.check(generation)
    const flow = { verifier, state, expiresAt: Date.now() + 10 * 60_000 }
    store.writePendingAuth(flow)
    restored = true
    pending = { ...flow, generation }
    const redirect = new URL(config.callbackUrl)
    redirect.searchParams.set('state', state)
    return {
      pathQuery: `?redirect_to=${encodeURIComponent(redirect.href)}`,
      challenge: {
        code_challenge: base64url(new Uint8Array(digest)),
        code_challenge_method: 's256'
      }
    }
  }
  const actions = {
    getSession: (input: unknown) =>
      resultOf(async () => {
        parseInput(AuthOperationSchemas.getSession.input, input)
        const ticket = owner.snapshot()
        if (owner.getSession().kind === 'signed-in') {
          await owner.fresh(ticket.generation)
        }
        owner.check(ticket.generation)
        return owner.getSession()
      }),
    signIn: (input: unknown) =>
      resultOf(async () => {
        const credentials = parseInput(AuthOperationSchemas.signIn.input, input)
        clearPending()
        const ticket = owner.replace()
        const raw = await http.json({
          kind: 'auth',
          path: '/token?grant_type=password',
          body: credentials,
          signal: ticket.signal
        })
        owner.accept(raw, ticket.generation)
        return owner.getSession()
      }),
    signUp: (input: unknown) =>
      resultOf(async () => {
        const credentials = parseInput(AuthOperationSchemas.signUp.input, input)
        const ticket = owner.replace()
        const flow = await begin(ticket.generation)
        const raw = await http.json({
          kind: 'auth',
          path: `/signup${flow.pathQuery}`,
          body: { ...credentials, ...flow.challenge },
          signal: ticket.signal
        })
        owner.check(ticket.generation)
        if (typeof raw !== 'object' || raw === null || 'access_token' in raw) {
          throw clientError('unsupported-capability', 'Email confirmation is required')
        }
        UserSchema.parse(raw)
        return AuthOperationSchemas.signUp.output.parse({ kind: 'confirmation-required' })
      }),
    signOut: (input: unknown) =>
      resultOf(async () => {
        parseInput(AuthOperationSchemas.signOut.input, input)
        const previous = owner.peek()
        clearPending()
        const ticket = owner.replace()
        if (previous) {
          await http.json({
            kind: 'auth',
            path: '/logout',
            token: previous.accessToken,
            signal: new AbortController().signal
          })
        }
        owner.check(ticket.generation)
        return AuthOperationSchemas.signOut.output.parse({ kind: 'signed-out' })
      }),
    requestPasswordReset: (input: unknown) =>
      resultOf(async () => {
        const request = parseInput(AuthOperationSchemas.requestPasswordReset.input, input)
        const ticket = owner.replace()
        const flow = await begin(ticket.generation)
        await http.json({
          kind: 'auth',
          path: `/recover${flow.pathQuery}`,
          body: { ...request, ...flow.challenge },
          signal: ticket.signal
        })
        owner.check(ticket.generation)
        return AuthOperationSchemas.requestPasswordReset.output.parse({ kind: 'requested' })
      }),
    updatePassword: (input: unknown) =>
      resultOf(async () => {
        const request = parseInput(AuthOperationSchemas.updatePassword.input, input)
        const ticket = owner.snapshot()
        await owner.withSession(ticket.generation, async (session) => {
          const updated = await http.json({
            kind: 'auth',
            path: '/user',
            method: 'PUT',
            body: request,
            token: session.accessToken,
            signal: ticket.signal
          })
          owner.check(ticket.generation)
          if (UserSchema.parse(updated).id !== session.subject) {
            throw clientError('unauthenticated', 'Account identity changed')
          }
        })
        return AuthOperationSchemas.updatePassword.output.parse({ kind: 'updated' })
      })
  } satisfies Pick<ProjectAssistantBridge, keyof typeof AuthOperationSchemas>
  return {
    ...actions,
    acceptAuthCallback: (input: string) =>
      resultOf<PublicSession>(async () => {
        const url = new URL(input)
        const allowed = new URL(config.callbackUrl)
        restorePending()
        const flow = pending
        const code = url.searchParams.get('code')
        if (
          !flow ||
          flow.expiresAt < Date.now() ||
          !code ||
          code.length > 4096 ||
          url.hash ||
          url.protocol !== allowed.protocol ||
          url.host !== allowed.host ||
          url.pathname !== allowed.pathname ||
          url.username ||
          url.password ||
          url.searchParams.get('state') !== flow.state ||
          [...url.searchParams.keys()].some((key) => !['code', 'state'].includes(key)) ||
          url.searchParams.getAll('code').length !== 1 ||
          url.searchParams.getAll('state').length !== 1
        ) {
          throw clientError('invalid-input', 'Invalid account callback')
        }
        owner.check(flow.generation)
        clearPending()
        const ticket = owner.snapshot()
        const raw = await http.json({
          kind: 'auth',
          path: '/token?grant_type=pkce',
          body: { auth_code: code, code_verifier: flow.verifier },
          signal: ticket.signal
        })
        owner.accept(raw, flow.generation)
        return owner.getSession()
      })
  }
}
