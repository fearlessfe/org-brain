import { createHash } from 'node:crypto'
import {
  EntryIdSchema,
  PageCursorSchema,
  ProjectIdSchema,
  TimestampSchema,
  VisibleMemoryOperations,
  type Identity,
  type VisibleMemoryInput,
  type VisibleMemoryItem
} from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { z } from 'zod'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { roomOfPlanVersion } from '../project-domain/plan-roles.js'

const cursorSchema = z
  .object({
    scope: z.string(),
    exact: z.boolean(),
    changed: TimestampSchema,
    projectId: ProjectIdSchema,
    entryId: EntryIdSchema
  })
  .strict()

function readCursor(encoded: string, scope: string) {
  try {
    const cursor = cursorSchema.parse(
      JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    )
    if (cursor.scope !== scope) return fail('invalid-input')
    return cursor
  } catch {
    return fail('invalid-input')
  }
}

// Match visibleContextSources for a personal reader, in the same snapshot as the page limit.
const searchSql = `
  WITH candidates AS (
    SELECT p.id AS "projectId", p.name AS "projectName", cv.version::float8 AS version,
      cv.payload->>'createdAt' AS changed, entry, entry->'source' AS source,
      lower(entry->>'text') = lower($2) AS exact
    FROM project_assistant.project_members pm
    JOIN project_assistant.projects p ON p.id = pm.project_id AND p.status = 'active'
    JOIN project_assistant.context_versions cv ON cv.project_id = p.id AND cv.version = p.context_version
    CROSS JOIN LATERAL jsonb_array_elements(cv.payload->'entries') entry
    WHERE pm.subject = $1 AND pm.status = 'active'
      AND ($3::uuid IS NULL OR p.id = $3)
      AND ($4::text IS NULL OR entry->>'category' = $4)
      AND strpos(lower(entry->>'text'),lower($2)) > 0
  )
  SELECT "projectId", "projectName", version, entry, exact, changed
  FROM candidates c
  WHERE CASE source->>'kind'
    WHEN 'manual' THEN true
    WHEN 'message' THEN EXISTS (
      SELECT 1 FROM project_assistant.messages m
      JOIN project_assistant.conversation_participants author ON author.id = m.participant_id
      JOIN project_assistant.visible_room_members reader ON reader.conversation_id = m.conversation_id
      WHERE m.id = (c.source->>'messageId')::uuid AND author.kind = 'user'
        AND reader.project_id = c."projectId" AND reader.subject = $1
        AND NOT EXISTS (SELECT 1 FROM project_assistant.withdrawn_messages w WHERE w.message_id = m.id)
    )
    WHEN 'plan' THEN EXISTS (
      SELECT 1 FROM project_assistant.plans p
      WHERE p.id = (c.source->>'planId')::uuid AND p.project_id = c."projectId"
        AND EXISTS (
          SELECT 1 FROM project_assistant.plan_versions v ${roomOfPlanVersion}
          JOIN project_assistant.visible_room_members reader ON reader.conversation_id = t.conversation_id
          WHERE v.plan_id = p.id AND v.version = p.current_version
            AND reader.project_id = p.project_id AND reader.subject = $1
        )
        AND EXISTS (
          SELECT 1 FROM project_assistant.plan_versions v ${roomOfPlanVersion}
          JOIN project_assistant.visible_room_members reader ON reader.conversation_id = t.conversation_id
          WHERE v.plan_id = p.id AND v.version = (c.source->>'version')::bigint
            AND reader.project_id = p.project_id AND reader.subject = $1
        )
    )
    ELSE false END
    AND ($5::boolean IS NULL OR (exact,changed::timestamptz,"projectId",(entry->>'id')::uuid)
       < ($5,$6::timestamptz,$7::uuid,$8::uuid))
  ORDER BY exact DESC, changed::timestamptz DESC, "projectId" DESC, (entry->>'id')::uuid DESC
  LIMIT $9`

export function createVisibleMemory(pool: Pool) {
  return {
    searchVisibleMemory: ({ identity, input }: { identity: Identity; input: VisibleMemoryInput }) =>
      domainResult(async () => {
        const { query, projectId, category, cursor, limit } = parseCommand(
          VisibleMemoryOperations.searchVisibleMemory.input,
          input
        )
        const scope = createHash('sha256')
          .update(JSON.stringify([identity.issuer, identity.subject, query, projectId, category]))
          .digest('hex')
        const after = cursor && readCursor(cursor, scope)
        const { rows } = await pool.query<VisibleMemoryItem & { exact: boolean; changed: string }>(
          searchSql,
          [
            identity.subject,
            query,
            projectId,
            category,
            after?.exact,
            after?.changed,
            after?.projectId,
            after?.entryId,
            limit + 1
          ]
        )
        const items = rows.slice(0, limit).map(({ exact: _, changed: _changed, ...item }) => item)
        const last = rows[limit - 1]
        const nextCursor =
          rows.length > limit && last
            ? PageCursorSchema.parse(
                Buffer.from(
                  JSON.stringify({
                    scope,
                    exact: last.exact,
                    changed: last.changed,
                    projectId: last.projectId,
                    entryId: last.entry.id
                  })
                ).toString('base64url')
              )
            : null
        return VisibleMemoryOperations.searchVisibleMemory.output.parse({ items, nextCursor })
      })
  }
}
