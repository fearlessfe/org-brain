import type { TurnEvent } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'

export const PROJECT_ASSISTANT_IPC = {
  invoke: 'project-assistant:invoke',
  localSync: 'project-assistant:local-sync',
  watchTurn: 'project-assistant:watch-turn',
  watchProject: 'project-assistant:watch-project',
  unwatch: 'project-assistant:unwatch',
  subscribeSession: 'project-assistant:subscribe-session',
  event: 'project-assistant:event',
  session: 'project-assistant:session'
} as const
export const SubscriptionIdSchema = lazyZodSchema(() => z.string().uuid())
export const SubscriptionRequestSchema = lazyZodSchema(() =>
  z
    .object({
      subscriptionId: SubscriptionIdSchema,
      input: z.unknown()
    })
    .strict()
)
export const SubscriptionEventSchema = lazyZodSchema(() =>
  z
    .object({
      subscriptionId: SubscriptionIdSchema,
      result: z.unknown()
    })
    .strict()
)

export function isTerminalTurnEvent(value: TurnEvent): boolean {
  return (
    (value.event.kind === 'state' || value.event.kind === 'checkpoint') &&
    ['completed', 'cancelled', 'failed', 'interrupted'].includes(value.event.state.kind)
  )
}
