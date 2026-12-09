import { z } from 'zod'

import {
  PlanIdSchema,
  ProjectIdSchema,
  RequestIdSchema,
  TimestampSchema,
  VersionSchema
} from './identity.js'

export function canonicalCloneKey(url: string) {
  const parsed = new URL(url.replace(/^git@([\w.-]+):(.+)$/, 'ssh://git@$1/$2'))
  const path = parsed.pathname.replace(/\/+$/, '').replace(/\.git$/, '')
  const port = parsed.protocol === 'ssh:' && parsed.port === '22' ? '' : parsed.port
  const host = parsed.hostname.toLowerCase()
  const pathname = host === 'github.com' || host === 'gitlab.com' ? path.toLowerCase() : path
  return port ? `${parsed.protocol}//${host}:${port}${pathname}` : `${host}${pathname}`
}

export const GitRepositorySchema = z
  .object({
    repositoryUrl: z
      .string()
      .max(2048)
      .url()
      .refine((value) => {
        if (!URL.canParse(value)) return false
        const url = new URL(value)
        return (
          ((url.protocol === 'https:' && !url.username) ||
            (url.protocol === 'ssh:' && url.username === 'git')) &&
          !url.password &&
          !url.search &&
          !url.hash &&
          !url.hostname.startsWith('-') &&
          url.pathname.length > 1 &&
          !/[\s\\\p{Cc}]/u.test(value)
        )
      }),
    branch: z
      .string()
      .min(1)
      .max(255)
      .refine(
        (value) =>
          !/^[.\/-]|[.\/]$|\.\.|\/\.|\/\/|@\{|[\s~^:?*\[\\\x00-\x1f\x7f]|\.lock(\/|$)/.test(
            value
          ) && value !== '@'
      )
  })
  .strict()
export const ExecutionCheckoutSchema = GitRepositorySchema.partial()
export type ExecutionCheckout = z.infer<typeof ExecutionCheckoutSchema>
export const ReworkStartSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('worktree'), runId: z.string().uuid() }).strict(),
  z
    .object({ kind: z.literal('commit'), sha: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/) })
    .strict()
])

export type ReworkStart = z.infer<typeof ReworkStartSchema>

const id = z.string().uuid()
export const LegacyExecutionAgents = ['codex', 'claude', 'kimi'] as const
export const ExecutionAgentSchema = z.enum([...LegacyExecutionAgents, 'pi'])
export const RoomCliAgentSchema = z.enum(['codex', 'kimi', 'agy'])
export const HostCapabilitiesSchema = z
  .object({
    rework: z.literal(true).optional(),
    agents: z.array(ExecutionAgentSchema).max(ExecutionAgentSchema.options.length),
    checkedAt: TimestampSchema,
    hostKind: z.enum(['desktop', 'cli']).optional(),
    dispatchProtocolV2: z.boolean().optional(),
    readyRepositoryIds: z.array(id).max(100).optional()
  })
  .strict()
const host = z
  .object({
    id,
    label: z.string(),
    lastSeen: TimestampSchema.nullable(),
    capabilities: HostCapabilitiesSchema.nullable().optional(),
    roomStageAgents: z
      .array(RoomCliAgentSchema)
      .max(RoomCliAgentSchema.options.length)
      .nullable()
      .optional()
  })
  .strict()
const run = z
  .object({
    runId: id,
    attempt: VersionSchema.min(1),
    hostId: id,
    agent: ExecutionAgentSchema,
    phase: z.enum(['queued', 'claimed', 'running', 'submitted', 'failed']),
    verdict: z.enum(['live', 'unverifiable', 'exited']),
    artifact: z.string().nullable(),
    evidence: z.string().nullable(),
    revocation: z
      .object({
        code: z.enum(['forbidden', 'host-revoked', 'room-access-revoked', 'project-archived', 'run-revoked']),
        stopConfirmed: z.boolean()
      })
      .strict()
      .optional()
  })
  .strict()
export const ProjectExecutionOperations = {
  pairExecutionHost: {
    input: z
      .object({ projectId: ProjectIdSchema, label: z.string().trim().min(1).max(128) })
      .strict(),
    output: z
      .object({ hostId: id, token: z.string().regex(/^[a-f0-9]{64}$/), endpoint: z.string() })
      .strict()
  },
  revokeExecutionHost: {
    input: z.object({ projectId: ProjectIdSchema, hostId: id }).strict(),
    output: z.object({ revoked: z.literal(true) }).strict()
  },
  listExecutionHosts: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        workerIds: z.array(id).max(1024).optional(),
        includeCapabilities: z.literal(true).optional(),
        includeRework: z.literal(true).optional(),
        includeProtocolCapabilities: z.literal(true).optional()
      })
      .strict(),
    output: z.object({ hosts: z.array(host), canReassign: z.literal(true).optional() }).strict()
  },
  dispatchPlanExecution: {
    input: z
      .object({
        planId: PlanIdSchema,
        expectedRevision: VersionSchema.min(1),
        checkout: ExecutionCheckoutSchema.optional(),
        start: z.enum(['fresh', 'worktree', 'commit']).optional(),
        previousRunId: id.optional(),
        replaceRunId: id.optional(),
        hostId: id,
        agent: ExecutionAgentSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z.object({ runId: id }).strict()
  },
  setPlanCheckout: {
    input: z
      .object({
        planId: PlanIdSchema,
        expected: ExecutionCheckoutSchema.nullable(),
        checkout: ExecutionCheckoutSchema.nullable(),
        requestId: RequestIdSchema
      })
      .strict(),
    output: z.object({ saved: z.literal(true) }).strict()
  },
  getPlanExecution: {
    input: z
      .object({
        planId: PlanIdSchema,
        includeCheckout: z.literal(true).optional(),
        includeRevocation: z.literal(true).optional()
      })
      .strict(),
    output: z
      .object({
        runs: z.array(run),
        configuration: z
          .object({
            revision: VersionSchema,
            plan: ExecutionCheckoutSchema.nullable(),
            effective: ExecutionCheckoutSchema,
            source: z.enum(['plan', 'workspace', 'conversation', 'host']),
            candidates: z.array(ExecutionCheckoutSchema),
            previous: z
              .object({
                runId: id,
                hostId: id,
                branch: z.string().nullable(),
                headSha: z.string().nullable(),
                checkout: ExecutionCheckoutSchema,
                canResume: z.boolean()
              })
              .nullable()
          })
          .optional()
      })
      .strict()
  }
} as const

export const RoomCliStagesSchema = z
  .array(
    z
      .object({
        agent: RoomCliAgentSchema,
        instruction: z.string().trim().min(1).max(12000)
      })
      .strict()
  )
  .min(1)
  .max(8)

export const RoomCliIntentSchema = z
  .object({
    version: z.literal(2),
    hostId: id.optional(),
    host: z.string().trim().min(1).max(160).optional(),
    stages: RoomCliStagesSchema
  })
  .strict()
export type RoomCliIntent = z.infer<typeof RoomCliIntentSchema>

// Only an explicit invocation in the current user's message starts a CLI.
export function parseRoomCliRequest(text: string) {
  const lines = text.trim().split(/\r?\n/)
  const host = /^@host\s+(.+)$/i.exec(lines[0] ?? '')
  if (host) lines.shift()
  if (!/^@(codex|kimi|agy)\b/i.test(lines[0] ?? '')) return null
  return parseStageLines(lines, host?.[1]?.trim())
}

export function suggestRoomCliRequest(text: string) {
  const lines = text.trim().split(/\r?\n/)
  const host = /^@host\s+(.+)$/i.exec(lines[0] ?? '')
  if (host) lines.shift()
  const message = lines.join('\n')
  const natural =
    /^(?:请(?:帮我)?|帮我|我想)?(?:调用|使用|用|让)\s*(?=(?:codex|kimi|agy)\b)|^(?:please\s+)?(?:use|run)\s+(?=(?:codex|kimi|agy)\b)/i
  if (!natural.test(message)) return null
  const directives = ('@' + message.replace(natural, ''))
    .replace(
      /[,，；;]\s*(?:(?:然后|再|最后|then)\s*)?(?:(?:调用|使用|用|让)\s*)?(?=(?:codex|kimi|agy)\b)/gi,
      '\n@'
    )
    .split('\n')
  return parseStageLines(directives, host?.[1]?.trim())
}

function parseStageLines(directives: string[], host?: string) {
  const stages: z.infer<typeof RoomCliStagesSchema> = []
  for (const line of directives) {
    const directive = /^@(codex|kimi|agy)\b\s*(.*)$/i.exec(line)
    if (directive) {
      stages.push({
        agent: RoomCliAgentSchema.parse(directive[1]?.toLowerCase()),
        instruction: directive[2] ?? ''
      })
    } else {
      const previous = stages.at(-1)
      if (!previous) return null
      previous.instruction += '\n' + line
    }
  }
  return { host, stages }
}
