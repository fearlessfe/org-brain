import { randomUUID } from 'node:crypto'
import { mkdir, open } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { SqliteStorage } from '@earendil-works/pi-durable/storage/sqlite'
import { NodeSqliteDatabase } from '@earendil-works/pi-durable/storage/sqlite/node'
import { type ConversationId } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'

const StoreIdentity = z.object({ room: z.string().uuid(), id: z.string().uuid() })

export async function openPiRoomStorage(
  directory: string,
  conversationId: ConversationId,
  bindStore: (id: string) => Promise<void>
) {
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const file = join(directory, conversationId + '.sqlite')
  await (await open(file, 'a', 0o600)).close()
  const sqlite = new DatabaseSync(file)
  try {
    // Hold the file lock across model calls, including after a PostgreSQL connection loss.
    sqlite.exec('PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL')
    sqlite.exec(
      'CREATE TABLE IF NOT EXISTS orca_room_store (slot INTEGER PRIMARY KEY CHECK(slot=1), room TEXT NOT NULL, id TEXT NOT NULL)'
    )
    sqlite
      .prepare(
        'INSERT INTO orca_room_store(slot,room,id) VALUES(1,?,?) ON CONFLICT(slot) DO NOTHING'
      )
      .run(conversationId, randomUUID())
    const identity = StoreIdentity.parse(
      sqlite.prepare('SELECT room,id FROM orca_room_store WHERE slot=1').get()
    )
    if (identity.room !== conversationId) throw new Error('Pi room storage belongs to another room')
    await bindStore(identity.id)
    return await SqliteStorage.open(new NodeSqliteDatabase(sqlite))
  } catch (error) {
    if (sqlite.isOpen) sqlite.close()
    throw error
  }
}
