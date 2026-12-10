import { createHash } from 'node:crypto'
import {
  LocalExecutionGrantSchema,
  ProposalHashSchema,
  type LocalDispatchAction,
  type LocalDispatchExecutionPolicy,
  type LocalDispatchGitDelivery,
  type LocalDispatchResultVisibility,
  type LocalExecutionGrant,
  type LocalExecutionPreferredAgent,
  type ProposalHash,
  type RepositoryIdentityBinding
} from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'

export const DISPATCH_LEASE_SECONDS = 30
export const DISPATCH_REVOCATION_TIMEOUT_SECONDS = 30

export const LocalExecutionFallbackReasonSchema = z.enum(['host-revoked', 'host-unavailable'])
export type LocalExecutionFallbackReason = z.infer<typeof LocalExecutionFallbackReasonSchema>

export const StoredLocalExecutionGrantSchema = z.union([
  LocalExecutionGrantSchema,
  LocalExecutionGrantSchema.extend({
    fallbackReason: LocalExecutionFallbackReasonSchema
  }).strict()
])
export type StoredLocalExecutionGrant = z.infer<typeof StoredLocalExecutionGrantSchema>

export function parseStoredLocalExecutionGrant(raw: unknown): {
  grant: LocalExecutionGrant | null
  fallbackReason: LocalExecutionFallbackReason | null
} {
  const parsed = StoredLocalExecutionGrantSchema.safeParse(raw)
  if (!parsed.success) return { grant: null, fallbackReason: null }
  if ('fallbackReason' in parsed.data) {
    return { grant: null, fallbackReason: parsed.data.fallbackReason }
  }
  return { grant: parsed.data, fallbackReason: null }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value)
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }
  const entries = Object.entries(value)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`
}

export function sha256CanonicalHex(value: unknown): ProposalHash {
  return ProposalHashSchema.parse(
    createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')
  )
}

export function computeLocalDispatchProposalHash(input: {
  repositoryKeys: readonly RepositoryIdentityBinding[]
  action: LocalDispatchAction
  executionPolicy: LocalDispatchExecutionPolicy
  repositoryIds: readonly string[]
  hostId: string
  preferredAgent: LocalExecutionPreferredAgent
  taskTitle: string
  taskPrompt: string
  gitDelivery: LocalDispatchGitDelivery
  resultVisibility: LocalDispatchResultVisibility
}): ProposalHash {
  return sha256CanonicalHex({
    repositoryKeys: input.repositoryKeys.map((item) => ({
      repositoryId: item.repositoryId,
      canonicalCloneKey: item.canonicalCloneKey,
      projectRevision: item.projectRevision
    })),
    action: input.action,
    executionPolicy: input.executionPolicy,
    repositoryIds: [...input.repositoryIds],
    hostId: input.hostId,
    preferredAgent: input.preferredAgent,
    taskTitle: input.taskTitle.trim(),
    taskPrompt: input.taskPrompt.trim(),
    gitDelivery: input.gitDelivery,
    resultVisibility: input.resultVisibility
  })
}

export function computeDispatchResultDigest(summaryText: string): ProposalHash {
  return ProposalHashSchema.parse(
    createHash('sha256').update(summaryText.trim(), 'utf8').digest('hex')
  )
}

const FILE_URI_RE = /\bfile:\/\/[^\s`"'<>)\],;]+/gi
const POSIX_LOCAL_PATH_RE =
  /(?<![A-Za-z0-9:/._-])\/(?:Users|home|root|opt|Volumes|mnt|srv|etc|var|private|tmp)(?:\/[^\s`"'<>)\],;]+)+/g
const WIN_DRIVE_PATH_RE = /\b[A-Za-z]:\\(?:[^\s`"'<>)\],;]+\\?)+/g
const WIN_UNC_PATH_RE = /\\\\[A-Za-z0-9._-]+\\[A-Za-z0-9.$_-]+(?:\\[^\s`"'<>)\],;]+)*/g
const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
const AUTH_SCHEME_TOKEN_RE = /\b(Bearer|Basic|Token)\s+[A-Za-z0-9._~+/=-]{8,}/gi
const KNOWN_SECRET_TOKEN_RE =
  /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|glpat-[A-Za-z0-9_-]{16,}|A(?:KIA|SIA)[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,})\b/g
const CREDENTIAL_KV_RE =
  /(["']?(?:password|passwd|secret|api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|client[_-]?secret|private[_-]?key|session[_-]?token)["']?\s*[:=]\s*)(?:"[^"]*"|'[^']*'|[^\s,'";}\]]+)/gi

/** Strips local machine paths and credentials before persisting or sharing summaries to a room. */
export function sanitizeDispatchSummary(raw: string, maxLength = 16_000): string {
  return raw
    .replace(PEM_PRIVATE_KEY_RE, '[REDACTED_PRIVATE_KEY]')
    .replace(AUTH_SCHEME_TOKEN_RE, '$1 [REDACTED]')
    .replace(KNOWN_SECRET_TOKEN_RE, '[REDACTED_TOKEN]')
    .replace(CREDENTIAL_KV_RE, '$1[REDACTED]')
    .replace(FILE_URI_RE, '<local-path>')
    .replace(WIN_UNC_PATH_RE, '<local-path>')
    .replace(WIN_DRIVE_PATH_RE, '<local-path>')
    .replace(POSIX_LOCAL_PATH_RE, '<local-path>')
    .trim()
    .slice(0, maxLength)
}
