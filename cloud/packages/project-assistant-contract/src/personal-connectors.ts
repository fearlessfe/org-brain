import { z } from 'zod'
import { ConversationIdSchema } from './identity.js'

export const PersonalMailboxSchema = z.enum(['qq', '163', '126'])
export const PersonalProviderSchema = z.enum([...PersonalMailboxSchema.options, 'google'])
export const GoogleSourceSchema = z.enum(['gmail', 'calendar', 'drive'])
export type PersonalProvider = z.infer<typeof PersonalProviderSchema>
export type GoogleSource = z.infer<typeof GoogleSourceSchema>

const action = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('list') }).strict(),
  z
    .object({
      kind: z.literal('connectMail'),
      provider: PersonalMailboxSchema,
      email: z.string().trim().email().max(254),
      code: z
        .string()
        .trim()
        .min(1)
        .max(256)
        .regex(/^[^\r\n\0]+$/)
    })
    .strict(),
  z.object({ kind: z.literal('startGoogle') }).strict(),
  z.object({ kind: z.literal('finishGoogle'), code: z.string().regex(/^\d{8}$/) }).strict(),
  z
    .object({
      kind: z.literal('disconnect'),
      provider: PersonalProviderSchema,
      revision: z.string().uuid()
    })
    .strict(),
  z
    .object({
      kind: z.literal('read'),
      source: z.enum([...PersonalMailboxSchema.options, ...GoogleSourceSchema.options]),
      revision: z.string().uuid(),
      filter: z.string().trim().max(160),
      question: z.string().trim().min(1).max(1000).optional()
    })
    .strict()
])

const account = z
  .object({
    provider: PersonalProviderSchema,
    email: z.string().email().max(254),
    revision: z.string().uuid(),
    sources: z.array(GoogleSourceSchema).max(3)
  })
  .strict()

const item = z
  .object({
    title: z.string().max(320),
    detail: z.string().max(400),
    excerpt: z.string().max(800)
  })
  .strict()

export const ConnectorResultsSchema = z
  .object({
    kind: z.literal('results'),
    items: z.array(item).max(10),
    answer: z.string().max(8000).optional(),
    answerFailed: z.boolean()
  })
  .strict()

export const PersonalConnectorOperation = {
  input: z
    .object({
      subject: z.string().uuid(),
      conversationId: ConversationIdSchema,
      action
    })
    .strict(),
  output: z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('catalog'),
        accounts: z.array(account).max(4),
        google: z.boolean(),
        questions: z.boolean()
      })
      .strict(),
    z
      .object({
        kind: z.literal('authorize'),
        url: z
          .string()
          .url()
          .max(4096)
          .refine((url) => {
            const parsed = new URL(url)
            return (
              parsed.origin === 'https://accounts.google.com' &&
              !parsed.username &&
              !parsed.password &&
              parsed.pathname === '/o/oauth2/v2/auth'
            )
          })
      })
      .strict(),
    ConnectorResultsSchema
  ])
}
export type PersonalConnectorAction = z.infer<typeof action>
export type PersonalConnectorAccount = z.infer<typeof account>
export type PersonalConnectorItem = z.infer<typeof item>
export type PersonalConnectorResult = z.infer<typeof PersonalConnectorOperation.output>
