import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import type { Pool } from 'pg'
import type { Snapshot } from '@orca-cloud/project-assistant-contract'
import type { GenerationClaim } from '../ports/generation.js'
import type { FinalRequestReceipt } from '../conversation-agent/final-request-gate.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { requireClaim, requireUnexpiredLease } from './generation-claims.js'
import { getContextSnapshot } from '../project-context/context-snapshot-store.js'
import { fail } from '../project-domain/domain-error.js'

export async function persistFinalRequest(options: {
  pool: Pool
  claim: GenerationClaim
  snapshot: Snapshot
  receipt: FinalRequestReceipt
}) {
  const { claim, snapshot, receipt } = options
  await domainTransaction(options.pool, async (client) => {
    const { record, project } = await requireClaim(client, claim)
    if (
      record.turn.attempt.state.kind !== 'streaming' ||
      record.turn.attempt.state.snapshotId !== snapshot.id ||
      project.contextVersion !== snapshot.context.version
    ) {
      fail('version-conflict')
    }
    const saved = await getContextSnapshot({
      client,
      identity: claim.identity,
      input: { snapshotId: snapshot.id }
    })
    if (!isDeepStrictEqual(saved, snapshot)) {
      fail('attempt-conflict')
    }
    if (snapshot.memory.records.length > 0) {
      fail('not-found')
    }
    await client.query(
      `INSERT INTO project_assistant.final_model_requests
       (id,attempt_id,snapshot_id,claim_generation,request_body,input_tokens,output_tokens)
       VALUES($1,$2,$3,$4,$5,$6,$7)`,
      [
        randomUUID(),
        claim.attemptId,
        snapshot.id,
        claim.generation,
        receipt.body,
        receipt.inputTokens,
        receipt.outputTokens
      ]
    )
    await requireUnexpiredLease(client, claim)
  })
}
