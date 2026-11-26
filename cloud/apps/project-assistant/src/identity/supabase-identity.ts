import {
  IdentitySchema,
  SubjectSchema,
  type Identity,
  type Result
} from '@orca-cloud/project-assistant-contract'
import { jwtVerify } from 'jose'
import { z } from 'zod'
import { AccountDirectoryConfigSchema, createAccountDirectory } from './account-directory.js'

const ConfigSchema = z
  .object({
    issuer: z.string().url(),
    audience: z.literal('authenticated'),
    jwtSecret: z.string().min(32),
    directory: AccountDirectoryConfigSchema.optional()
  })
  .strict()

const ClaimsSchema = z.object({
  sub: SubjectSchema,
  aud: z.literal('authenticated'),
  role: z.literal('authenticated'),
  session_id: z.string().uuid(),
  is_anonymous: z.literal(false),
  iat: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
  exp: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  purpose: z.never().optional()
})

export type IdentityConfig = z.infer<typeof ConfigSchema>
export interface IdentityVerifier {
  directory?: ReturnType<typeof createAccountDirectory>
  verifyAccessToken(token: string): Promise<Result<Identity>>
}

export function loadIdentityConfig(env: NodeJS.ProcessEnv): IdentityConfig {
  return parseConfig({
    issuer: env.PROJECT_ASSISTANT_AUTH_ISSUER,
    audience: env.PROJECT_ASSISTANT_AUTH_AUDIENCE,
    jwtSecret: env.PROJECT_ASSISTANT_AUTH_JWT_SECRET,
    directory:
      env.PROJECT_ASSISTANT_AUTH_DIRECTORY_URL || env.PROJECT_ASSISTANT_AUTH_DIRECTORY_API_KEY
        ? {
            url: env.PROJECT_ASSISTANT_AUTH_DIRECTORY_URL,
            apiKey: env.PROJECT_ASSISTANT_AUTH_DIRECTORY_API_KEY
          }
        : undefined
  })
}

function parseConfig(input: unknown): IdentityConfig {
  const parsed = ConfigSchema.safeParse(input)
  if (!parsed.success) throw new Error('Invalid project assistant identity configuration')
  return parsed.data
}

export function unauthenticated(): Result<never> {
  return {
    kind: 'error',
    error: { code: 'unauthenticated', message: 'Authentication required', retryable: false }
  }
}

export function createSupabaseIdentityVerifier(input: IdentityConfig): IdentityVerifier {
  const config = parseConfig(input)
  const key = new TextEncoder().encode(config.jwtSecret)
  const directory = config.directory ? createAccountDirectory(config.directory) : undefined
  const pending = new Map<string, Promise<boolean>>()
  async function accountIsActive(subject: string) {
    if (!directory) return true
    let lookup = pending.get(subject)
    if (!lookup) {
      lookup = directory
        .get(subject, new AbortController().signal)
        .then((account) => account.status === 'active')
        .finally(() => pending.delete(subject))
      pending.set(subject, lookup)
    }
    return lookup
  }
  return {
    directory,
    async verifyAccessToken(token) {
      if (token.length > 8192 || !token) return unauthenticated()
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['HS256'],
          issuer: config.issuer,
          audience: config.audience,
          typ: 'JWT',
          requiredClaims: ['iss', 'aud', 'sub', 'exp', 'iat'],
          clockTolerance: 0
        })
        const claims = ClaimsSchema.safeParse(payload)
        if (
          !claims.success ||
          claims.data.iat > Math.floor(Date.now() / 1000) ||
          claims.data.exp <= claims.data.iat
        )
          return unauthenticated()
        try {
          if (!(await accountIsActive(claims.data.sub))) return unauthenticated()
        } catch {
          return {
            kind: 'error',
            error: {
              code: 'service-unavailable',
              message: 'Account service unavailable',
              retryable: true
            }
          }
        }
        return {
          kind: 'ok',
          value: IdentitySchema.parse({
            kind: 'project-assistant-user',
            issuer: config.issuer,
            subject: claims.data.sub
          })
        }
      } catch {
        return unauthenticated()
      }
    }
  }
}
