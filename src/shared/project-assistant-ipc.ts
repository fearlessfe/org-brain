import { z } from 'zod'

export const PROJECT_ASSISTANT_IPC = {
  invoke: 'project-assistant:invoke',
  watchTurn: 'project-assistant:watch-turn',
  unwatch: 'project-assistant:unwatch',
  subscribeSession: 'project-assistant:subscribe-session',
  event: 'project-assistant:event',
  session: 'project-assistant:session'
} as const
export const SubscriptionIdSchema = z.string().uuid()
export const TurnSubscriptionRequestSchema = z
  .object({
    subscriptionId: SubscriptionIdSchema,
    input: z.unknown()
  })
  .strict()
export const TurnSubscriptionEventSchema = z
  .object({
    subscriptionId: SubscriptionIdSchema,
    result: z.unknown()
  })
  .strict()
