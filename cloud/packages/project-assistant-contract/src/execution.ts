import {
  ParallelJobSchema,
  ParallelPlanSchema,
  VerificationAgentSchema
} from './parallel-delivery.js'
export * from './parallel-delivery.js'
import { z } from 'zod'

import {
  ConversationIdSchema,
  PlanIdSchema,
  ProjectIdSchema,
  RequestIdSchema,
  SubjectSchema,
  TimestampSchema,
  TurnIdSchema,
  VersionSchema
} from './identity.js'

export function canonicalCloneKey(url: string) {
  if (url.startsWith('local-git://')) return url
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
export const AgentVerificationSchema = z
  .object({
    agent: VerificationAgentSchema,
    findings: z.string().trim().min(1).max(1800)
  })
  .strict()
export const LegacyExecutionAgents = ['codex', 'claude', 'kimi'] as const
export const ExecutionAgentSchema = z.enum([...LegacyExecutionAgents, 'pi'])
// `agy` is the retired room-stage name; the rest are agents a local dispatch can run.
export const RoomCliAgents = ['codex', 'kimi', 'claude', 'pi', 'agy'] as const
export const RoomCliAgentSchema = z.enum(RoomCliAgents)
export const HostCapabilitiesSchema = z
  .object({
    rework: z.literal(true).optional(),
    agents: z.array(ExecutionAgentSchema).max(ExecutionAgentSchema.options.length),
    checkedAt: TimestampSchema,
    hostKind: z.enum(['desktop', 'cli']).optional(),
    dispatchProtocolV2: z.boolean().optional(),
    readyRepositoryIds: z.array(id).max(100).optional(),
    projectWorkspace: z.literal(true).optional(),
    temporaryWorkspaceAgents: z
      .array(z.enum(LegacyExecutionAgents))
      .max(LegacyExecutionAgents.length)
      .optional()
  })
  .strict()
const host = z
  .object({
    id,
    label: z.string(),
    supportsVerification: z.boolean().optional(),
    supportsParallel: z.boolean().optional(),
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
    verifier: VerificationAgentSchema.optional(),
    parallel: ParallelJobSchema.optional(),
    phase: z.enum(['queued', 'claimed', 'running', 'submitted', 'failed']),
    verdict: z.enum(['live', 'unverifiable', 'exited']),
    artifact: z.string().nullable(),
    evidence: z.string().nullable(),
    revocation: z
      .object({
        code: z.enum([
          'forbidden',
          'host-revoked',
          'room-access-revoked',
          'project-archived',
          'run-revoked'
        ]),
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
      .object({
        hostId: id,
        projectId: ProjectIdSchema.optional(),
        token: z.string().regex(/^[a-f0-9]{64}$/),
        endpoint: z.string()
      })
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
        includeVerification: z.literal(true).optional(),
        includeParallel: z.literal(true).optional(),
        includeProtocolCapabilities: z.literal(true).optional(),
        includeProjectWorkspace: z.literal(true).optional(),
        includeTemporaryWorkspaceAgents: z.literal(true).optional()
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
        verifier: VerificationAgentSchema.optional(),
        parallel: ParallelPlanSchema.optional(),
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
        includeVerification: z.literal(true).optional(),
        includeParallel: z.literal(true).optional(),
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
    repositoryId: id.optional(),
    projectWorkspace: z.literal(true).optional(),
    temporaryWorkspace: z.literal(true).optional(),
    stages: RoomCliStagesSchema
  })
  .strict()
export type RoomCliIntent = z.infer<typeof RoomCliIntentSchema>

const ROOM_CLI_AGENT_PATTERN = RoomCliAgents.join('|')
const ROOM_CLI_DIRECTIVE = new RegExp(`^@(${ROOM_CLI_AGENT_PATTERN})\\b\\s*(.*)$`, 'i')
const NATURAL_ROOM_CLI_REQUEST = new RegExp(
  `^(?:请(?:帮我)?|帮我|我想)?(?:调用|使用|用|让)\\s*(?=(?:${ROOM_CLI_AGENT_PATTERN})\\b)|^(?:please\\s+)?(?:use|run)\\s+(?=(?:${ROOM_CLI_AGENT_PATTERN})\\b)`,
  'i'
)
const NATURAL_ROOM_CLI_STAGE_SEPARATOR = new RegExp(
  `[,，；;]\\s*(?:(?:然后|再|最后|then)\\s*)?(?:(?:调用|使用|用|让)\\s*)?(?=(?:${ROOM_CLI_AGENT_PATTERN})\\b)`,
  'gi'
)

// Only an explicit invocation in the current user's message starts a CLI.
export function parseRoomCliRequest(text: string) {
  const lines = text.trim().split(/\r?\n/)
  const host = /^@host\s+(.+)$/i.exec(lines[0] ?? '')
  if (host) lines.shift()
  if (!ROOM_CLI_DIRECTIVE.test(lines[0] ?? '')) return null
  return parseStageLines(lines, host?.[1]?.trim())
}

export function suggestRoomCliRequest(text: string) {
  const lines = text.trim().split(/\r?\n/)
  const host = /^@host\s+(.+)$/i.exec(lines[0] ?? '')
  if (host) lines.shift()
  const message = lines.join('\n')
  if (!NATURAL_ROOM_CLI_REQUEST.test(message)) return null
  const directives = ('@' + message.replace(NATURAL_ROOM_CLI_REQUEST, ''))
    .replace(NATURAL_ROOM_CLI_STAGE_SEPARATOR, '\n@')
    .split('\n')
  return parseStageLines(directives, host?.[1]?.trim())
}

function parseStageLines(directives: string[], host?: string) {
  const stages: z.infer<typeof RoomCliStagesSchema> = []
  for (const line of directives) {
    const directive = ROOM_CLI_DIRECTIVE.exec(line)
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

export const LOCAL_DISPATCH_HEADER = 'X-Orca-Local-Dispatch'

export const LocalDispatchIdSchema = z.string().uuid()
export type LocalDispatchId = z.infer<typeof LocalDispatchIdSchema>

export const LocalDispatchAttemptIdSchema = z.string().uuid()
export type LocalDispatchAttemptId = z.infer<typeof LocalDispatchAttemptIdSchema>

export const LocalExecutionModeSchema = z.enum(['inspect-only', 'propose-modify'])
export type LocalExecutionMode = z.infer<typeof LocalExecutionModeSchema>

export const LocalExecutionPreferredAgentSchema = z.enum(['auto', 'codex', 'claude', 'kimi', 'pi'])
export type LocalExecutionPreferredAgent = z.infer<typeof LocalExecutionPreferredAgentSchema>

export const LocalExecutionGrantSchema = z
  .object({
    hostId: z.string().uuid(),
    preferredAgent: LocalExecutionPreferredAgentSchema.default('auto'),
    mode: LocalExecutionModeSchema.default('inspect-only'),
    allowedRepositoryIds: z.array(z.string().uuid()).max(20).optional(),
    includeSharedRoomContext: z.boolean().optional()
  })
  .strict()
export type LocalExecutionGrant = z.infer<typeof LocalExecutionGrantSchema>

export const LocalDispatchActionSchema = z.enum(['inspect', 'modify'])
export type LocalDispatchAction = z.infer<typeof LocalDispatchActionSchema>

export const LocalDispatchExecutionPolicySchema = z.enum(['read-only', 'workspace-write'])
export type LocalDispatchExecutionPolicy = z.infer<typeof LocalDispatchExecutionPolicySchema>

export const LocalDispatchGitDeliverySchema = z.enum([
  'local-worktree-only',
  'temporary-directory',
  'project-directory'
])
export type LocalDispatchGitDelivery = z.infer<typeof LocalDispatchGitDeliverySchema>

export const LocalDispatchResultVisibilitySchema = z.enum(['requester-only', 'shared-room'])
export type LocalDispatchResultVisibility = z.infer<typeof LocalDispatchResultVisibilitySchema>

export const LocalDispatchStatusSchema = z.enum([
  'awaiting-confirmation',
  'queued',
  'claimed',
  'starting',
  'running',
  'awaiting-approval',
  'awaiting-input',
  'recovery-pending',
  'revoking',
  'cancelling',
  'completed',
  'failed',
  'cancelled',
  'revoked'
])
export type LocalDispatchStatus = z.infer<typeof LocalDispatchStatusSchema>

export const ProposalHashSchema = z.string().regex(/^[0-9a-f]{64}$/)
export type ProposalHash = z.infer<typeof ProposalHashSchema>

export const RepositoryIdentityBindingSchema = z
  .object({
    repositoryId: z.string().uuid(),
    canonicalCloneKey: z.string().min(1).max(8192),
    repositoryName: z.string().trim().min(1).max(120),
    projectRevision: z.number().int().positive()
  })
  .strict()
export type RepositoryIdentityBinding = z.infer<typeof RepositoryIdentityBindingSchema>

export const LocalDispatchDiffStatsSchema = z
  .object({
    filesChanged: z.number().int().nonnegative().max(100_000),
    insertions: z.number().int().nonnegative().max(10_000_000),
    deletions: z.number().int().nonnegative().max(10_000_000)
  })
  .strict()
export type LocalDispatchDiffStats = z.infer<typeof LocalDispatchDiffStatsSchema>

export const LocalDispatchRevocationInfoSchema = z
  .object({
    code: z.enum([
      'forbidden',
      'host-revoked',
      'room-access-revoked',
      'project-archived',
      'run-revoked',
      'cancelled'
    ]),
    stopConfirmed: z.boolean()
  })
  .strict()
export type LocalDispatchRevocationInfo = z.infer<typeof LocalDispatchRevocationInfoSchema>

export const LocalDispatchToolInputSchema = z
  .object({
    action: LocalDispatchActionSchema,
    repositoryIds: z.array(z.string().uuid()).min(1).max(1),
    taskTitle: z.string().trim().min(1).max(200),
    taskPrompt: z.string().trim().min(1).max(16_000),
    compoundModifyAfterInspect: z.boolean().optional(),
    hostId: z.string().uuid().optional()
  })
  .strict()
export type LocalDispatchToolInput = z.infer<typeof LocalDispatchToolInputSchema>

export const LocalDispatchToolResultSchema = z
  .object({
    kind: z.literal('local-dispatch-receipt'),
    dispatchId: LocalDispatchIdSchema,
    action: LocalDispatchActionSchema,
    executionPolicy: LocalDispatchExecutionPolicySchema,
    status: z.enum(['awaiting-confirmation', 'queued']),
    proposalHash: ProposalHashSchema,
    repositoryId: z.string().uuid().nullable(),
    resultVisibility: LocalDispatchResultVisibilitySchema
  })
  .strict()
export type LocalDispatchToolResult = z.infer<typeof LocalDispatchToolResultSchema>

export const LocalDispatchPartRefSchema = z
  .object({
    dispatchId: LocalDispatchIdSchema
  })
  .strict()
export type LocalDispatchPartRef = z.infer<typeof LocalDispatchPartRefSchema>

export const LocalDispatchRecordSchema = z
  .object({
    id: LocalDispatchIdSchema,
    projectId: ProjectIdSchema,
    conversationId: ConversationIdSchema,
    turnId: TurnIdSchema.nullable(),
    requestedBy: SubjectSchema,
    confirmedBy: SubjectSchema.nullable(),
    sharedBy: SubjectSchema.nullable(),
    hostId: z.string().uuid(),
    hostLabel: z.string().max(200).nullable(),
    action: LocalDispatchActionSchema,
    executionPolicy: LocalDispatchExecutionPolicySchema,
    preferredAgent: LocalExecutionPreferredAgentSchema,
    resolvedAgent: ExecutionAgentSchema.nullable(),
    repositoryIds: z.array(z.string().uuid()).max(1),
    repositories: z.array(RepositoryIdentityBindingSchema).max(1),
    taskTitle: z.string().min(1).max(200),
    taskPrompt: z.string().max(16_000).nullable(),
    usesSharedRoomContext: z.boolean(),
    compoundModifyAfterInspect: z.boolean(),
    inspectSourceDispatchId: LocalDispatchIdSchema.nullable(),
    followUpModifyDispatchId: LocalDispatchIdSchema.nullable(),
    gitDelivery: LocalDispatchGitDeliverySchema,
    resultVisibility: LocalDispatchResultVisibilitySchema,
    proposalHash: ProposalHashSchema,
    status: LocalDispatchStatusSchema,
    activeAttemptNumber: z.number().int().nonnegative(),
    activeAttemptId: LocalDispatchAttemptIdSchema.nullable(),
    claimEpoch: z.number().int().nonnegative(),
    branchName: z.string().max(256).nullable(),
    worktreeName: z.string().max(256).nullable(),
    stageLabel: z.string().max(240).nullable(),
    summaryText: z.string().max(16_000).nullable(),
    resultDigest: ProposalHashSchema.nullable(),
    summaryRedactedForRoom: z.boolean(),
    diffStats: LocalDispatchDiffStatsSchema.nullable(),
    errorMessage: z.string().max(1000).nullable(),
    revocation: LocalDispatchRevocationInfoSchema.nullable(),
    createdAt: z.string().min(1),
    updatedAt: z.string().min(1)
  })
  .strict()
  .refine((record) =>
    record.gitDelivery !== 'local-worktree-only'
      ? record.action === 'modify' &&
        record.repositoryIds.length === 0 &&
        record.repositories.length === 0
      : record.repositoryIds.length === 1 &&
        record.repositories[0]?.repositoryId === record.repositoryIds[0]
  )
export type LocalDispatchRecord = z.infer<typeof LocalDispatchRecordSchema>

export const LocalDispatchOperations = {
  listConversationLocalDispatches: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        conversationId: ConversationIdSchema
      })
      .strict(),
    output: z
      .object({
        projectId: ProjectIdSchema,
        conversationId: ConversationIdSchema,
        items: z.array(LocalDispatchRecordSchema).max(200)
      })
      .strict()
  },
  getLocalDispatch: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        dispatchId: LocalDispatchIdSchema
      })
      .strict(),
    output: z
      .object({
        dispatch: LocalDispatchRecordSchema
      })
      .strict()
  },
  confirmLocalDispatch: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        dispatchId: LocalDispatchIdSchema,
        expectedProposalHash: ProposalHashSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z
      .object({
        dispatch: LocalDispatchRecordSchema
      })
      .strict()
  },
  cancelLocalDispatch: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        dispatchId: LocalDispatchIdSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z
      .object({
        dispatch: LocalDispatchRecordSchema
      })
      .strict()
  },
  retryLocalDispatch: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        dispatchId: LocalDispatchIdSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z
      .object({
        dispatch: LocalDispatchRecordSchema
      })
      .strict()
  },
  shareLocalDispatchResult: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        dispatchId: LocalDispatchIdSchema,
        expectedResultDigest: ProposalHashSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z
      .object({
        dispatch: LocalDispatchRecordSchema
      })
      .strict()
  },
  proposeFollowUpModifyDispatch: {
    input: z
      .object({
        projectId: ProjectIdSchema,
        inspectDispatchId: LocalDispatchIdSchema,
        taskTitle: z.string().trim().min(1).max(200).optional(),
        taskPrompt: z.string().trim().min(1).max(16_000).optional(),
        requestId: RequestIdSchema
      })
      .strict(),
    output: z
      .object({
        dispatch: LocalDispatchRecordSchema
      })
      .strict()
  }
} as const
