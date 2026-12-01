import { randomUUID } from 'node:crypto'
import {
  ContextProposalSchema,
  OperationSchemas,
  type Identity,
  type OperationInput,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import type { PoolClient } from 'pg'
import { z } from 'zod'
import type { GenerationClaim, GenerationCommit } from '../ports/generation.js'
import { fail, parseCommand } from '../project-domain/domain-error.js'
import { MaximumPositionSchema } from '../project-domain/domain-rows.js'
import { withOperationReceipt } from '../project-domain/operation-receipts.js'
import { readPageCursor, nextPageCursor } from '../project-domain/page-cursor.js'
import { requireProject } from '../project-domain/project-access.js'
import { assertContextSources } from './context-patch.js'
import { applyContextPatch } from './context-versions.js'

export type ProposalChangeRecorder = (input: {
  client: PoolClient
  projectId: ProjectId
  kind: 'context' | 'proposal'
}) => Promise<void>
const columns = `id, project_id AS "projectId", turn_id AS "turnId", message_id AS "messageId",
  base_version::float8 AS "baseVersion", patch, status`
const visibleProposal = `EXISTS (SELECT 1 FROM project_assistant.messages m
  JOIN project_assistant.visible_room_members reader ON reader.conversation_id=m.conversation_id
  WHERE m.id=context_proposals.message_id AND reader.subject=$2
  AND NOT EXISTS (SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id=m.id))`
const PositionedProposalSchema = ContextProposalSchema.extend({
  position: MaximumPositionSchema.shape.maximum
})

// The generation commit transaction owns claim validation and the project lock.
export async function createContextProposal(input: {
  client: PoolClient
  claim: GenerationClaim
  change: Extract<GenerationCommit, { kind: 'proposal' }>
}) {
  const proposal = ContextProposalSchema.parse({
    id: randomUUID(),
    projectId: input.claim.projectId,
    turnId: input.claim.turnId,
    messageId: input.change.messageId,
    baseVersion: input.change.expectedVersion,
    patch: input.change.patch,
    status: 'pending'
  })
  if (
    proposal.patch.some(
      (change) => change.source.kind !== 'message' || change.source.messageId !== proposal.messageId
    )
  )
    fail('invalid-input')
  await assertContextSources({
    client: input.client,
    identity: input.claim.identity,
    projectId: proposal.projectId,
    sources: proposal.patch.map((change) => change.source)
  })
  const previous = (
    await input.client.query<Record<string, unknown>>(
      `SELECT ${columns} FROM project_assistant.context_proposals WHERE turn_id=$1`,
      [proposal.turnId]
    )
  ).rows[0]
  if (previous) {
    const saved = ContextProposalSchema.parse(previous)
    if (
      JSON.stringify(saved.patch) !== JSON.stringify(proposal.patch) ||
      saved.baseVersion !== proposal.baseVersion
    )
      fail('idempotency-conflict')
    return saved
  }
  await input.client.query(
    `INSERT INTO project_assistant.context_proposals(id,project_id,turn_id,message_id,base_version,patch,status)
     VALUES($1,$2,$3,$4,$5,$6,'pending')`,
    [
      proposal.id,
      proposal.projectId,
      proposal.turnId,
      proposal.messageId,
      proposal.baseVersion,
      JSON.stringify(proposal.patch)
    ]
  )
  return proposal
}

export async function listContextProposals(input: {
  client: PoolClient
  identity: Identity
  input: OperationInput<'listProposals'>
}) {
  const page = parseCommand(OperationSchemas.listProposals.input, input.input)
  await requireProject({ ...input, projectId: page.projectId })
  const scope = {
    kind: 'proposals',
    subject: input.identity.subject,
    scope: page.projectId
  } as const
  const cursor = readPageCursor({ ...scope, cursor: page.cursor })
  const upper =
    cursor?.upper ??
    MaximumPositionSchema.parse(
      (
        await input.client.query<Record<string, unknown>>(
          'SELECT COALESCE(MAX(position),0) AS maximum FROM project_assistant.context_proposals WHERE project_id=$1',
          [page.projectId]
        )
      ).rows[0]
    ).maximum
  const rows = z.array(PositionedProposalSchema).parse(
    (
      await input.client.query<Record<string, unknown>>(
        `SELECT ${columns},position FROM project_assistant.context_proposals
     WHERE project_id=$1 AND ${visibleProposal} AND position>$3 AND position<=$4 ORDER BY position LIMIT $5`,
        [page.projectId, input.identity.subject, cursor?.after ?? 0, upper, page.limit + 1]
      )
    ).rows
  )
  const items = rows.slice(0, page.limit),
    last = items.at(-1)
  return {
    items: items.map(({ position: _, ...proposal }) => proposal),
    nextCursor:
      rows.length > page.limit && last
        ? nextPageCursor({ ...scope, after: last.position, upper })
        : null
  }
}

export async function resolveContextProposal(input: {
  client: PoolClient
  identity: Identity
  input: OperationInput<'resolveProposal'>
  recordChange?: ProposalChangeRecorder
}) {
  const command = parseCommand(OperationSchemas.resolveProposal.input, input.input)
  const read = async () => {
    const row = (
      await input.client.query<Record<string, unknown>>(
        `SELECT ${columns} FROM project_assistant.context_proposals WHERE id=$1 AND ${visibleProposal}`,
        [command.proposalId, input.identity.subject]
      )
    ).rows[0]
    if (!row) fail('not-found')
    return ContextProposalSchema.parse(row)
  }
  const initial = await read()
  await requireProject({ ...input, projectId: initial.projectId, write: true })
  return withOperationReceipt({
    client: input.client,
    subject: input.identity.subject,
    requestId: command.requestId,
    operation: 'resolveProposal',
    payload: command,
    response: ContextProposalSchema,
    authorizeReplay: async () => {
      await read()
    },
    execute: async () => {
      const proposal = await read()
      if (proposal.status !== 'pending') {
        if (
          (command.decision === 'accept' && proposal.status === 'accepted') ||
          (command.decision === 'reject' && proposal.status === 'rejected') ||
          proposal.status === 'conflicted'
        )
          return proposal
        fail('version-conflict')
      }
      const project = await requireProject({ ...input, projectId: proposal.projectId, write: true })
      await assertContextSources({
        ...input,
        projectId: proposal.projectId,
        sources: proposal.patch.map((change) => change.source)
      })
      let status: 'accepted' | 'rejected' | 'conflicted' = 'rejected'
      if (command.decision === 'accept') {
        status =
          command.expectedVersion === project.contextVersion &&
          proposal.baseVersion === project.contextVersion
            ? 'accepted'
            : 'conflicted'
        if (status === 'accepted')
          await applyContextPatch({
            ...input,
            projectId: proposal.projectId,
            expectedVersion: proposal.baseVersion,
            patch: proposal.patch
          })
      }
      await input.client.query(
        'UPDATE project_assistant.context_proposals SET status=$2 WHERE id=$1',
        [proposal.id, status]
      )
      if (status === 'accepted')
        await input.recordChange?.({
          client: input.client,
          projectId: proposal.projectId,
          kind: 'context'
        })
      await input.recordChange?.({
        client: input.client,
        projectId: proposal.projectId,
        kind: 'proposal'
      })
      return { ...proposal, status }
    }
  })
}
