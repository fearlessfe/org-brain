import { randomUUID } from 'node:crypto'
import {
  DELIVERABLE_MEDIA_TYPE_BY_EXTENSION,
  DELIVERABLE_TEXT_PREVIEW_MAX_BYTES,
  DeliverableRevisionSchema,
  OperationSchemas,
  ProjectDeliverableSchema,
  type Identity,
  type OperationInput,
  type ProjectDeliverable
} from '@orca-cloud/project-assistant-contract'
import type { Pool, PoolClient } from 'pg'
import { z } from 'zod'
import { recordProjectChange } from '../project-notifications/project-changes.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { domainResult, fail, parseCommand } from '../project-domain/domain-error.js'
import { withOperationReceipt } from '../project-domain/operation-receipts.js'
import { requirePlanRoom } from '../project-domain/plan-roles.js'
import { requirePlan } from '../project-domain/plans.js'
import { requireProject } from '../project-domain/project-access.js'
import type { DeliverableObjectStorage } from './object-storage.js'

const supportedMediaTypes = new Set<string>(Object.values(DELIVERABLE_MEDIA_TYPE_BY_EXTENSION))
const textMediaTypes = new Set(['text/markdown', 'text/plain'])
const mediaPreviewTypes = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime'
])

type DeliverableOperation = keyof Pick<
  typeof OperationSchemas,
  | 'createProjectDeliverable'
  | 'createProjectDeliverableRevision'
  | 'completeProjectDeliverableUpload'
  | 'listProjectDeliverables'
  | 'getProjectDeliverablePreview'
>
type Args<N extends DeliverableOperation> = { identity: Identity; input: OperationInput<N> }

const revisionColumns = `r.id,r.deliverable_id AS "deliverableId",r.revision,r.status,r.object_key AS "objectKey",
  r.file_name AS "fileName",r.media_type AS "mediaType",r.byte_size::float8 AS "byteSize",r.sha256,
  r.text_content AS "textContent",r.created_by AS "createdBy",
  to_char(r.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
  to_char(r.completed_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "completedAt"`
const deliverableColumns = `d.id,d.project_id AS "projectId",d.plan_id AS "planId",d.title,d.created_by AS "createdBy",
  to_char(d.created_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "createdAt",
  d.current_revision_id AS "currentRevisionId"`

function assertFile(input: { fileName: string; mediaType: string }) {
  if (
    !supportedMediaTypes.has(input.mediaType) ||
    /[\u0000-\u001f\u007f/\\]/.test(input.fileName)
  ) {
    fail('invalid-input')
  }
}

async function requireDeliverableAccess(
  client: PoolClient,
  identity: Identity,
  selector: { deliverableId?: string; revisionId?: string },
  write = false
) {
  const condition = selector.revisionId ? 'r.id=$1' : 'd.id=$1'
  const id = selector.revisionId ?? selector.deliverableId
  const { rows } = await client.query(
    `SELECT ${deliverableColumns} FROM project_assistant.project_deliverables d
     LEFT JOIN project_assistant.project_deliverable_revisions r ON r.deliverable_id=d.id
     WHERE ${condition} LIMIT 1`,
    [id]
  )
  if (!rows[0]) fail('not-found')
  const row = rows[0]
  const project = await requireProject({
    client,
    identity,
    projectId: row.projectId,
    write,
    lock: write ? 'exclusive' : 'shared'
  })
  if (row.planId) {
    const plan = await requirePlan({ client, identity, planId: row.planId, lock: 'shared' })
    await requirePlanRoom(client, plan.id, plan.currentVersion, identity.subject)
  }
  return { project, row }
}

async function readDeliverable(
  client: PoolClient,
  deliverableId: string
): Promise<ProjectDeliverable> {
  const { rows } = await client.query(
    `SELECT ${deliverableColumns} FROM project_assistant.project_deliverables d WHERE d.id=$1`,
    [deliverableId]
  )
  if (!rows[0]) fail('not-found')
  const revisions = await client.query(
    `SELECT ${revisionColumns} FROM project_assistant.project_deliverable_revisions r
     WHERE r.deliverable_id=$1 ORDER BY r.revision DESC LIMIT 100`,
    [deliverableId]
  )
  return ProjectDeliverableSchema.parse({
    ...rows[0],
    revisions: revisions.rows.map((row) => {
      const { objectKey: _objectKey, textContent: _textContent, ...revision } = row
      return DeliverableRevisionSchema.parse(revision)
    })
  })
}

async function recordDeliverableChange(
  client: PoolClient,
  row: { projectId: Parameters<typeof recordProjectChange>[0]['projectId'] }
) {
  await recordProjectChange({ client, projectId: row.projectId, kind: 'plan' })
}

export function createProjectDeliverableDomain(
  pool: Pool,
  storage: DeliverableObjectStorage | undefined
) {
  function requireStorage(): DeliverableObjectStorage {
    if (!storage) fail('unsupported-capability')
    return storage
  }
  function upload(revision: z.infer<typeof DeliverableRevisionSchema>, projectId: string) {
    const objects = requireStorage()
    return {
      revision: DeliverableRevisionSchema.parse(revision),
      upload: objects.createUpload({
        objectKey: `projects/${projectId}/revisions/${revision.id}`,
        mediaType: revision.mediaType,
        byteSize: revision.byteSize,
        sha256: revision.sha256
      })
    }
  }
  return {
    createProjectDeliverable: ({ identity, input: raw }: Args<'createProjectDeliverable'>) =>
      domainResult(() =>
        domainTransaction(pool, async (client) => {
          const input = parseCommand(OperationSchemas.createProjectDeliverable.input, raw)
          assertFile(input)
          const project = await requireProject({
            client,
            identity,
            projectId: input.projectId,
            write: true
          })
          if (input.planId) {
            const plan = await requirePlan({
              client,
              identity,
              planId: input.planId,
              lock: 'shared'
            })
            if (plan.projectId !== project.id) fail('not-found')
            await requirePlanRoom(client, plan.id, plan.currentVersion, identity.subject)
          }
          const revision = await withOperationReceipt({
            client,
            subject: identity.subject,
            requestId: input.requestId,
            operation: 'createProjectDeliverable',
            payload: input,
            response: DeliverableRevisionSchema,
            authorizeReplay: async () => {},
            execute: async () => {
              const deliverableId = randomUUID()
              const revisionId = randomUUID()
              await client.query(
                `INSERT INTO project_assistant.project_deliverables(id,project_id,plan_id,title,created_by)
                 VALUES($1,$2,$3,$4,$5)`,
                [deliverableId, project.id, input.planId ?? null, input.title, identity.subject]
              )
              await client.query(
                `INSERT INTO project_assistant.project_deliverable_revisions(
                  id,deliverable_id,revision,status,object_key,file_name,media_type,byte_size,sha256,created_by)
                 VALUES($1,$2,1,'uploading',$3,$4,$5,$6,$7,$8)`,
                [
                  revisionId,
                  deliverableId,
                  `projects/${project.id}/revisions/${revisionId}`,
                  input.fileName,
                  input.mediaType,
                  input.byteSize,
                  input.sha256,
                  identity.subject
                ]
              )
              return readDeliverable(client, deliverableId).then((value) => value.revisions[0]!)
            }
          })
          return upload(revision, project.id)
        })
      ),
    createProjectDeliverableRevision: ({
      identity,
      input: raw
    }: Args<'createProjectDeliverableRevision'>) =>
      domainResult(() =>
        domainTransaction(pool, async (client) => {
          const input = parseCommand(OperationSchemas.createProjectDeliverableRevision.input, raw)
          assertFile(input)
          const { project, row } = await requireDeliverableAccess(
            client,
            identity,
            { deliverableId: input.deliverableId },
            true
          )
          const revision = await withOperationReceipt({
            client,
            subject: identity.subject,
            requestId: input.requestId,
            operation: 'createProjectDeliverableRevision',
            payload: input,
            response: DeliverableRevisionSchema,
            authorizeReplay: async () => {},
            execute: async () => {
              const current = await client.query(
                'SELECT coalesce(max(revision),0)::int AS revision FROM project_assistant.project_deliverable_revisions WHERE deliverable_id=$1',
                [input.deliverableId]
              )
              const number = Number(current.rows[0].revision) + 1
              if (number > 100) fail('invalid-input')
              const revisionId = randomUUID()
              await client.query(
                `INSERT INTO project_assistant.project_deliverable_revisions(
                  id,deliverable_id,revision,status,object_key,file_name,media_type,byte_size,sha256,created_by)
                 VALUES($1,$2,$3,'uploading',$4,$5,$6,$7,$8,$9)`,
                [
                  revisionId,
                  input.deliverableId,
                  number,
                  `projects/${project.id}/revisions/${revisionId}`,
                  input.fileName,
                  input.mediaType,
                  input.byteSize,
                  input.sha256,
                  identity.subject
                ]
              )
              const value = await readDeliverable(client, input.deliverableId)
              return value.revisions.find((item) => item.id === revisionId)!
            }
          })
          if (revision.deliverableId !== row.id) fail('not-found')
          return upload(revision, project.id)
        })
      ),
    completeProjectDeliverableUpload: ({
      identity,
      input: raw
    }: Args<'completeProjectDeliverableUpload'>) =>
      domainResult(() =>
        domainTransaction(pool, async (client) => {
          const input = parseCommand(OperationSchemas.completeProjectDeliverableUpload.input, raw)
          const { row } = await requireDeliverableAccess(
            client,
            identity,
            { revisionId: input.revisionId },
            true
          )
          return await withOperationReceipt({
            client,
            subject: identity.subject,
            requestId: input.requestId,
            operation: 'completeProjectDeliverableUpload',
            payload: input,
            response: OperationSchemas.completeProjectDeliverableUpload.output,
            authorizeReplay: async () => {},
            execute: async () => {
              const objects = requireStorage()
              const result = await client.query(
                `SELECT ${revisionColumns} FROM project_assistant.project_deliverable_revisions r WHERE r.id=$1 FOR UPDATE OF r`,
                [input.revisionId]
              )
              const revision = result.rows[0]
              if (!revision || revision.deliverableId !== row.id) fail('not-found')
              if (revision.status !== 'ready') {
                if (revision.status !== 'uploading') fail('invalid-input')
                const object = await objects
                  .inspect({ objectKey: revision.objectKey })
                  .catch(() => fail('invalid-input'))
                if (object.byteSize !== Number(revision.byteSize)) fail('invalid-input')
                const textContent =
                  textMediaTypes.has(revision.mediaType) &&
                  Number(revision.byteSize) <= DELIVERABLE_TEXT_PREVIEW_MAX_BYTES
                    ? await objects
                        .readText({ objectKey: revision.objectKey, maxBytes: DELIVERABLE_TEXT_PREVIEW_MAX_BYTES })
                        .catch(() => fail('invalid-input'))
                    : null
                await client.query(
                  `UPDATE project_assistant.project_deliverable_revisions
                   SET status='ready',text_content=$2,completed_at=clock_timestamp() WHERE id=$1`,
                  [input.revisionId, textContent]
                )
                await client.query(
                  'UPDATE project_assistant.project_deliverables SET current_revision_id=$2 WHERE id=$1',
                  [row.id, input.revisionId]
                )
                await recordDeliverableChange(client, row)
              }
              return { deliverable: await readDeliverable(client, row.id) }
            }
          })
        })
      ),
    listProjectDeliverables: ({ identity, input: raw }: Args<'listProjectDeliverables'>) =>
      domainResult(() =>
        domainTransaction(pool, async (client) => {
          const input = parseCommand(OperationSchemas.listProjectDeliverables.input, raw)
          await requireProject({ client, identity, projectId: input.projectId, lock: 'shared' })
          if (input.planId) {
            const plan = await requirePlan({
              client,
              identity,
              planId: input.planId,
              lock: 'shared'
            })
            if (plan.projectId !== input.projectId) fail('not-found')
            await requirePlanRoom(client, plan.id, plan.currentVersion, identity.subject)
          }
          const { rows } = await client.query(
            `SELECT ${deliverableColumns} FROM project_assistant.project_deliverables d
             WHERE d.project_id=$1 AND ($2::uuid IS NULL OR d.plan_id=$2)
             AND (d.plan_id IS NULL OR EXISTS (
               SELECT 1 FROM project_assistant.plans p
               JOIN project_assistant.plan_versions v ON v.plan_id=p.id AND v.version=p.current_version
               JOIN project_assistant.generation_attempts ga ON ga.id=v.attempt_id
               JOIN project_assistant.turns t ON t.id=ga.turn_id
               JOIN project_assistant.visible_room_members cp ON cp.conversation_id=t.conversation_id
               WHERE p.id=d.plan_id AND cp.subject=$3))
             ORDER BY d.created_at DESC LIMIT 200`,
            [input.projectId, input.planId ?? null, identity.subject]
          )
          const items = []
          for (const row of rows) items.push(await readDeliverable(client, row.id))
          return { items }
        })
      ),
    getProjectDeliverablePreview: ({
      identity,
      input: raw
    }: Args<'getProjectDeliverablePreview'>) =>
      domainResult(() =>
        domainTransaction(pool, async (client) => {
          const input = parseCommand(OperationSchemas.getProjectDeliverablePreview.input, raw)
          await requireDeliverableAccess(client, identity, { revisionId: input.revisionId })
          const { rows } = await client.query(
            `SELECT ${revisionColumns} FROM project_assistant.project_deliverable_revisions r WHERE r.id=$1`,
            [input.revisionId]
          )
          const revision = rows[0]
          if (!revision || revision.status !== 'ready') fail('not-found')
          const base = {
            revisionId: revision.id,
            fileName: revision.fileName,
            mediaType: revision.mediaType
          }
          if (textMediaTypes.has(revision.mediaType) && revision.textContent !== null) {
            return { ...base, preview: { kind: 'text', text: revision.textContent } }
          }
          const objects = requireStorage()
          const target = objects.createDownload({
            objectKey: revision.objectKey,
            mediaType: revision.mediaType,
            byteSize: Number(revision.byteSize),
            sha256: revision.sha256
          })
          return {
            ...base,
            preview: {
              kind: mediaPreviewTypes.has(revision.mediaType) ? 'media' : 'download',
              ...target
            }
          }
        })
      )
  }
}
