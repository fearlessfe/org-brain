import { z } from 'zod'
import { AttemptIdSchema, TimestampSchema, TurnIdSchema } from './identity.js'

export const CLOUD_SECRET_MAX_BYTES = 64 * 1024
export const CloudCredentialNameSchema = z
  .string()
  .min(1)
  .max(120)
  .regex(/^[a-z0-9][a-z0-9._-]*$/i)
  .refine(
    (name) => !name.endsWith('.') && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(name)
  )
const CommandText = z
  .string()
  .max(4096)
  .regex(/^[^\p{Cc}\p{Cf}\u2028\u2029]*$/u)
export const CloudCredentialIdentitySchema = z
  .object({
    service: CommandText.min(1).max(200),
    account: CommandText.min(1).max(180).optional(),
    kind: z.enum(['password', 'token', 'api-key', 'private-key', 'other'])
  })
  .strict()
export const CloudSecretRegistrationSchema = CloudCredentialIdentitySchema.extend({
  reason: z.string().trim().min(1).max(500)
}).strict()
export const CloudCredentialLookupSchema = CloudCredentialIdentitySchema.pick({
  service: true,
  account: true
}).strict()
export const CloudCredentialLookupResultSchema = z
  .object({
    credentials: z
      .array(CloudCredentialIdentitySchema.extend({ credentialName: CloudCredentialNameSchema }))
      .max(50),
    more: z.boolean()
  })
  .strict()
export const CloudSecretDeliverySchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('stdin') }).strict(),
  z.object({ kind: z.literal('env'), name: z.string().regex(/^[A-Z][A-Z0-9_]{0,79}$/) }).strict()
])
export const CloudSecretUploadDetailsSchema = z
  .object({
    credentialName: CloudCredentialNameSchema,
    reason: z.string().trim().min(1).max(500),
    identity: CloudCredentialIdentitySchema.optional()
  })
  .strict()
export const CloudSecretUseDetailsSchema = CloudSecretUploadDetailsSchema.extend({
  program: z
    .string()
    .min(1)
    .max(4096)
    .regex(/^\/[^\p{Cc}\p{Cf}\u2028\u2029]*$/u)
    .describe(
      'Absolute executable path in the cloud sandbox, such as /bin/sh. Bare names such as sh are invalid.'
    ),
  argv: z.array(CommandText).max(64),
  delivery: CloudSecretDeliverySchema
}).strict()
const AddressSchema = z
  .object({
    turnId: TurnIdSchema,
    expectedAttemptId: AttemptIdSchema
  })
  .strict()
const RequestAddressSchema = AddressSchema.extend({ id: z.string().uuid() }).strict()
const RequestFields = {
  id: z.string().uuid(),
  turnId: TurnIdSchema,
  attemptId: AttemptIdSchema,
  credentialName: CloudCredentialNameSchema,
  identity: CloudCredentialIdentitySchema.optional(),
  reason: z.string().min(1).max(500),
  expiresAt: TimestampSchema,
  serverName: z.string().min(1).max(200)
}
export const CloudSecretRequestSchema = z.discriminatedUnion('kind', [
  z.object({ ...RequestFields, kind: z.literal('upload') }).strict(),
  z
    .object({
      ...RequestFields,
      kind: z.literal('use'),
      command: CloudSecretUseDetailsSchema.pick({ program: true, argv: true, delivery: true })
        .extend({ cwd: CommandText.min(1) })
        .strict()
    })
    .strict()
])
export const CloudSecretReceiptSchema = z
  .object({
    credentialName: CloudCredentialNameSchema,
    status: z.enum([
      'submitted',
      'approved',
      'succeeded',
      'failed',
      'missing',
      'cancelled',
      'expired',
      'busy',
      'unavailable'
    ])
  })
  .strict()
export const GitLabProjectSearchSchema = z
  .object({
    credentialName: CloudCredentialNameSchema,
    search: CommandText.max(160).describe(
      'Project name or namespace, empty to list visible projects.'
    ),
    page: z.number().int().min(1).max(999999)
  })
  .strict()

export const GitLabProjectPageSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.literal('listed'),
      projects: z
        .array(
          z
            .object({
              name: CommandText.min(1).max(255),
              path: CommandText.min(1).max(512),
              url: z.string().url().max(550)
            })
            .strict()
            .refine((project) => project.url === 'https://git.cowithai.com/' + project.path)
        )
        .max(20),
      more: z.boolean()
    })
    .strict(),
  z
    .object({
      status: z.enum([
        'unauthorized',
        'forbidden',
        'rate_limited',
        'service_error',
        'connection_failed',
        'token_required'
      ])
    })
    .strict()
])
export const GitLabProjectSearchResultSchema = z.union([
  GitLabProjectPageSchema,
  CloudSecretReceiptSchema
])
export const CloudSecretToolResultSchema = z.union([
  CloudSecretReceiptSchema,
  CloudCredentialLookupResultSchema,
  GitLabProjectPageSchema
])
export const SecretOperationSchemas = {
  getSecretCapability: {
    input: z.object({}).strict(),
    output: z
      .object({
        protocol: z.literal('orca-cloud-secrets-v1'),
        input: z.boolean(),
        use: z.boolean(),
        serverName: z.string().min(1).max(200)
      })
      .strict()
  },
  getSecretRequest: {
    input: AddressSchema,
    output: z.object({ request: CloudSecretRequestSchema.nullable() }).strict()
  },
  submitSecret: {
    input: RequestAddressSchema.extend({
      value: z
        .string()
        .min(1)
        .max(CLOUD_SECRET_MAX_BYTES)
        .refine((value) => new TextEncoder().encode(value).byteLength <= CLOUD_SECRET_MAX_BYTES)
    }).strict(),
    output: CloudSecretReceiptSchema
  },
  resolveSecretRequest: {
    input: RequestAddressSchema.extend({ decision: z.enum(['approve', 'cancel']) }).strict(),
    output: CloudSecretReceiptSchema
  }
} as const
export type CloudSecretRequest = z.infer<typeof CloudSecretRequestSchema>
export type CloudSecretReceipt = z.infer<typeof CloudSecretReceiptSchema>
