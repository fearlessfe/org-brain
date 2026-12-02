import { z } from 'zod'
import { ProjectIdSchema, SequenceSchema, SubjectSchema } from './identity.js'
import { TurnEventSchema } from './generation.js'
import { WatchTurnSchema } from './operations.js'
import type { Operation, OperationInput, OperationOutput } from './operations.js'
import { CapabilitiesSchema, type Result } from './protocol.js'

export const SessionSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('signed-out') }).strict(),
  z
    .object({ kind: z.literal('signed-in'), subject: SubjectSchema, email: z.string().email() })
    .strict()
])
export const GetCapabilitiesSchema = { input: z.object({}).strict(), output: CapabilitiesSchema }
export const CredentialsSchema = z
  .object({ email: z.string().email().max(320), password: z.string().min(1).max(1024) })
  .strict()
export const AuthOperationSchemas = {
  getSession: { input: z.object({}).strict(), output: SessionSchema },
  signIn: { input: CredentialsSchema, output: SessionSchema },
  signUp: {
    input: CredentialsSchema,
    output: z.object({ kind: z.literal('confirmation-required') }).strict()
  },
  signOut: {
    input: z.object({}).strict(),
    output: z.object({ kind: z.literal('signed-out') }).strict()
  },
  requestPasswordReset: {
    input: z.object({ email: z.string().email().max(320) }).strict(),
    output: z.object({ kind: z.literal('requested') }).strict()
  },
  updatePassword: {
    input: z.object({ password: z.string().min(1).max(1024) }).strict(),
    output: z.object({ kind: z.literal('updated') }).strict()
  }
} as const
export const ProjectChangeSchema = z
  .object({
    projectId: ProjectIdSchema,
    sequence: SequenceSchema.min(1),
    kind: z.enum(['project', 'conversation', 'context', 'proposal', 'plan', 'turn'])
  })
  .strict()
export const ProjectChangePageSchema = z
  .object({ items: z.array(ProjectChangeSchema).max(100), hasMore: z.boolean() })
  .strict()
  .refine((page) => !page.hasMore || page.items.length > 0, 'Continuation requires progress')
export type ProjectChange = z.infer<typeof ProjectChangeSchema>
export type ProjectChangePage = z.infer<typeof ProjectChangePageSchema>

type AuthOperation = keyof typeof AuthOperationSchemas
export const WatchProjectSchema = z
  .object({ projectId: ProjectIdSchema, after: SequenceSchema })
  .strict()
type DomainMethods = {
  [K in Operation]: (input: OperationInput<K>) => Promise<Result<OperationOutput<K>>>
}
type AuthMethods = {
  [K in AuthOperation]: (
    input: z.input<(typeof AuthOperationSchemas)[K]['input']>
  ) => Promise<Result<z.infer<(typeof AuthOperationSchemas)[K]['output']>>>
}
export type ProjectAssistantBridge = DomainMethods &
  AuthMethods & {
    getCapabilities(
      input: z.input<typeof GetCapabilitiesSchema.input>
    ): Promise<Result<z.infer<typeof CapabilitiesSchema>>>
    watchTurn(
      input: z.input<typeof WatchTurnSchema>,
      listener: (event: Result<z.infer<typeof TurnEventSchema>>) => void
    ): Promise<Result<{ unsubscribe(): void }>>
    watchProject(
      input: z.input<typeof WatchProjectSchema>,
      listener: (event: Result<z.infer<typeof ProjectChangeSchema>>) => void
    ): Promise<Result<{ unsubscribe(): void }>>
    onSessionChanged(listener: (session: z.infer<typeof SessionSchema>) => void): () => void
  }
