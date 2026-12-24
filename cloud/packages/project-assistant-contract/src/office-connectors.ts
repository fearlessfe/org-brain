import { z } from 'zod'
import { ConversationIdSchema } from './identity.js'
import { ConnectorResultsSchema } from './personal-connectors.js'

export const OfficeProviderSchema = z.enum(['dingtalk', 'wecom', 'feishu'])
const browserProvider = OfficeProviderSchema.exclude(['wecom'])
const identifier = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .regex(/^[a-zA-Z0-9_.-]+$/)
const secret = z
  .string()
  .trim()
  .min(1)
  .max(512)
  .regex(/^[^\s\0]+$/)
const target = { provider: OfficeProviderSchema, revision: z.string().uuid() }
const common = [
  z.object({ kind: z.literal('list') }).strict(),
  z.object({ kind: z.literal('disconnect'), ...target }).strict(),
  z
    .object({
      kind: z.literal('read'),
      ...target,
      filter: z.string().trim().max(160),
      question: z.string().trim().min(1).max(1000).optional()
    })
    .strict()
] as const

const context = { subject: z.string().uuid(), conversationId: ConversationIdSchema }
const personal = z
  .object({
    ...context,
    scope: z.literal('personal'),
    action: z.discriminatedUnion('kind', [
      ...common,
      z.object({ kind: z.literal('authorize'), provider: browserProvider }).strict(),
      z
        .object({
          kind: z.literal('confirm'),
          provider: browserProvider,
          pin: z.string().regex(/^\d{8}$/)
        })
        .strict(),
      z
        .object({
          kind: z.literal('connectBot'),
          provider: z.literal('wecom'),
          botId: identifier,
          secret
        })
        .strict()
    ])
  })
  .strict()
const workspace = z
  .object({
    ...context,
    scope: z.literal('workspace'),
    action: z.discriminatedUnion('kind', [
      ...common,
      z
        .object({
          kind: z.literal('connectDirectory'),
          provider: OfficeProviderSchema,
          appId: identifier,
          secret,
          department: identifier
        })
        .strict()
    ])
  })
  .strict()

export const OfficeConnectorOperation = {
  input: z.discriminatedUnion('scope', [personal, workspace]),
  output: z.discriminatedUnion('kind', [
    z
      .object({
        kind: z.literal('officeCatalog'),
        manage: z.boolean(),
        workspaceName: z.string(),
        available: z.array(OfficeProviderSchema).max(3),
        questions: z.boolean(),
        accounts: z.array(z.object({ ...target, label: z.string().max(200) }).strict()).max(3)
      })
      .strict(),
    z
      .object({
        kind: z.literal('officeAuthorize'),
        url: z
          .string()
          .url()
          .max(4096)
          .refine((value) => {
            const url = new URL(value)
            return (
              !url.username &&
              !url.password &&
              ((url.origin === 'https://login.dingtalk.com' && url.pathname === '/oauth2/auth') ||
                (url.origin === 'https://accounts.feishu.cn' &&
                  url.pathname === '/open-apis/authen/v1/authorize'))
            )
          })
      })
      .strict(),
    ConnectorResultsSchema
  ])
}

export type OfficeProvider = z.infer<typeof OfficeProviderSchema>
export type OfficeConnectorInput = z.infer<typeof OfficeConnectorOperation.input>
export type OfficeConnectorResult = z.infer<typeof OfficeConnectorOperation.output>
