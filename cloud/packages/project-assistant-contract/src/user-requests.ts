import { z } from 'zod'
import { AttemptIdSchema, TimestampSchema, TurnIdSchema } from './identity.js'
import { CloudSecretReceiptSchema, CloudSecretRequestSchema } from './cloud-secrets.js'

export const USER_REQUESTS_HEADER = 'X-Orca-User-Requests'

export const AskUserQuestionSchema = z
  .object({
    id: z
      .string()
      .min(1)
      .max(80)
      .refine((value) => value.trim().length > 0),
    prompt: z
      .string()
      .min(1)
      .max(2000)
      .refine((value) => value.trim().length > 0),
    options: z
      .array(
        z
          .object({
            label: z
              .string()
              .min(1)
              .max(200)
              .refine((value) => value.trim().length > 0),
            description: z.string().max(500).optional()
          })
          .strict()
      )
      .max(8),
    multiple: z.boolean()
  })
  .strict()
  .refine(
    (question) =>
      new Set(question.options.map((option) => option.label)).size === question.options.length,
    'Duplicate options'
  )
export const AskUserDetailsSchema = z
  .object({
    questions: z.array(AskUserQuestionSchema).min(1).max(3)
  })
  .strict()
  .refine(
    (input) =>
      new Set(input.questions.map((question) => question.id)).size === input.questions.length,
    'Duplicate questions'
  )
export const AskUserAnswerSchema = z
  .object({
    questionId: z.string().min(1).max(80),
    selectedOptions: z.array(z.string().min(1).max(200)).max(8),
    text: z.string().trim().max(8000)
  })
  .strict()
export const AskUserResultSchema = z.discriminatedUnion('status', [
  z
    .object({
      kind: z.literal('answer'),
      status: z.literal('answered'),
      answers: z.array(AskUserAnswerSchema).min(1).max(3)
    })
    .strict(),
  z
    .object({
      kind: z.literal('answer'),
      status: z.enum(['cancelled', 'expired', 'busy', 'unavailable'])
    })
    .strict()
])
export const UserRequestAddressSchema = z
  .object({ turnId: TurnIdSchema, expectedAttemptId: AttemptIdSchema })
  .strict()
export const QuestionRequestSchema = z
  .object({
    kind: z.literal('question'),
    id: z.string().uuid(),
    turnId: TurnIdSchema,
    attemptId: AttemptIdSchema,
    questions: AskUserDetailsSchema.innerType().shape.questions,
    expiresAt: TimestampSchema,
    serverName: z.string().min(1).max(200)
  })
  .strict()
export const UserRequestSchema = z.union([QuestionRequestSchema, CloudSecretRequestSchema])
export const UserRequestReceiptSchema = z.union([AskUserResultSchema, CloudSecretReceiptSchema])
export const UserRequestOperationSchemas = {
  getUserRequestCapability: {
    input: z.object({}).strict(),
    output: z
      .object({
        protocol: z.literal('orca-user-requests-v1'),
        questions: z.boolean(),
        credentials: z.boolean(),
        credentialUse: z.boolean(),
        serverName: z.string().min(1).max(200)
      })
      .strict()
  },
  getUserRequest: {
    input: UserRequestAddressSchema,
    output: z.object({ request: UserRequestSchema.nullable() }).strict()
  },
  answerUserRequest: {
    input: UserRequestAddressSchema.extend({
      id: z.string().uuid(),
      response: z.discriminatedUnion('kind', [
        z
          .object({
            kind: z.literal('answer'),
            answers: z.array(AskUserAnswerSchema).min(1).max(3)
          })
          .strict(),
        z.object({ kind: z.literal('cancel') }).strict()
      ])
    }).strict(),
    output: AskUserResultSchema
  }
} as const
export type UserRequest = z.infer<typeof UserRequestSchema>
export type UserRequestReceipt = z.infer<typeof UserRequestReceiptSchema>
export type QuestionRequest = z.infer<typeof QuestionRequestSchema>
export type AskUserDetails = z.infer<typeof AskUserDetailsSchema>
export type AskUserResult = z.infer<typeof AskUserResultSchema>
export type AskUserAnswer = z.infer<typeof AskUserAnswerSchema>
