import { randomUUID } from 'node:crypto'
import type { MemoryBackend, MemoryWrite } from '../src/ports/memory.js'

export function createInProcessMemoryBackend() {
  const rows = new Map<string, { id: string; write: MemoryWrite }>()
  const key = (write: Pick<MemoryWrite, 'scope' | 'requestId' | 'generation'>) =>
    JSON.stringify([write.scope.subject, write.scope.projectId, write.requestId, write.generation])
  const inScope = (row: MemoryWrite, scope: MemoryWrite['scope']) =>
    row.scope.subject === scope.subject && row.scope.projectId === scope.projectId
  let loseNextResponse = false
  const backend: MemoryBackend = {
    capabilities: {
      memory: { kind: 'supported', revision: 'in-process-test' },
      semanticRecall: { kind: 'unsupported', reason: 'Keyword test backend' }
    },
    fitsWrite: ({ record }) => record.text.length <= 64,
    port: {
      async write({ signal, ...write }) {
        signal.throwIfAborted()
        if (
          !write.record.sources.every(
            (source) =>
              source.subject === write.scope.subject && source.projectId === write.scope.projectId
          )
        ) {
          return { kind: 'rejected', reason: 'invalid-source' }
        }
        if (!backend.fitsWrite(write)) {
          return { kind: 'unsupported', reason: 'Record exceeds test backend capacity' }
        }
        const existing = rows.get(key(write))
        if (existing && JSON.stringify(existing.write) !== JSON.stringify(write)) {
          return { kind: 'rejected', reason: 'invalid-source' }
        }
        const row = existing ?? { id: randomUUID(), write: structuredClone(write) }
        rows.set(key(write), row)
        if (loseNextResponse) {
          loseNextResponse = false
          return { kind: 'unverifiable', reason: 'unavailable' }
        }
        return { kind: 'applied', recordIds: [row.id] }
      },
      async read(input) {
        input.signal.throwIfAborted()
        if (input.kind === 'lookup') {
          const { kind: _kind, signal: _signal, ...write } = input
          const row = rows.get(key(write))
          if (!row) {
            return { kind: 'not-observed' }
          }
          return JSON.stringify(row.write) === JSON.stringify(write)
            ? { kind: 'applied', recordIds: [row.id] }
            : { kind: 'rejected', reason: 'invalid-source' }
        }
        return {
          kind: 'available',
          mode: 'keyword',
          records: [...rows.values()]
            .filter(
              (row) => inScope(row.write, input.scope) && row.write.record.text.includes(input.text)
            )
            .slice(0, input.limit)
            .map((row) => ({ ...structuredClone(row.write.record), recordId: row.id }))
        }
      },
      async delete(input) {
        input.signal.throwIfAborted()
        const targets = [...rows.entries()].filter(([, row]) => input.recordIds.includes(row.id))
        if (
          targets.length !== new Set(input.recordIds).size ||
          targets.some(
            ([, row]) =>
              !inScope(row.write, input.scope) ||
              row.write.generation > input.generation ||
              JSON.stringify(row.write.record.sources) !== JSON.stringify(input.sources)
          )
        ) {
          return { kind: 'rejected', reason: 'invalid-source' }
        }
        for (const [id] of targets) {
          rows.delete(id)
        }
        return { kind: 'applied', recordIds: input.recordIds }
      }
    }
  }
  return {
    backend,
    rows,
    loseNextWriteResponse() {
      loseNextResponse = true
    }
  }
}
