import {
  GitDeliverySchema,
  type GitDelivery
} from '@orca-cloud/project-assistant-contract/plan-work'
import { z } from 'zod'
import {
  VerificationAgentSchema,
  ExecutionAgentSchema,
  ReworkStartSchema,
  type ReworkStart,
  ParallelJobSchema,
  ParallelProgressSchema,
  AgentVerificationSchema
} from '@orca-cloud/project-assistant-contract/execution'

const optionalVerification = () =>
  z
    .custom<typeof AgentVerificationSchema._type>(
      (value) => AgentVerificationSchema.safeParse(value).success
    )
    .optional()

const optionalParallelJob = () =>
  z
    .custom<typeof ParallelJobSchema._type>((value) => ParallelJobSchema.safeParse(value).success)
    .optional()
export const parallelProgress = () =>
  z.custom<typeof ParallelProgressSchema._type>(
    (value) => ParallelProgressSchema.safeParse(value).success
  )

// Packaged CLI processes use this bundled subset of the service contract.
export {
  type ParallelJob,
  parallelDocument,
  sectionLimit,
  VerificationAgentSchema,
  AgentVerificationSchema,
  canonicalCloneKey,
  ExecutionAgentSchema,
  RoomCliStagesSchema,
  ReworkStartSchema,
  type ExecutionCheckout,
  type ReworkStart
} from '@orca-cloud/project-assistant-contract/execution'
export {
  DeliveryReviewUrlSchema,
  GitDeliverySchema,
  type GitDelivery
} from '@orca-cloud/project-assistant-contract/plan-work'

export function executionWorkerSchemas() {
  const planJobSchema = z.object({
    runId: z.string().uuid(),
    agent: z.enum(ExecutionAgentSchema.options),
    verifier: z.enum(VerificationAgentSchema.options).optional(),
    parallel: optionalParallelJob(),
    start: z.custom<ReworkStart>((value) => ReworkStartSchema.safeParse(value).success).optional(),
    supportsGitDelivery: z.literal(true).optional(),
    supportsDeliverySnapshot: z.literal(true).optional(),
    contextToken: z.string().regex(/^[a-f0-9]{64}$/)
  })
  const jobSchema = z.union([
    planJobSchema.extend({ room: z.undefined().optional() }),
    planJobSchema
      .pick({ runId: true, contextToken: true })
      .extend({ room: z.literal(true), roomProtocol: z.literal(2) })
  ])
  const deliverableSchema = z
    .object({
      artifact: z.string().trim().min(1).max(4000),
      evidence: z.string().trim().min(1).max(4000)
    })
    .strict()
  const receiptSchema = z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('room-result'), answer: z.string().min(1).max(48000) }),
    deliverableSchema.extend({
      kind: z.literal('complete'),
      verification: optionalVerification(),
      progress: parallelProgress().optional(),
      gitDelivery: z
        .custom<GitDelivery>((value) => GitDeliverySchema.safeParse(value).success)
        .optional()
    }),
    z.object({
      kind: z.literal('fail'),
      progress: parallelProgress().optional(),
      evidence: z.string().min(1).max(4000)
    })
  ])
  return { planJobSchema, jobSchema, deliverableSchema, receiptSchema }
}
