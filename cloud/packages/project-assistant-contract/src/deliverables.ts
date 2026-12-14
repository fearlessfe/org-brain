import { z } from 'zod'
import {
  PlanIdSchema,
  ProjectIdSchema,
  RequestIdSchema,
  SubjectSchema,
  TimestampSchema
} from './identity.js'

export const DELIVERABLE_MAX_FILE_BYTES = 5_000_000_000
export const DELIVERABLE_TEXT_PREVIEW_MAX_BYTES = 2 * 1024 * 1024
export const DELIVERABLE_MEDIA_TYPE_BY_EXTENSION = {
  md: 'text/markdown',
  markdown: 'text/markdown',
  txt: 'text/plain',
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime'
} as const

const id = z.string().uuid()
const fileName = z.string().trim().min(1).max(255)
const mediaType = z
  .string()
  .trim()
  .min(3)
  .max(255)
  .regex(/^[\w!#$&^_.+-]+\/[\w!#$&^_.+-]+$/)
const sha256 = z.string().regex(/^[a-f0-9]{64}$/)
const file = z
  .object({
    fileName,
    mediaType,
    byteSize: z.number().int().positive().max(DELIVERABLE_MAX_FILE_BYTES),
    sha256
  })
  .strict()

export const DeliverableRevisionSchema = z
  .object({
    id,
    deliverableId: id,
    revision: z.number().int().positive(),
    status: z.enum(['uploading', 'ready', 'failed']),
    fileName,
    mediaType,
    byteSize: z.number().int().positive().max(DELIVERABLE_MAX_FILE_BYTES),
    sha256,
    createdBy: SubjectSchema,
    createdAt: TimestampSchema,
    completedAt: TimestampSchema.nullable()
  })
  .strict()
export type DeliverableRevision = z.infer<typeof DeliverableRevisionSchema>

export const ProjectDeliverableSchema = z
  .object({
    id,
    projectId: ProjectIdSchema,
    planId: PlanIdSchema.nullable(),
    title: z.string().trim().min(1).max(200),
    createdBy: SubjectSchema,
    createdAt: TimestampSchema,
    currentRevisionId: id.nullable(),
    revisions: z.array(DeliverableRevisionSchema).max(100)
  })
  .strict()
export type ProjectDeliverable = z.infer<typeof ProjectDeliverableSchema>

export const DeliverableUploadSchema = z
  .object({
    revision: DeliverableRevisionSchema,
    upload: z
      .object({
        method: z.literal('PUT'),
        url: z.string().url(),
        headers: z.record(z.string()),
        expiresAt: TimestampSchema
      })
      .strict()
  })
  .strict()

export const DeliverableSubmissionSchema = z
  .object({
    deliverableId: id,
    revisionId: id,
    role: z.enum(['primary', 'supporting']).default('primary')
  })
  .strict()
export type DeliverableSubmission = z.infer<typeof DeliverableSubmissionSchema>

const projectRequest = z.object({ projectId: ProjectIdSchema }).strict()
const fileCommand = file.extend({ requestId: RequestIdSchema }).strict()

export const ProjectDeliverableOperations = {
  createProjectDeliverable: {
    input: projectRequest
      .extend({ planId: PlanIdSchema.optional(), title: z.string().trim().min(1).max(200) })
      .merge(fileCommand)
      .strict(),
    output: DeliverableUploadSchema
  },
  createProjectDeliverableRevision: {
    input: z.object({ deliverableId: id }).merge(fileCommand).strict(),
    output: DeliverableUploadSchema
  },
  completeProjectDeliverableUpload: {
    input: z.object({ revisionId: id, requestId: RequestIdSchema }).strict(),
    output: z.object({ deliverable: ProjectDeliverableSchema }).strict()
  },
  listProjectDeliverables: {
    input: projectRequest.extend({ planId: PlanIdSchema.optional() }).strict(),
    output: z.object({ items: z.array(ProjectDeliverableSchema).max(200) }).strict()
  },
  getProjectDeliverablePreview: {
    input: z.object({ revisionId: id }).strict(),
    output: z
      .object({
        revisionId: id,
        fileName,
        mediaType,
        preview: z.discriminatedUnion('kind', [
          z
            .object({
              kind: z.literal('text'),
              text: z.string().max(DELIVERABLE_TEXT_PREVIEW_MAX_BYTES)
            })
            .strict(),
          z
            .object({ kind: z.literal('media'), url: z.string().url(), expiresAt: TimestampSchema })
            .strict(),
          z
            .object({
              kind: z.literal('download'),
              url: z.string().url(),
              expiresAt: TimestampSchema
            })
            .strict()
        ])
      })
      .strict()
  }
} as const
