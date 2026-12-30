import { createHash } from 'node:crypto'
import {
  FingerprintSchema,
  PersonalWorkOperations,
  TimestampSchema,
  type Identity,
  type OperationInput
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { projectColumns } from '../project-domain/domain-rows.js'
import { encodeScopedCursor, readScopedCursor } from '../project-domain/scoped-cursor.js'
import { item, listSql, visibleWork } from './queue.js'
import { reviewRequests } from './review.js'

type Args<T extends keyof typeof PersonalWorkOperations> = {
  identity: Identity
  input: OperationInput<T>
  activity?: boolean
}

const cursorSchema = z
  .object({
    scope: FingerprintSchema,
    queueFingerprint: FingerprintSchema,
    upper: TimestampSchema.regex(/^[1-9]\d{3}-.+\.\d{6}Z$/),
    itemKey: FingerprintSchema
  })
  .strict()

function fingerprint(parts: (string | null)[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

const resolveSql = `${visibleWork},
  target AS (SELECT ${item} AS item, project_id FROM visible WHERE item_key=$5)
  SELECT target.item, to_jsonb(project) - 'position' AS project
  FROM target JOIN LATERAL (
    SELECT ${projectColumns}, pm.role AS "memberRole",
      ARRAY(SELECT entry->>'repositoryUrl' FROM jsonb_array_elements(p.repository_items) entry) AS repositories,
      COALESCE((SELECT sequence FROM project_assistant.project_change_counters WHERE project_id=p.id),0) AS "changeSequence"
    FROM project_assistant.projects p
    JOIN project_assistant.project_members pm ON pm.project_id=p.id AND pm.subject=$1
    WHERE p.id=target.project_id
  ) project ON true`

const saveSql = `${visibleWork},
  target AS (SELECT * FROM visible WHERE item_key=$5),
  saved AS (
    INSERT INTO project_assistant.personal_work_state AS old
      (issuer,subject,item_key,seen_at,snoozed_until,revision)
    SELECT $3,$1,item_key,
      CASE WHEN $6='seen' THEN COALESCE(seen_at,statement_timestamp()) ELSE seen_at END,
      CASE WHEN $6='seen' THEN snoozed_until WHEN $6='snooze' THEN $7::timestamptz END,
      state_revision+1
    FROM target WHERE state_revision=$8
      AND ($6<>'snooze' OR (expires_at IS NULL AND $7>statement_timestamp()))
    ON CONFLICT (issuer,subject,item_key) DO UPDATE SET
      seen_at=EXCLUDED.seen_at, snoozed_until=EXCLUDED.snoozed_until,
      revision=EXCLUDED.revision,updated_at=statement_timestamp()
    WHERE old.revision=$8
    RETURNING revision
  )
  SELECT state_revision,expires_at IS NULL AND $7>statement_timestamp() AS snoozable,
    (SELECT revision FROM saved) AS revision FROM target`

export function createPersonalWork(pool: Pool, audience: 'all' | ReadonlySet<string> = 'all') {
  const { listMyWork, resolveWorkTarget, updateMyWork } = PersonalWorkOperations
  const supportsActivity = (subject: string) => audience === 'all' || audience.has(subject)
  function principal(identity: Identity) {
    return [
      identity.subject,
      fingerprint(['work-v1', identity.issuer, identity.subject]),
      // A disabled account must still see its A1 tasks even if it snoozed them during the pilot.
      supportsActivity(identity.subject) ? identity.issuer : null
    ]
  }
  return {
    supportsActivity,
    planReviewRequest: reviewRequests(pool, supportsActivity),
    updateMyWork: ({ identity, input }: Args<'updateMyWork'>) =>
      domainResult(async () => {
        if (!supportsActivity(identity.subject)) fail('unsupported-capability')
        const { itemKey, expectedRevision, action } = parseCommand(updateMyWork.input, input)
        const { rows } = await pool.query<{
          state_revision: number
          snoozable: boolean | null
          revision: number | null
        }>(saveSql, [
          ...principal(identity),
          true,
          itemKey,
          action.kind,
          action.kind === 'snooze' ? action.until : null,
          expectedRevision
        ])
        const current = rows[0]
        if (!current) fail('not-found')
        if (current.revision === null) {
          if (
            action.kind === 'snooze' &&
            current.state_revision === expectedRevision &&
            !current.snoozable
          )
            fail('invalid-input')
          fail('version-conflict')
        }
        return { revision: current.revision }
      }),
    listMyWork: ({ identity, input, activity: requested = true }: Args<'listMyWork'>) =>
      domainResult(async () => {
        const activity = requested && supportsActivity(identity.subject)
        const {
          projectId,
          group: requestedGroup,
          limit = 30,
          countOnly,
          cursor
        } = parseCommand(listMyWork.input, input)
        const group = activity ? requestedGroup : undefined
        const user = principal(identity)
        const scope = fingerprint([
          ...user,
          'sort-v2',
          String(activity),
          projectId ?? 'all',
          group ?? 'all'
        ])
        const after = readScopedCursor(cursor, scope, cursorSchema)
        const { rows } = await pool.query<{
          items: unknown[]
          queueFingerprint: string
          valid: boolean
          hasRisk: boolean
          counts: unknown
        }>(listSql, [
          ...user,
          activity,
          projectId ?? null,
          group ?? null,
          after?.upper ?? null,
          after?.itemKey ?? null,
          countOnly ? 0 : limit + 1
        ])
        const row = rows[0]
        if (!row) fail('service-unavailable')
        const { queueFingerprint, items, valid, counts, hasRisk, ...summary } = row
        if (after && (!valid || after.queueFingerprint !== queueFingerprint)) fail('cursor-expired')
        const page = listMyWork.output.parse({
          ...summary,
          ...(activity && { counts, hasRisk }),
          items: items.slice(0, limit),
          nextCursor: null
        })
        const last = page.items.at(-1)
        if (last && items.length > limit) {
          page.nextCursor = encodeScopedCursor({
            scope,
            queueFingerprint,
            upper: after?.upper ?? page.serverTime,
            itemKey: last.itemKey
          })
        }
        return page
      }),
    resolveWorkTarget: ({
      identity,
      input,
      activity: requested = true
    }: Args<'resolveWorkTarget'>) =>
      domainResult(async () => {
        const activity = requested && supportsActivity(identity.subject)
        const { itemKey } = parseCommand(resolveWorkTarget.input, input)
        const { rows } = await pool.query<Record<string, unknown>>(resolveSql, [
          ...principal(identity),
          activity,
          itemKey
        ])
        if (!rows.length) fail('not-found')
        return resolveWorkTarget.output.parse(rows[0])
      })
  }
}
