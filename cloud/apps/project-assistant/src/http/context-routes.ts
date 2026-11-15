import {
  API_PREFIX,
  ERROR_HTTP_STATUS,
  OperationSchemas,
  DISCUSSION_MEMORY_CAPABILITY,
  MEMORY_SOURCES_HEADER,
  type Identity,
  type Result,
  type Snapshot
} from '@orca-cloud/project-assistant-contract'
import { Hono, type MiddlewareHandler } from 'hono'
import type { ZodType } from 'zod'
import type { ContextDomain } from '../project-context/context-domain.js'

type ContextEnvironment = { Variables: { identity: Identity } }

export function createContextRoutes(options: {
  domain: ContextDomain
  authBoundary: MiddlewareHandler<ContextEnvironment>
}) {
  const app = new Hono<ContextEnvironment>()
  function route<Input, Output>(
    operation: string,
    schema: ZodType<Input>,
    run: (args: { identity: Identity; input: Input }) => Promise<Result<Output>>,
    present: (value: Output, supportsDiscussion: boolean) => Output = (value) => value
  ) {
    app.post(`${API_PREFIX}/operations/${operation}`, options.authBoundary, async (c) => {
      const body: unknown = await c.req.json().catch(() => undefined)
      const parsed = schema.safeParse(body)
      if (!parsed.success)
        return c.json(
          { error: { code: 'invalid-input', message: 'Invalid request', retryable: false } },
          400
        )
      const result = await run({ identity: c.get('identity'), input: parsed.data })
      return result.kind === 'ok'
        ? c.json(
            present(
              result.value,
              c.req.header(MEMORY_SOURCES_HEADER) === DISCUSSION_MEMORY_CAPABILITY
            )
          )
        : c.json({ error: result.error }, ERROR_HTTP_STATUS[result.error.code])
    })
  }
  route('listProposals', OperationSchemas.listProposals.input, options.domain.listProposals)
  route('resolveProposal', OperationSchemas.resolveProposal.input, options.domain.resolveProposal)
  route('getContext', OperationSchemas.getContext.input, options.domain.getContext)
  route('getMemoryStatus', OperationSchemas.getMemoryStatus.input, options.domain.getMemoryStatus)
  route(
    'getTurnSnapshot',
    OperationSchemas.getTurnSnapshot.input,
    options.domain.getTurnSnapshot,
    snapshotForClient
  )
  route('patchContext', OperationSchemas.patchContext.input, options.domain.patchContext)
  route('restoreContext', OperationSchemas.restoreContext.input, options.domain.restoreContext)
  route(
    'getSnapshot',
    OperationSchemas.getSnapshot.input,
    options.domain.getSnapshot,
    snapshotForClient
  )
  return app
}

function snapshotForClient(snapshot: Snapshot, supported: boolean): Snapshot {
  if (
    supported ||
    snapshot.memory.kind === 'degraded' ||
    !snapshot.memory.records.some((record) => record.sources.some((source) => 'kind' in source))
  )
    return snapshot
  return { ...snapshot, memory: { kind: 'degraded', reason: 'unsupported', records: [] } }
}
