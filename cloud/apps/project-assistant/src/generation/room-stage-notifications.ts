import { EventEmitter, once } from 'node:events'
import type { Pool } from 'pg'

export function createRoomStageNotifications(pool: Pool) {
  const receipts = new EventEmitter()
  return {
    async listen(signal: AbortSignal) {
      const client = await pool.connect()
      const disconnected = new AbortController()
      const stop = () => disconnected.abort()
      const notify = ({ channel, payload }: { channel: string; payload?: string }) => {
        if (channel === 'orca_room_stage' && payload) receipts.emit('stage:' + payload)
      }
      client.on('error', stop)
      client.on('end', stop)
      client.on('notification', notify)
      try {
        await client.query('LISTEN orca_room_stage')
        const done = AbortSignal.any([signal, disconnected.signal])
        if (!done.aborted) await once(done, 'abort')
      } finally {
        client.off('notification', notify)
        client.off('end', stop)
        client.off('error', stop)
        client.release(true)
      }
    },
    async wait(id: string, signal: AbortSignal) {
      // Reconcile host liveness and recover notifications missed during a database reconnect.
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(5000)])
      try {
        await once(receipts, 'stage:' + id, { signal: deadline })
      } catch (error) {
        if (!deadline.aborted) throw error
      }
    }
  }
}
