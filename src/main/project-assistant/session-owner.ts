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
  replace(): SessionTicket
  accept(raw: unknown, ticket: number, expectedSubject?: string): StoredSession
  fresh(ticket: number): Promise<StoredSession>
  withSession<T>(ticket: number, request: (session: StoredSession) => Promise<T>): Promise<T>
  getSession(): PublicSession
  peek(): StoredSession | null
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
  function load() {
    if (!loaded) {
      current = store.read()
      loaded = true
    }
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
  function replace() {
    invalidate()
    store.clear()
    return { generation, signal: controller.signal }
  }
  function snapshot() {
    load()
    return { generation, signal: controller.signal }
  }
  function accept(raw: unknown, ticket: number, expectedSubject?: StoredSession['subject']) {
    const token = TokenResponseSchema.parse(raw)
    check(ticket)
    if (expectedSubject && token.user.id !== expectedSubject) {
      replace()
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
      store.write(session)
    } catch {
      invalidate()
      try {
        store.clear()
      } catch {
        /* A failed durable write cannot authenticate this process. */
      }
      throw clientError('service-unavailable', 'Could not protect account session')
    }
    current = session
    loaded = true
    emit()
    return session
  }
  async function fresh(ticket: number): Promise<StoredSession> {
    load()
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
        return accept(raw, ticket, previous.subject)
      } catch (error) {
        if (
          ticket === generation &&
          error instanceof AssistantClientError &&
          error.error.code === 'unauthenticated'
        ) {
          replace()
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
          ticket === generation &&
          current === session
        ) {
          replace()
        }
        throw error
      }
    },
    getSession() {
      load()
      return publicSession()
    },
    peek() {
      load()
      return current
    },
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
