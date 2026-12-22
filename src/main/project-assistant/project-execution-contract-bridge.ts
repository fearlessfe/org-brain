import { z } from 'zod'
import { AgentVerificationSchema } from '@orca-cloud/project-assistant-contract/execution'

export const optionalVerification = () =>
  z
    .custom<typeof AgentVerificationSchema._type>(
      (value) => AgentVerificationSchema.safeParse(value).success
    )
    .optional()

// Packaged CLI processes use this bundled subset of the service contract.
export {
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
