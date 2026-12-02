import { fork, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { API_PREFIX, OperationSchemas } from '@orca-cloud/project-assistant-contract'
import { expect, it } from 'vitest'
import { createBackendHttpFixture, fixtureToken } from '../../test-support/backend-http-fixture.js'

it.skipIf(!process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL)(
  'recovers the same Pi submission after process death and then answers the next room member',
  async () => {
    const fixture = await createBackendHttpFixture()
    const directory = await mkdtemp(join(tmpdir(), 'orca-room-chat-'))
    const gate = await fixture.database.pool.connect()
    let worker: ChildProcess | undefined
    let base = ''
    const holdExtraction = Promise.withResolvers<void>()
    const extractionStarted = Promise.withResolvers<void>()
    async function start() {
      worker = fork(new URL('../../test-support/room-chat-server.ts', import.meta.url), [], {
        execArgv: ['--import', 'tsx'],
        env: {
          ...process.env,
          ...fixture.environment,
          PROJECT_ASSISTANT_PI_CHAT_DIRECTORY: directory,
          PROJECT_ASSISTANT_GENERATION_LEASE_MS: '1000'
        },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc']
      })
      const [port] = await Promise.race([
        once(worker, 'message'),
        once(worker, 'exit').then(([code]) => {
          throw new Error('Fixture worker exited: ' + code)
        })
      ])
      if (typeof port !== 'number') throw new Error('Missing worker port')
      base = 'http://127.0.0.1:' + port
    }
    async function crash() {
      if (!worker || worker.exitCode !== null || worker.signalCode !== null) return
      const exited = once(worker, 'exit')
      worker.kill('SIGKILL')
      await exited
    }
    async function call(name: string, input: unknown, token = fixture.token): Promise<unknown> {
      const response = await fetch(base + API_PREFIX + '/operations/' + name, {
        method: 'POST',
        headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify(input)
      })
      const body: unknown = await response.json()
      expect(response.status, JSON.stringify(body)).toBe(200)
      return body
    }
    try {
      const project = OperationSchemas.createProject.output.parse(
        (
          await fixture.call('createProject', {
            name: 'Crash recovery',
            requestId: randomUUID()
          })
        ).body
      )
      const room = OperationSchemas.createConversation.output.parse(
        (
          await fixture.call('createConversation', {
            projectId: project.id,
            title: 'Shared room',
            requestId: randomUUID()
          })
        ).body
      )
      const secondSubject = randomUUID()
      expect(
        await fixture.call('shareProjectRoom', {
          projectId: project.id,
          conversationId: room.id,
          subject: secondSubject,
          requestId: randomUUID()
        })
      ).toEqual({ status: 200, body: { ok: true } })
      const secondToken = await fixtureToken(fixture.secret, secondSubject)
      await fixture.service.stop()
      await gate.query('SELECT pg_advisory_lock(99031)')
      await gate.query(`
        CREATE FUNCTION project_assistant.block_reply() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
          IF EXISTS (SELECT 1 FROM project_assistant.conversation_participants
            WHERE id=NEW.participant_id AND kind='assistant') THEN
            PERFORM pg_advisory_xact_lock(99031);
            RAISE EXCEPTION 'Interrupted before assistant message commit';
          END IF;
          RETURN NEW;
        END; $$;
        CREATE TRIGGER block_reply BEFORE INSERT ON project_assistant.messages
          FOR EACH ROW EXECUTE FUNCTION project_assistant.block_reply();`)
      fixture.setExtraction(async () => {
        extractionStarted.resolve()
        await holdExtraction.promise
        return { kind: 'none', mode: { kind: 'chat' } }
      })
      await start()
      const chat = { conversationId: room.id, mode: { kind: 'chat' } }
      const first = OperationSchemas.submitTurn.output.parse(
        await call('submitTurn', {
          ...chat,
          text: 'First member asks for a prototype.',
          requestId: randomUUID()
        })
      )
      await extractionStarted.promise
      const second = OperationSchemas.submitTurn.output.parse(
        await call(
          'submitTurn',
          {
            ...chat,
            text: 'Second member asks for the next step.',
            requestId: randomUUID()
          },
          secondToken
        )
      )
      const list = async (token: string) =>
        OperationSchemas.listMessages.output.parse(
          await call('listMessages', { conversationId: room.id }, token)
        ).items
      expect((await list(secondToken)).map((m) => m.author)).toEqual([
        { kind: 'user', subject: fixture.subject },
        { kind: 'user', subject: secondSubject }
      ])
      const latestPage = { conversationId: room.id, direction: 'latest', limit: 1 }
      const legacyPage = await call('listMessages', latestPage, secondToken)
      expect(legacyPage).not.toHaveProperty('activeTurnId')
      const currentPage = OperationSchemas.listMessages.output.parse(
        await call('listMessages', { ...latestPage, includeActiveTurn: true }, secondToken)
      )
      expect(currentPage.items.map((m) => m.turnId)).toEqual([second.id])
      expect(currentPage.activeTurnId).toBe(first.id)
      holdExtraction.resolve()
      await expect
        .poll(
          async () =>
            (
              await gate.query(
                "SELECT 1 FROM pg_locks WHERE database=(SELECT oid FROM pg_database WHERE datname=current_database()) AND locktype='advisory' AND objid=99031 AND NOT granted"
              )
            ).rowCount,
          { timeout: 10_000 }
        )
        .toBe(1)
      await crash()
      await gate.query('SELECT pg_advisory_unlock(99031)')
      await gate.query('DROP TRIGGER block_reply ON project_assistant.messages')
      await start()
      await expect
        .poll(
          async () =>
            OperationSchemas.getTurn.output.parse(
              await call('getTurn', { turnId: second.id }, secondToken)
            ).attempt.state.kind,
          { timeout: 15_000 }
        )
        .toBe('completed')
      const recovered = OperationSchemas.getTurn.output.parse(
        await call('getTurn', { turnId: first.id })
      )
      expect(recovered.attempt).toMatchObject({
        id: first.attempt.id,
        number: 1,
        state: { kind: 'completed' }
      })
      const messages = await list(fixture.token)
      expect(messages.map((m) => [m.author.kind, m.turnId])).toEqual([
        ['user', first.id],
        ['user', second.id],
        ['assistant', first.id],
        ['assistant', second.id]
      ])
      expect(await list(secondToken)).toEqual(messages)
      expect(
        await call('listMessages', { ...latestPage, includeActiveTurn: true }, secondToken)
      ).toMatchObject({ activeTurnId: null })
      const replies = fixture.requests.filter(
        (entry) => entry.path === '/v1/messages' && entry.raw.includes('"stream":true')
      )
      expect(replies).toHaveLength(2)
      expect(replies[1]?.raw).toContain(fixture.subject)
      expect(replies[1]?.raw).toContain(secondSubject)
      expect(replies[1]?.raw).toContain('Use the confirmed web scope.')
    } finally {
      holdExtraction.resolve()
      await crash()
      await gate.query('SELECT pg_advisory_unlock_all()')
      gate.release()
      await fixture.close()
      await rm(directory, { recursive: true, force: true })
    }
  },
  40_000
)
