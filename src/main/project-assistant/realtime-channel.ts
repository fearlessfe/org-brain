import WebSocket from 'ws'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { ProjectChangeSchema, type ProjectId } from '@orca-cloud/project-assistant-contract'
import { clientError } from './client-protocol'
import type { WorkspaceConnection } from './client-config'

const FrameSchema = lazyZodSchema(() =>
  z.object({
    topic: z.string(),
    event: z.string(),
    ref: z.string().nullable().optional(),
    payload: z.unknown()
  })
)
const ReplySchema = lazyZodSchema(() =>
  z.object({
    status: z.enum(['ok', 'error']),
    response: z.object({ reason: z.string().optional() }).optional()
  })
)
const BroadcastSchema = lazyZodSchema(() =>
  z.object({
    type: z.literal('broadcast'),
    event: z.literal('project-change'),
    payload: z.unknown()
  })
)

export function openPrivateProjectChannel(input: {
  config: WorkspaceConnection
  projectId: ProjectId
  token: string
  signal: AbortSignal
  wake(): void
}) {
  if (!input.config.realtimeUrl) {
    throw clientError('unsupported-capability', 'Project notifications are not configured')
  }
  if (input.signal.aborted) {
    throw clientError('cancelled', 'Project subscription cancelled')
  }
  const url = new URL(`${input.config.realtimeUrl}/websocket`)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('apikey', input.config.anonKey)
  url.searchParams.set('vsn', '1.0.0')
  const topic = `realtime:project-assistant:project:${input.projectId}`
  const socket = new WebSocket(url, {
    followRedirects: false,
    handshakeTimeout: input.config.timeoutMs,
    maxPayload: 16_384
  })
  let joined = false
  let reference = 1
  let heartbeat: ReturnType<typeof setInterval> | undefined
  let pendingHeartbeat: string | undefined
  let currentToken = input.token
  const timeout = setTimeout(() => socket.terminate(), input.config.timeoutMs)
  timeout.unref()
  const close = () => socket.terminate()
  input.signal.addEventListener('abort', close, { once: true })
  if (input.signal.aborted) {
    close()
  }
  function send(event: string, payload: unknown, target = topic) {
    const ref = String(++reference)
    socket.send(
      JSON.stringify({
        topic: target,
        event,
        payload,
        ref,
        join_ref: target === topic ? '1' : null
      })
    )
    return ref
  }
  return new Promise<{
    isOpen(): boolean
    updateToken(token: string): void
    close(): void
  } | null>((resolve, reject) => {
    function unavailable() {
      reject(clientError('service-unavailable', 'Project notification channel unavailable', true))
      socket.terminate()
    }
    socket.on('unexpected-response', (_request, response) => {
      // Upgrade authenticates the gateway key only. User authorization happens at join and on every HTTP replay.
      if (response.statusCode === 401) {
        resolve(null)
      }
      response.destroy()
      socket.terminate()
    })
    socket.on('open', () => {
      socket.send(
        JSON.stringify({
          topic,
          event: 'phx_join',
          ref: '1',
          join_ref: '1',
          payload: {
            config: {
              broadcast: { self: false, ack: false },
              presence: { key: '' },
              postgres_changes: [],
              private: true
            },
            access_token: input.token
          }
        })
      )
    })
    socket.on('message', (data, binary) => {
      try {
        if (binary) {
          throw new Error('Invalid notification frame')
        }
        const frame = FrameSchema.parse(JSON.parse(data.toString()))
        if (
          frame.topic === 'phoenix' &&
          frame.event === 'phx_reply' &&
          frame.ref === pendingHeartbeat
        ) {
          if (ReplySchema.parse(frame.payload).status !== 'ok') {
            throw new Error('Heartbeat rejected')
          }
          pendingHeartbeat = undefined
          return
        }
        if (frame.topic !== topic) {
          return
        }
        if (frame.event === 'phx_reply' && frame.ref === '1' && !joined) {
          const reply = ReplySchema.parse(frame.payload)
          if (reply.status === 'error') {
            const reason = reply.response?.reason
            if (
              reason?.startsWith('MissingPartition:') ||
              reason?.startsWith('InitializingProjectConnection:')
            ) {
              unavailable()
              return
            }
            reject(clientError('unauthenticated', 'Private project channel denied'))
            socket.terminate()
            return
          }
          joined = true
          clearTimeout(timeout)
          heartbeat = setInterval(() => {
            if (pendingHeartbeat) {
              return socket.terminate()
            }
            pendingHeartbeat = send('heartbeat', {}, 'phoenix')
          }, 25_000)
          heartbeat.unref()
          resolve({
            isOpen: () => socket.readyState === WebSocket.OPEN,
            updateToken(token) {
              if (token !== currentToken && socket.readyState === WebSocket.OPEN) {
                currentToken = token
                send('access_token', { access_token: token })
              }
            },
            close
          })
        } else if (frame.event === 'broadcast' && joined) {
          const payload = BroadcastSchema.safeParse(frame.payload)
          if (!payload.success) {
            return
          }
          const change = ProjectChangeSchema.safeParse(payload.data.payload)
          if (change.success && change.data.projectId !== input.projectId) {
            throw new Error('Notification scope mismatch')
          }
          input.wake()
        } else if (frame.event === 'phx_error' || frame.event === 'phx_close') {
          socket.terminate()
        }
      } catch {
        unavailable()
      }
    })
    socket.on('error', unavailable)
    socket.on('close', () => {
      clearTimeout(timeout)
      clearInterval(heartbeat)
      input.signal.removeEventListener('abort', close)
      unavailable()
      if (joined) {
        input.wake()
      }
    })
  })
}
