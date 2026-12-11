import {
  canonicalCloneKey,
  deriveRepositoryName,
  GitRepositorySchema,
  type Message,
  type WorkspaceRepositoryItemInput,
  type WorkspaceRepositoryRoleHint
} from '@orca-cloud/project-assistant-contract'
import { normalizeRepositoryUrl } from './ExecutionCheckoutFields'
import {
  inferBranchFromLine,
  inferRepositoryRoleHint,
  parseCandidateRepositoryToken,
  REPOSITORY_URL_TOKEN_PATTERN,
  validRepositoryBranch
} from './parse-repository-candidate-url'

export type RepositoryCandidateSource = 'conversation' | 'conversation-local' | 'local'

export type RepositoryCandidate = {
  cloneKey: string
  repositoryUrl: string
  name: string
  defaultBranch?: string
  roleHint?: WorkspaceRepositoryRoleHint
  source: RepositoryCandidateSource
  localRepoPath?: string
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function findMentionedLine(lines: readonly string[], names: readonly string[]): string | null {
  const eligible = names.map((entry) => entry.trim()).filter((entry) => entry.length >= 3)
  if (eligible.length === 0) {
    return null
  }
  const patterns = eligible.map(
    (name) => new RegExp(`(^|[^A-Za-z0-9_-])${escapeRegExp(name)}(?=$|[^A-Za-z0-9_-])`, 'iu')
  )
  for (const line of lines) {
    if (patterns.some((pattern) => pattern.test(line))) {
      return line
    }
  }
  return null
}

export function collectExistingCloneKeys(urls: readonly string[] | undefined): Set<string> {
  const keys = new Set<string>()
  for (const raw of urls ?? []) {
    try {
      keys.add(canonicalCloneKey(normalizeRepositoryUrl(raw)))
    } catch {
      /* Ignore malformed legacy entries. */
    }
  }
  return keys
}

export type LocalRepositoryCatalogEntry = {
  path: string
  displayName?: string
  gitRemoteIdentity?: { remoteUrl?: string | null } | null
}

export function extractRepositoryCandidates(input: {
  messages: readonly Pick<Message, 'text'>[]
  activeTurnText?: string
  localCatalog?: readonly LocalRepositoryCatalogEntry[]
  existingCloneKeys: ReadonlySet<string>
}): RepositoryCandidate[] {
  const { messages, activeTurnText, localCatalog = [], existingCloneKeys } = input
  const byKey = new Map<string, RepositoryCandidate>()
  const lines: string[] = []

  for (const message of messages) {
    if (message.text) {
      lines.push(...message.text.split(/\r?\n/))
    }
  }
  if (activeTurnText) {
    lines.push(...activeTurnText.split(/\r?\n/))
  }

  for (const line of lines) {
    const matches = [...line.matchAll(REPOSITORY_URL_TOKEN_PATTERN)]
    if (matches.length === 0) {
      continue
    }
    for (let index = 0; index < matches.length; index++) {
      const current = matches[index]
      const token = current[0]
      const tokenStart = current.index ?? 0
      const tokenEnd = tokenStart + token.length
      const prevEnd = index > 0 ? (matches[index - 1].index ?? 0) + matches[index - 1][0].length : 0
      const nextStart =
        index + 1 < matches.length ? (matches[index + 1].index ?? line.length) : line.length
      // Keep trailing notes attached to the current URL and stop before a conjunction introducing the next URL.
      const rightSlice = line
        .slice(tokenEnd, nextStart)
        .replace(/(?:,|，|;|；|\band\b|以及|还有|和)\s*[^,，;；]*$/iu, '')
      const clause = `${line.slice(prevEnd, tokenStart)} ${rightSlice}`

      const parsed = parseCandidateRepositoryToken(token)
      if (!parsed) {
        continue
      }
      let cloneKey: string
      try {
        cloneKey = canonicalCloneKey(parsed.repositoryUrl)
      } catch {
        continue
      }
      if (existingCloneKeys.has(cloneKey)) {
        continue
      }
      const name = deriveRepositoryName(parsed.repositoryUrl)
      const defaultBranch = parsed.urlBranch ?? inferBranchFromLine(clause)
      const roleHint = inferRepositoryRoleHint(name, clause)
      const existing = byKey.get(cloneKey)
      if (!existing) {
        byKey.set(cloneKey, {
          cloneKey,
          repositoryUrl: parsed.repositoryUrl,
          name,
          ...(defaultBranch ? { defaultBranch } : {}),
          ...(roleHint ? { roleHint } : {}),
          source: 'conversation'
        })
      } else {
        byKey.set(cloneKey, {
          ...existing,
          defaultBranch: existing.defaultBranch ?? defaultBranch,
          roleHint: existing.roleHint ?? roleHint
        })
      }
    }
  }

  for (const repo of localCatalog) {
    const remote = repo.gitRemoteIdentity?.remoteUrl
    if (!remote) {
      continue
    }
    const normalized = normalizeRepositoryUrl(remote)
    if (!GitRepositorySchema.shape.repositoryUrl.safeParse(normalized).success) {
      continue
    }
    let cloneKey: string
    try {
      cloneKey = canonicalCloneKey(normalized)
    } catch {
      continue
    }
    if (existingCloneKeys.has(cloneKey)) {
      continue
    }
    const derivedName = deriveRepositoryName(normalized)
    const displayName = repo.displayName?.trim() || derivedName
    const existing = byKey.get(cloneKey)
    if (existing) {
      byKey.set(cloneKey, {
        ...existing,
        name: displayName,
        roleHint: existing.roleHint ?? inferRepositoryRoleHint(displayName, ''),
        source: 'conversation-local',
        localRepoPath: repo.path
      })
      continue
    }

    const mentionedLine = findMentionedLine(lines, [displayName, derivedName])
    const roleHint = inferRepositoryRoleHint(displayName, mentionedLine ?? '')
    const defaultBranch = mentionedLine !== null ? inferBranchFromLine(mentionedLine) : undefined
    byKey.set(cloneKey, {
      cloneKey,
      repositoryUrl: normalized,
      name: displayName,
      ...(defaultBranch ? { defaultBranch } : {}),
      ...(roleHint ? { roleHint } : {}),
      source: mentionedLine !== null ? 'conversation-local' : 'local',
      localRepoPath: repo.path
    })
  }

  return [...byKey.values()]
}

export function candidateToRepositoryInput(
  candidate: Pick<RepositoryCandidate, 'repositoryUrl' | 'name' | 'defaultBranch' | 'roleHint'>
): WorkspaceRepositoryItemInput {
  const name = candidate.name.trim()
  const branch = validRepositoryBranch(candidate.defaultBranch)
  return {
    repositoryUrl: normalizeRepositoryUrl(candidate.repositoryUrl),
    ...(name ? { name } : {}),
    description: '',
    ...(branch ? { defaultBranch: branch } : {}),
    ...(candidate.roleHint ? { roleHint: candidate.roleHint } : {})
  }
}
