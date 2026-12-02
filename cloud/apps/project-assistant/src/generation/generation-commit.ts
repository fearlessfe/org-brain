import { createHash } from 'node:crypto'
import {
  ApiErrorSchema,
  ResponsePartsSchema,
  ContextPatchSchema,
  SnapshotSchema,
  UsageSchema,
  VersionSchema,
  type ApiError
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { GenerationClaim, GenerationCommit } from '../ports/generation.js'
import { createContextProposal } from '../project-context/context-proposals.js'
import { fail } from '../project-domain/domain-error.js'
import { appendAssistantMessage } from '../project-domain/messages.js'
import { requireClaim, requireUnexpiredLease } from './generation-claims.js'
import { appendTurnEvent, setGenerationState } from './generation-records.js'
import type { GenerationHooks } from './generation-hooks.js'

export async function commitGeneration(input: {
  client: PoolClient
  claim: GenerationClaim
  change: GenerationCommit
  hooks: GenerationHooks
}) {
  const { client, claim, change, hooks } = input
  const { record, project } = await requireClaim(client, claim)
  if (record.turn.attempt.state.kind === 'streaming')
    await hooks.assertSnapshotSources?.({
      client,
      claim,
      snapshotId: record.turn.attempt.state.snapshotId
    })
  const contextVersion = project.contextVersion
  if (change.kind === 'complete' && change.plan !== null) fail('unsupported-capability')
  if (change.kind === 'extraction-complete') {
    if (record.turn.attempt.state.kind !== 'extracting') fail('attempt-conflict')
    const expectedVersion = VersionSchema.parse(change.expectedVersion)
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ expectedVersion, checkout: change.checkout }))
      .digest('hex')
    const previous = (
      await client.query<Record<string, unknown>>(
        "SELECT fingerprint,context_version,event_sequence FROM project_assistant.generation_effects WHERE turn_id=$1 AND kind='extraction'",
        [claim.turnId]
      )
    ).rows[0]
    if (previous) {
      const receipt = z
        .object({
          fingerprint: z.string(),
          context_version: z.coerce.number(),
          event_sequence: z.coerce.number()
        })
        .parse(previous)
      if (receipt.fingerprint !== fingerprint) fail('idempotency-conflict')
      return { sequence: receipt.event_sequence, contextVersion: receipt.context_version }
    }
    const event = await appendTurnEvent({
      client,
      record,
      event: { kind: 'state', state: record.turn.attempt.state }
    })
    await client.query(
      "INSERT INTO project_assistant.generation_effects(turn_id,kind,fingerprint,context_version,event_sequence,checkout) VALUES($1,'extraction',$2,$3,$4,$5)",
      [claim.turnId, fingerprint, contextVersion, event.sequence, change.checkout ?? null]
    )
    await hooks.recordChange?.({ client, projectId: claim.projectId, kind: 'turn' })
    await requireUnexpiredLease(client, claim)
    return { sequence: event.sequence, contextVersion }
  }
  if (change.kind === 'proposal') {
    if (record.turn.attempt.state.kind !== 'extracting') fail('attempt-conflict')
    if (change.messageId !== record.turn.messageId) fail('invalid-input')
    await createContextProposal({ client, claim, change })
    const previous = (
      await client.query<Record<string, unknown>>(
        "SELECT event_sequence FROM project_assistant.generation_effects WHERE turn_id=$1 AND kind='proposal'",
        [claim.turnId]
      )
    ).rows[0]
    if (previous)
      return {
        sequence: z.object({ event_sequence: z.coerce.number() }).parse(previous).event_sequence,
        contextVersion
      }
    const event = await appendTurnEvent({
      client,
      record,
      event: { kind: 'state', state: record.turn.attempt.state }
    })
    await client.query(
      "INSERT INTO project_assistant.generation_effects(turn_id,kind,fingerprint,context_version,event_sequence,checkout) VALUES($1,'proposal',$2,$3,$4,$5)",
      [
        claim.turnId,
        createHash('sha256').update(JSON.stringify(change)).digest('hex'),
        contextVersion,
        event.sequence,
        change.checkout ?? null
      ]
    )
    await hooks.recordChange?.({ client, projectId: claim.projectId, kind: 'proposal' })
    await requireUnexpiredLease(client, claim)
    return { sequence: event.sequence, contextVersion }
  }
  if (change.kind === 'context') {
    if (!hooks.patchContext) fail('unsupported-capability')
    const patch = ContextPatchSchema.parse(change.patch)
    const fingerprint = createHash('sha256')
      .update(
        JSON.stringify({
          expectedVersion: change.expectedVersion,
          patch,
          checkout: change.checkout
        })
      )
      .digest('hex')
    const previous = (
      await client.query<Record<string, unknown>>(
        "SELECT fingerprint,context_version,event_sequence FROM project_assistant.generation_effects WHERE turn_id=$1 AND kind='context'",
        [claim.turnId]
      )
    ).rows[0]
    if (previous) {
      const receipt = z
        .object({
          fingerprint: z.string(),
          context_version: z.coerce.number(),
          event_sequence: z.coerce.number()
        })
        .parse(previous)
      if (receipt.fingerprint !== fingerprint) fail('idempotency-conflict')
      return { sequence: receipt.event_sequence, contextVersion: receipt.context_version }
    }
    if (record.turn.attempt.state.kind !== 'extracting') fail('attempt-conflict')
    const context = await hooks.patchContext({
      client,
      claim,
      conversationId: record.turn.conversationId,
      ...change,
      patch
    })
    if (context.projectId !== claim.projectId || context.version !== change.expectedVersion + 1)
      fail('version-conflict')
    await requireClaim(client, claim)
    const event = await appendTurnEvent({
      client,
      record,
      event: { kind: 'context-saved', version: context.version }
    })
    await client.query(
      "INSERT INTO project_assistant.generation_effects(turn_id,kind,fingerprint,context_version,event_sequence,checkout) VALUES($1,'context',$2,$3,$4,$5)",
      [claim.turnId, fingerprint, context.version, event.sequence, change.checkout ?? null]
    )
    await hooks.recordChange?.({ client, projectId: claim.projectId, kind: 'turn' })
    await requireUnexpiredLease(client, claim)
    return { sequence: event.sequence, contextVersion: context.version }
  }
  if (change.kind === 'snapshot') {
    if (!hooks.persistSnapshot) fail('unsupported-capability')
    const snapshot = SnapshotSchema.parse(change.snapshot)
    if (
      snapshot.projectId !== claim.projectId ||
      snapshot.subject !== claim.identity.subject ||
      snapshot.attemptId !== claim.attemptId ||
      snapshot.currentMessage.id !== record.turn.messageId ||
      snapshot.currentMessage.turnId !== claim.turnId ||
      snapshot.currentMessage.conversationId !== record.turn.conversationId
    )
      fail('not-found')
    if (record.turn.attempt.state.kind !== 'extracting') fail('attempt-conflict')
    if (record.piChat && record.snapshotId && record.snapshotId !== snapshot.id)
      fail('attempt-conflict')
    if (snapshot.context.version !== project.contextVersion)
      fail('version-conflict', project.contextVersion)
    await hooks.persistSnapshot({ client, claim, snapshot })
    if (record.piChat && record.snapshotId === snapshot.id) {
      // A new execution lease republishes the complete Pi projection, starting at offset zero.
      await client.query(
        "UPDATE project_assistant.generation_attempts SET checkpoint_text='' WHERE id=$1",
        [claim.attemptId]
      )
    }
    await requireClaim(client, claim)
    await client.query(
      'UPDATE project_assistant.generation_attempts SET snapshot_id=$2,context_version=$3 WHERE id=$1',
      [claim.attemptId, snapshot.id, snapshot.context.version]
    )
    const event = await setGenerationState(client, record, {
      kind: 'streaming',
      snapshotId: snapshot.id,
      checkpoint: record.checkpoint
    })
    await hooks.recordChange?.({ client, projectId: claim.projectId, kind: 'turn' })
    await requireUnexpiredLease(client, claim)
    return { sequence: event.sequence, contextVersion }
  }
  if (change.kind === 'checkpoint') {
    if (
      change.event.kind !== 'checkpoint' ||
      change.event.state.kind !== 'streaming' ||
      record.turn.attempt.state.kind !== 'streaming'
    )
      fail('invalid-input')
    if (change.event.state.snapshotId !== record.turn.attempt.state.snapshotId) fail('not-found')
    const text = z.string().max(128_000).parse(change.event.text)
    if (!text.startsWith(record.text)) fail('invalid-input')
    const event = await appendTurnEvent({
      client,
      record,
      event: {
        kind: 'checkpoint',
        text,
        state: record.turn.attempt.state,
        ...(change.event.parts ? { parts: ResponsePartsSchema.parse(change.event.parts) } : {})
      }
    })
    const state = { ...record.turn.attempt.state, checkpoint: event.sequence }
    await client.query(
      'UPDATE project_assistant.generation_attempts SET checkpoint_text=$2,checkpoint_sequence=$3,state=$4 WHERE id=$1',
      [claim.attemptId, text, event.sequence, JSON.stringify(state)]
    )
    await hooks.recordChange?.({ client, projectId: claim.projectId, kind: 'turn' })
    await requireUnexpiredLease(client, claim)
    return { sequence: event.sequence, contextVersion }
  }
  if (change.kind === 'complete') {
    if (record.turn.attempt.state.kind !== 'streaming') fail('attempt-conflict')
    if (record.contextVersion !== project.contextVersion)
      fail('version-conflict', project.contextVersion)
    const text = z.string().min(1).max(128_000).parse(change.text)
    if (text !== record.text) fail('invalid-input')
    const usage = UsageSchema.parse(change.usage)
    if (record.turn.mode.kind !== 'chat') {
      if (!hooks.completePlan) fail('unsupported-capability')
      const plan = await hooks.completePlan({ client, claim, text, usage })
      if (
        !plan ||
        plan.markdown !== text ||
        plan.attemptId !== claim.attemptId ||
        plan.projectId !== claim.projectId
      )
        fail('invalid-input')
    }
    const message = await appendAssistantMessage({
      client,
      identity: claim.identity,
      conversationId: record.turn.conversationId,
      turnId: claim.turnId,
      text
    })
    await requireClaim(client, claim)
    await client.query('UPDATE project_assistant.generation_attempts SET usage=$2 WHERE id=$1', [
      claim.attemptId,
      JSON.stringify(usage)
    ])
    const event = await setGenerationState(client, record, {
      kind: 'completed',
      messageId: message.id
    })
    await hooks.recordChange?.({ client, projectId: claim.projectId, kind: 'turn' })
    await requireUnexpiredLease(client, claim)
    return { sequence: event.sequence, contextVersion }
  }
  const exhaustive: never = change
  return exhaustive
}
export async function failGeneration(input: {
  client: PoolClient
  claim: GenerationClaim
  error: ApiError
  hooks: GenerationHooks
}) {
  const { record } = await requireClaim(input.client, input.claim)
  const error = ApiErrorSchema.parse(input.error)
  const event = await setGenerationState(input.client, record, { kind: 'failed', error })
  await input.hooks.recordChange?.({
    client: input.client,
    projectId: record.projectId,
    kind: 'turn'
  })
  await requireUnexpiredLease(input.client, input.claim)
  return { sequence: event.sequence }
}
export async function interruptGeneration(input: {
  client: PoolClient
  claim: GenerationClaim
  hooks: GenerationHooks
}) {
  const { record } = await requireClaim(input.client, input.claim)
  const event = await setGenerationState(input.client, record, {
    kind: 'interrupted',
    checkpoint: record.checkpoint,
    reason: 'provider-disconnected'
  })
  await input.hooks.recordChange?.({
    client: input.client,
    projectId: record.projectId,
    kind: 'turn'
  })
  await requireUnexpiredLease(input.client, input.claim)
  return { sequence: event.sequence }
}
