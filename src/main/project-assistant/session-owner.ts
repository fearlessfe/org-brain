import { SessionSchema } from '@orca-cloud/project-assistant-contract'
import {
  AssistantClientError,
  clientError,
  TokenResponseSchema,
  type CredentialStore,
  type PublicSession,
  type StoredSession
} from './client-protocol'
import type { HttpTransport } from './http-transport'

type SessionTicket = { generation: number; signal: AbortSignal }
export type SessionOwner = {
  snapshot(): SessionTicket
  check(ticket: number): void
  replace(): Promise<SessionTicket>
  accept(raw: unknown, ticket: number, expectedSubject?: string): Promise<StoredSession>
  fresh(ticket: number): Promise<StoredSession>
  withSession<T>(ticket: number, request: (session: StoredSession) => Promise<T>): Promise<T>
  getSession(): PublicSession
  peek(): Promise<StoredSession | null>
  subscribe(listener: (session: PublicSession) => void): () => void
  dispose(): void
}
export function createSessionOwner(store: CredentialStore, http: HttpTransport): SessionOwner {
  let current: StoredSession | null = null
  let loaded = false
  let generation = 0
  let controller = new AbortController()
  let refreshing: Promise<StoredSession> | undefined
  const listeners = new Set<(session: PublicSession) => void>()
  async function peek() {
    if (loaded) {
      return current
    }
    const saved = await store.read()
    if (!loaded) {
      current = saved
      loaded = true
    }
    return saved
  }
  function publicSession(): PublicSession {
    return current
      ? SessionSchema.parse({ kind: 'signed-in', subject: current.subject, email: current.email })
      : { kind: 'signed-out' }
  }
  function emit() {
    for (const listener of listeners) {
      try {
        listener(publicSession())
      } catch {
        /* Listener is isolated. */
      }
    }
  }
  function check(ticket: number) {
    if (ticket !== generation) {
      throw clientError('cancelled', 'Session changed')
    }
  }
  function invalidate() {
    generation += 1
    controller.abort()
    controller = new AbortController()
    refreshing = undefined
    current = null
    loaded = true
    emit()
  }
  async function replace() {
    invalidate()
    const ticket = snapshot()
    await store.clear()
    check(ticket.generation)
    return ticket
  }
  function snapshot() {
    return { generation, signal: controller.signal }
  }
  async function accept(raw: unknown, ticket: number, expectedSubject?: StoredSession['subject']) {
    const token = TokenResponseSchema.parse(raw)
    check(ticket)
    if (expectedSubject && token.user.id !== expectedSubject) {
      await replace()
      throw clientError('unauthenticated', 'Session identity changed')
    }
    const session: StoredSession = {
      accessToken: token.access_token,
      refreshToken: token.refresh_token,
      expiresAt: Date.now() + token.expires_in * 1000,
      subject: token.user.id,
      email: token.user.email
    }
    try {
      await store.write(session)
    } catch {
      check(ticket)
      invalidate()
      try {
        await store.clear()
      } catch {
        /* A failed durable write cannot authenticate this process. */
      }
      throw clientError('service-unavailable', 'Could not protect account session')
    }
    check(ticket)
    current = session
    loaded = true
    emit()
    return session
  }
  async function fresh(ticket: number): Promise<StoredSession> {
    await peek()
    check(ticket)
    if (!current) {
      throw clientError('unauthenticated', 'Sign in to the project assistant')
    }
    if (current.expiresAt > Date.now() + 60_000) {
      return current
    }
    if (refreshing) {
      return refreshing
    }
    const previous = current
    const signal = controller.signal
    const pending = (async () => {
      try {
        const raw = await http.json({
          kind: 'auth',
          path: '/token?grant_type=refresh_token',
          body: { refresh_token: previous.refreshToken },
          signal
        })
        return await accept(raw, ticket, previous.subject)
      } catch (error) {
        if (
          ticket === generation &&
          error instanceof AssistantClientError &&
          error.error.code === 'unauthenticated'
        ) {
          await replace()
        }
        throw error
      }
    })()
    refreshing = pending
    try {
      return await pending
    } finally {
      if (refreshing === pending) {
        refreshing = undefined
      }
    }
  }
  return {
    snapshot,
    check,
    replace,
    accept,
    fresh,
    async withSession(ticket, request) {
      const session = await fresh(ticket)
      try {
        return await request(session)
      } catch (error) {
        if (
          error instanceof AssistantClientError &&
          error.error.code === 'unauthenticated' &&
          ticket === generation
        ) {
          // An older request may fail while the refresh is persisting a replacement token.
          if (refreshing) {
            await refreshing.catch(() => {})
          }
          if (ticket === generation && current === session) {
            await replace()
          }
        }
        throw error
      }
    },
    getSession: publicSession,
    peek,
    subscribe(listener: (session: PublicSession) => void) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    dispose() {
      invalidate()
      listeners.clear()
    }
  }
}
