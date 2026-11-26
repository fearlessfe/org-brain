import { z } from 'zod'
import {
  PlanIdSchema,
  ProjectIdSchema,
  RequestIdSchema,
  TimestampSchema,
  VersionSchema
} from './identity.js'

const id = z.string().uuid()
export const ExecutionAgentSchema = z.enum(['codex', 'claude', 'kimi'])
export const HostCapabilitiesSchema = z
  .object({
    agents: z.array(ExecutionAgentSchema).max(ExecutionAgentSchema.options.length),
    checkedAt: TimestampSchema
  })
  .strict()
const host = z
  .object({
    id,
    label: z.string(),
    lastSeen: TimestampSchema.nullable(),
    capabilities: HostCapabilitiesSchema.nullable().optional()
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
    evidence: z.string().nullable()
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
      .object({ projectId: ProjectIdSchema, includeCapabilities: z.literal(true).optional() })
      .strict(),
    output: z.object({ hosts: z.array(host), canReassign: z.literal(true).optional() }).strict()
  },
  dispatchPlanExecution: {
    input: z
      .object({
        planId: PlanIdSchema,
        expectedRevision: VersionSchema.min(1),
        replaceRunId: id.optional(),
        hostId: id,
        agent: ExecutionAgentSchema,
        requestId: RequestIdSchema
      })
      .strict(),
    output: z.object({ runId: id }).strict()
  },
  getPlanExecution: {
    input: z.object({ planId: PlanIdSchema }).strict(),
    output: z.object({ runs: z.array(run) }).strict()
  }
} as const
