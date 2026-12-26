import { unrefTimer } from '../../shared/timers/unref-timer'
import { delayUnlessAborted } from '../../shared/concurrency/abort-aware-delay'
import {
  API_PREFIX,
  ProjectChangePageSchema,
  WatchProjectSchema,
  type ProjectChange,
  type ProjectId,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { clientError, failure, resultOf, AssistantClientError } from './client-protocol'
import type { WorkspaceConnection } from './client-config'
import type { HttpTransport } from './http-transport'
import type { SessionOwner } from './session-owner'
export type OpenProjectChannel = (input: {
  config: WorkspaceConnection
  projectId: ProjectId
  token: string
  signal: AbortSignal
  wake(): void
}) => Promise<{ isOpen(): boolean; updateToken(token: string): void; close(): void } | null>

export function createProjectChangeWatcher(input: {
  config: WorkspaceConnection
  owner: SessionOwner
  http: HttpTransport
  openChannel?: OpenProjectChannel
  pollIntervalMs?: number
}) {
  const openChannel = input.openChannel
  const pollIntervalMs = input.pollIntervalMs ?? (openChannel ? 15_000 : 5_000)
  if (!Number.isSafeInteger(pollIntervalMs) || pollIntervalMs < 10 || pollIntervalMs > 60_000) {
    throw new Error('Invalid project notification polling interval')
  }
  return (raw: unknown, listener: (event: Result<ProjectChange>) => void) =>
    resultOf(async () => {
      const watch = WatchProjectSchema.parse(raw)
      const ticket = input.owner.snapshot()
      const local = new AbortController()
      const signal = AbortSignal.any([local.signal, ticket.signal])
      let sequence = watch.after
      let dirty = false
      let resume: (() => void) | undefined
      let channel: Awaited<ReturnType<OpenProjectChannel>> | undefined
      function wake() {
        dirty = true
        resume?.()
      }
      const needsConnection = () => !!openChannel && channel !== null && !channel?.isOpen()
      async function connect(open: OpenProjectChannel) {
        const session = await input.owner.fresh(ticket.generation)
        const connected = await open({
          config: input.config,
          projectId: watch.projectId,
          token: session.accessToken,
          signal,
          wake
        })
        if (signal.aborted) {
          connected?.close()
          throw clientError('cancelled', 'Project subscription cancelled')
        }
        input.owner.check(ticket.generation)
        return connected
      }
      async function replay() {
        for (;;) {
          const rawPage = await input.owner.withSession(ticket.generation, (session) => {
            channel?.updateToken(session.accessToken)
            return input.http.json({
              kind: 'api',
              path: `${API_PREFIX}/projects/${watch.projectId}/changes`,
              body: { after: sequence },
              token: session.accessToken,
              signal
            })
          })
          input.owner.check(ticket.generation)
          if (signal.aborted) {
            return
          }
          const page = ProjectChangePageSchema.parse(rawPage)
          if (
            page.items.some(
              (change, index) =>
                change.projectId !== watch.projectId || change.sequence !== sequence + index + 1
            )
          ) {
            throw clientError('cursor-expired', 'Project changes require reload')
          }
          for (const change of page.items) {
            if (signal.aborted) {
              return
            }
            input.owner.check(ticket.generation)
            listener({ kind: 'ok', value: change })
            sequence = change.sequence
          }
          if (!page.hasMore) {
            return
          }
        }
      }
      async function wait() {
        if (dirty || signal.aborted) {
          return
        }
        await new Promise<void>((resolve) => {
          const done = () => {
            clearTimeout(timer)
            signal.removeEventListener('abort', done)
            resume = undefined
            resolve()
          }
          const timer = setTimeout(
            done,
            channel === null ? (input.pollIntervalMs ?? 5_000) : pollIntervalMs
          )
          unrefTimer(timer)
          resume = done
          signal.addEventListener('abort', done, { once: true })
          if (signal.aborted || dirty) {
            done()
          }
        })
      }
      async function synchronize() {
        for (let retries = 0; ; retries++) {
          try {
            if (openChannel && needsConnection()) {
              channel = await connect(openChannel)
            }
            await replay()
            return
          } catch (error) {
            if (
              signal.aborted ||
              (error instanceof AssistantClientError && !error.error.retryable)
            ) {
              throw error
            }
            if (retries >= 3) {
              throw clientError('service-unavailable', 'Project notifications disconnected', true)
            }
            await delayUnlessAborted(250 * (retries + 1), signal)
            signal.throwIfAborted()
          }
        }
      }
      try {
        await synchronize()
      } catch (error) {
        local.abort()
        channel?.close()
        throw error
      }
      async function consume() {
        let connectedAt = Date.now()
        let rapidDisconnects = 0
        while (!signal.aborted) {
          await wait()
          dirty = false
          if (signal.aborted) {
            break
          }
          const reconnecting = needsConnection()
          if (reconnecting) {
            if (Date.now() - connectedAt < 5_000) {
              rapidDisconnects = Math.min(rapidDisconnects + 1, 6)
              if (rapidDisconnects > 1) {
                const base = Math.min(10_000, 250 * 2 ** (rapidDisconnects - 1))
                await delayUnlessAborted(base + Math.floor(Math.random() * 100), signal)
                signal.throwIfAborted()
              }
            } else {
              rapidDisconnects = 0
            }
          }
          await synchronize()
          if (reconnecting) {
            connectedAt = Date.now()
          }
        }
      }
      void consume()
        .catch((error: unknown) => {
          if (!signal.aborted) {
            listener(failure(error))
          }
        })
        .finally(() => {
          local.abort()
          channel?.close()
        })
      return {
        unsubscribe() {
          local.abort()
          channel?.close()
        }
      }
    })
}
