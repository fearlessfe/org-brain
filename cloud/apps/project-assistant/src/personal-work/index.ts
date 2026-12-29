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
import { roomOfPlanVersion } from '../project-domain/plan-roles.js'

type Args<T extends 'listMyWork' | 'resolveWorkTarget'> = {
  identity: Identity
  input: OperationInput<T>
}

const cursorTimestamp = TimestampSchema.regex(/^[1-9]\d{3}-.+\.\d{6}Z$/)
const cursorSchema = z
  .object({
    scope: FingerprintSchema,
    queueFingerprint: FingerprintSchema,
    upper: cursorTimestamp,
    priority: z.number().int().min(0).max(1),
    enteredAt: cursorTimestamp,
    itemKey: FingerprintSchema
  })
  .strict()
  .refine((value) => value.enteredAt <= value.upper)

function fingerprint(parts: string[]) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex')
}

const timestamp = `'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'`

// Bind each key to the stage transition so later self-reviews preserve it.
const visibleWork = `
  WITH visible AS (
    SELECT p.id AS project_id, p.name, plan.id AS plan_id, plan.title, plan.current_version,
      w.version, w.submission, t.conversation_id, e.recorded_at,
      CASE w.stage WHEN 'submitted' THEN 0 ELSE 1 END AS priority,
      encode(sha256(convert_to(concat_ws(':', $2::text, plan.id, w.version, w.stage, e.revision,
        COALESCE(CASE w.stage WHEN 'submitted' THEN roles.reviewer_generation ELSE roles.executor_generation END, 0)
      ), 'UTF8')), 'hex') COLLATE "C" AS item_key
    FROM project_assistant.project_members pm
    JOIN project_assistant.projects p ON p.id=pm.project_id AND p.status='active'
    JOIN project_assistant.plans plan ON plan.project_id=p.id
    JOIN project_assistant.plan_work w ON w.plan_id=plan.id
    LEFT JOIN project_assistant.plan_roles roles ON roles.plan_id=plan.id
    JOIN project_assistant.plan_versions v ON v.plan_id=plan.id AND v.version=w.version
    ${roomOfPlanVersion}
    JOIN project_assistant.visible_room_members reader
      ON reader.conversation_id=t.conversation_id AND reader.project_id=p.id AND reader.subject=$1
    JOIN LATERAL (
      SELECT event.revision, event.recorded_at
      FROM project_assistant.plan_work_events event
      WHERE event.plan_id=w.plan_id AND event.version=w.version
        AND event.revision BETWEEN w.submission AND w.revision
        AND ((w.stage='submitted' AND event.revision=w.submission AND event.action->>'kind'='submit')
          OR (w.stage='rework' AND event.action->>'kind'='inspect'
            AND event.action->>'submission'=w.submission::text))
      ORDER BY event.revision DESC LIMIT 1
    ) e ON true
    WHERE pm.subject=$1 AND pm.status='active' AND w.stage IN ('submitted','rework')
      AND COALESCE(CASE w.stage WHEN 'submitted' THEN roles.reviewer ELSE roles.executor END, p.owner_subject)=$1
      AND (plan.current_version=w.version OR EXISTS (
        SELECT 1 FROM project_assistant.plan_versions v ${roomOfPlanVersion}
        JOIN project_assistant.visible_room_members current_reader
          ON current_reader.conversation_id=t.conversation_id AND current_reader.project_id=p.id
            AND current_reader.subject=$1
        WHERE v.plan_id=plan.id AND v.version=plan.current_version
      ))
  )`

const item = `jsonb_build_object(
  'itemKey', item_key, 'group', 'action', 'title', title,
  'kind', CASE priority WHEN 0 THEN 'inspect-submission' ELSE 'rework' END,
  'project', jsonb_build_object('id', project_id, 'name', name),
  'currentVersion', current_version,
  'target', jsonb_build_object('planId', plan_id, 'version', version, 'submission', submission,
    'conversationId', conversation_id),
  'enteredAt', to_char(recorded_at AT TIME ZONE 'UTC', ${timestamp})
)`

// Compare the full filtered queue at the first page’s cutoff, including rows before the cursor.
const listSql = `${visibleWork},
  queue AS (
    SELECT * FROM visible
    WHERE ($3::uuid IS NULL OR project_id=$3)
      AND recorded_at<=COALESCE($4::timestamptz, statement_timestamp())
  ),
  page AS (
    SELECT * FROM queue
    WHERE ($5::integer IS NULL OR (priority,recorded_at,item_key)>($5,$6::timestamptz,$7::text))
    ORDER BY priority, recorded_at, item_key LIMIT $8
  )
  SELECT to_char(statement_timestamp() AT TIME ZONE 'UTC', ${timestamp}) AS "serverTime",
    count(*)::integer AS "badgeCount",
    count(*) FILTER (WHERE $3::uuid IS NULL OR project_id=$3)::integer AS total,
    (SELECT encode(sha256(convert_to(COALESCE(string_agg(item_key, '' ORDER BY item_key), ''), 'UTF8')), 'hex')
      FROM queue WHERE $5 IS NOT NULL OR ($8>0 AND (SELECT count(*) FROM page)=$8)) AS "queueFingerprint",
    (SELECT COALESCE(jsonb_agg(${item} ORDER BY priority,recorded_at,item_key), '[]') FROM page) AS items
  FROM visible`

const resolveSql = `${visibleWork},
  target AS (SELECT ${item} AS item, project_id FROM visible WHERE item_key=$3)
  SELECT target.item, to_jsonb(project) - 'position' AS project
  FROM target JOIN LATERAL (
    SELECT ${projectColumns}, pm.role AS "memberRole",
      ARRAY(SELECT entry->>'repositoryUrl' FROM jsonb_array_elements(p.repository_items) entry) AS repositories,
      COALESCE((SELECT sequence FROM project_assistant.project_change_counters WHERE project_id=p.id),0) AS "changeSequence"
    FROM project_assistant.projects p
    JOIN project_assistant.project_members pm ON pm.project_id=p.id AND pm.subject=$1
    WHERE p.id=target.project_id
  ) project ON true`

export function createPersonalWork(pool: Pool) {
  const { listMyWork, resolveWorkTarget } = PersonalWorkOperations
  function principal(identity: Identity) {
    return [identity.subject, fingerprint(['work-v1', identity.issuer, identity.subject])]
  }
  return {
    listMyWork: ({ identity, input }: Args<'listMyWork'>) =>
      domainResult(async () => {
        const { projectId, limit = 30, countOnly, cursor } = parseCommand(listMyWork.input, input)
        const user = principal(identity)
        const scope = fingerprint([...user, projectId ?? 'all'])
        const after = readScopedCursor(cursor, scope, cursorSchema)
        const { rows } = await pool.query<{ items: unknown[]; queueFingerprint: string }>(listSql, [
          ...user,
          projectId ?? null,
          after?.upper ?? null,
          after?.priority ?? null,
          after?.enteredAt ?? null,
          after?.itemKey ?? null,
          countOnly ? 0 : limit + 1
        ])
        const row = rows[0]
        if (!row) fail('service-unavailable')
        const { queueFingerprint, items, ...counts } = row
        if (after && after.queueFingerprint !== queueFingerprint) fail('cursor-expired')
        const page = listMyWork.output.parse({
          ...counts,
          items: items.slice(0, limit),
          nextCursor: null
        })
        const last = page.items.at(-1)
        if (last && items.length > limit) {
          page.nextCursor = encodeScopedCursor({
            scope,
            queueFingerprint,
            upper: after?.upper ?? page.serverTime,
            priority: last.kind === 'inspect-submission' ? 0 : 1,
            enteredAt: last.enteredAt,
            itemKey: last.itemKey
          })
        }
        return page
      }),
    resolveWorkTarget: ({ identity, input }: Args<'resolveWorkTarget'>) =>
      domainResult(async () => {
        const { itemKey } = parseCommand(resolveWorkTarget.input, input)
        const { rows } = await pool.query<Record<string, unknown>>(resolveSql, [
          ...principal(identity),
          itemKey
        ])
        if (!rows.length) fail('not-found')
        return resolveWorkTarget.output.parse(rows[0])
      })
  }
}
