import { randomUUID } from 'node:crypto'
import { SnapshotSchema } from '@orca-cloud/project-assistant-contract'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createContextDatabase,
  contextIdentity as identity,
  otherContextIdentity as other,
  contextOk as ok
} from '../../test-support/project-context-database.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { persistContextSnapshot } from './context-snapshot-store.js'

describe.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'P06 real PostgreSQL snapshot persistence',
  () => {
    let database: Awaited<ReturnType<typeof createContextDatabase>>
    beforeAll(async () => {
      database = await createContextDatabase()
    })
    afterAll(async () => {
      await database?.close()
    })
    const save = (snapshot: Parameters<typeof persistContextSnapshot>[0]['snapshot']) =>
      domainTransaction(database.applicationPool, (client) =>
        persistContextSnapshot({ client, identity, snapshot })
      )

    it('persists one immutable snapshot per attempt and reads it through current authorization', async () => {
      const fixture = await database.turn()
      const snapshot = await database.snapshot(fixture)
      expect(await save(snapshot)).toEqual(snapshot)
      expect(await save(snapshot)).toEqual(snapshot)
      expect(
        ok(
          await database.contextDomain.getSnapshot({ identity, input: { snapshotId: snapshot.id } })
        )
      ).toEqual(snapshot)
      expect(
        (
          await database.pool.query(
            'SELECT id FROM project_assistant.context_snapshots WHERE attempt_id=$1',
            [fixture.attemptId]
          )
        ).rows
      ).toHaveLength(1)
      await expect(
        save(SnapshotSchema.parse({ ...snapshot, id: randomUUID() }))
      ).rejects.toMatchObject({ detail: { code: 'attempt-conflict' } })
      await expect(
        database.pool.query(
          'UPDATE project_assistant.context_snapshots SET subject=$2 WHERE id=$1',
          [snapshot.id, other.subject]
        )
      ).rejects.toMatchObject({ code: '23514' })
      await expect(
        database.pool.query('DELETE FROM project_assistant.context_snapshots WHERE id=$1', [
          snapshot.id
        ])
      ).rejects.toMatchObject({ code: '23514' })
    })

    it('rejects a snapshot assembled before an intervening context edit', async () => {
      const fixture = await database.turn()
      const snapshot = await database.snapshot(fixture)
      ok(
        await database.contextDomain.patchContext({
          identity,
          input: {
            projectId: fixture.project.id,
            requestId: randomUUID(),
            expectedVersion: 0,
            patch: [
              {
                kind: 'add',
                category: 'constraint',
                text: 'Changed during counting',
                source: { kind: 'manual' }
              }
            ]
          }
        })
      )
      await expect(save(snapshot)).rejects.toMatchObject({
        detail: { code: 'version-conflict', currentVersion: 1 }
      })
      expect(
        (
          await database.pool.query(
            'SELECT id FROM project_assistant.context_snapshots WHERE attempt_id=$1',
            [fixture.attemptId]
          )
        ).rows
      ).toHaveLength(0)
      const latest = await database.snapshot(fixture)
      expect(await save(latest)).toEqual(latest)
      expect(latest.input.messages[0]?.content).toContain('Changed during counting')
    })

    it('rejects legacy snapshots embedding another private room even for a member of both rooms', async () => {
      const origin = await database.turn()
      const destination = await database.turn(identity, origin.project)
      ok(
        await database.contextDomain.patchContext({
          identity,
          input: {
            projectId: origin.project.id,
            requestId: randomUUID(),
            expectedVersion: 0,
            patch: [
              {
                kind: 'add',
                category: 'decision',
                text: 'Room-only decision',
                source: { kind: 'message', messageId: origin.message.id }
              }
            ]
          }
        })
      )
      // The historical assembler copied the entire user-visible project version into the room snapshot.
      const legacy = await database.snapshot(destination)
      expect(legacy.input.messages[0]?.content).toContain('Room-only decision')
      await expect(save(legacy)).rejects.toMatchObject({ detail: { code: 'invalid-input' } })
      await database.pool.query(
        'INSERT INTO project_assistant.context_snapshots(id,project_id,subject,attempt_id,context_version,payload) VALUES($1,$2,$3,$4,$5,$6)',
        [
          legacy.id,
          legacy.projectId,
          legacy.subject,
          legacy.attemptId,
          legacy.context.version,
          JSON.stringify(legacy)
        ]
      )
      expect(
        await database.contextDomain.getSnapshot({ identity, input: { snapshotId: legacy.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('rejects forged context, user message and model input hashes', async () => {
      const fixture = await database.turn()
      const snapshot = await database.snapshot(fixture)
      await expect(
        save({ ...snapshot, context: { ...snapshot.context, actor: other.subject } })
      ).rejects.toMatchObject({ detail: { code: 'invalid-input' } })
      await expect(
        save({
          ...snapshot,
          currentMessage: { ...snapshot.currentMessage, text: 'Forged original' }
        })
      ).rejects.toMatchObject({ detail: { code: 'invalid-input' } })
      await expect(save({ ...snapshot, inputFingerprint: 'b'.repeat(64) })).rejects.toMatchObject({
        detail: { code: 'invalid-input' }
      })
    })

    it('rejects old memory records in new snapshots while preserving authorized historical reads', async () => {
      const fixture = await database.turn()
      const snapshot = SnapshotSchema.parse({
        ...(await database.snapshot(fixture)),
        memory: {
          kind: 'available',
          mode: 'semantic',
          records: [
            {
              recordId: 'historical-record',
              text: fixture.message.text,
              sources: [
                {
                  kind: 'discussion',
                  subject: identity.subject,
                  projectId: fixture.project.id,
                  contextVersion: 0,
                  conversationId: fixture.conversation.id,
                  turnId: fixture.turnId,
                  attemptId: fixture.attemptId,
                  messageId: fixture.message.id,
                  author: fixture.message.author,
                  start: 0,
                  end: fixture.message.text.length
                }
              ]
            }
          ]
        }
      })
      await expect(save(snapshot)).rejects.toMatchObject({ detail: { code: 'invalid-input' } })
      await database.pool.query(
        `INSERT INTO project_assistant.context_snapshots(id,project_id,subject,attempt_id,context_version,payload)
         VALUES($1,$2,$3,$4,$5,$6)`,
        [
          snapshot.id,
          snapshot.projectId,
          snapshot.subject,
          snapshot.attemptId,
          0,
          JSON.stringify(snapshot)
        ]
      )
      expect(
        ok(
          await database.contextDomain.getSnapshot({ identity, input: { snapshotId: snapshot.id } })
        )
      ).toEqual(snapshot)
      expect(
        await database.contextDomain.getSnapshot({
          identity: other,
          input: { snapshotId: snapshot.id }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await database.pool.query(
        'INSERT INTO project_assistant.withdrawn_messages(message_id) VALUES($1)',
        [fixture.message.id]
      )
      expect(
        await database.contextDomain.getSnapshot({ identity, input: { snapshotId: snapshot.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('rejects attempts and current messages belonging to another project', async () => {
      const first = await database.turn()
      const second = await database.turn()
      const snapshot = await database.snapshot(first)
      await expect(save({ ...snapshot, attemptId: second.attemptId })).rejects.toMatchObject({
        detail: { code: 'not-found' }
      })
      await expect(save({ ...snapshot, currentMessage: second.message })).rejects.toMatchObject({
        detail: { code: 'not-found' }
      })
    })

    it('does not publish a snapshot from a rolled back generation transaction', async () => {
      const fixture = await database.turn()
      const snapshot = await database.snapshot(fixture)
      await expect(
        domainTransaction(database.applicationPool, async (client) => {
          await persistContextSnapshot({ client, identity, snapshot })
          throw new Error('Injected generation commit failure')
        })
      ).rejects.toThrow('Injected generation commit failure')
      expect(
        await database.contextDomain.getSnapshot({ identity, input: { snapshotId: snapshot.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })

    it('denies other accounts and later revocation when reading historical snapshots', async () => {
      const fixture = await database.turn()
      const snapshot = await database.snapshot(fixture)
      await save(snapshot)
      expect(
        await database.contextDomain.getSnapshot({
          identity: other,
          input: { snapshotId: snapshot.id }
        })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
      await database.pool.query(
        "UPDATE project_assistant.project_members SET status='revoked' WHERE project_id=$1 AND subject=$2",
        [fixture.project.id, identity.subject]
      )
      expect(
        await database.contextDomain.getSnapshot({ identity, input: { snapshotId: snapshot.id } })
      ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    })
  }
)
