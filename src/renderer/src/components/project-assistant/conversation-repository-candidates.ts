import {
  canonicalCloneKey,
  deriveRepositoryName,
  GitRepositorySchema,
  type Message,
  type ResponsePart,
  type WorkspaceRepositoryItemInput,
  type WorkspaceRepositoryRoleHint,
  type WorkspaceRepositorySuggestion
} from '@orca-cloud/project-assistant-contract'
import { normalizeRepositoryUrl } from './ExecutionCheckoutFields'
import {
  inferBranchFromLine,
  inferRepositoryRoleHint,
  isExcludedRepositoryClause,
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
  reason?: string
  source: RepositoryCandidateSource
  localRepoPath?: string
  assistantOnly?: true
  fromModel?: true
}

type ConversationLine = {
  text: string
  isAssistant: boolean
}

function escapeRegExp(literal: string): string {
  return literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function findMentionedLine(
  lines: readonly ConversationLine[],
  names: readonly string[]
): { line: string; assistantOnly: boolean } | null {
  const eligible = names.map((entry) => entry.trim()).filter((entry) => entry.length >= 3)
  if (eligible.length === 0) {
    return null
  }
  const patterns = eligible.map(
    (name) => new RegExp(`(^|[^A-Za-z0-9_-])${escapeRegExp(name)}(?=$|[^A-Za-z0-9_-])`, 'iu')
  )
  let excluded = false
  let firstUserLine: string | null = null
  let firstAssistantLine: string | null = null
  for (const entry of lines) {
    if (!patterns.some((pattern) => pattern.test(entry.text))) {
      continue
    }
    if (isExcludedRepositoryClause(entry.text)) {
      excluded = true
      firstUserLine = null
      firstAssistantLine = null
      continue
    }
    if (!entry.isAssistant) {
      excluded = false
      firstUserLine ??= entry.text
    } else if (!excluded) {
      firstAssistantLine ??= entry.text
    }
  }
  if (firstUserLine !== null) {
    return { line: firstUserLine, assistantOnly: false }
  }
  if (firstAssistantLine !== null) {
    return { line: firstAssistantLine, assistantOnly: true }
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

function tryCanonicalCloneKey(url: string): string | null {
  try {
    return canonicalCloneKey(url)
  } catch {
    return null
  }
}

function collectModelSuggestions(
  parts: readonly ResponsePart[] | undefined
): WorkspaceRepositorySuggestion[] {
  return (parts ?? []).flatMap((part) =>
    part.kind === 'tool' && part.repositorySuggestions?.length ? part.repositorySuggestions : []
  )
}

export function extractRepositoryCandidates(input: {
  messages: readonly (Pick<Message, 'text'> & {
    author?: Pick<Message['author'], 'kind'>
    parts?: readonly ResponsePart[]
  })[]
  activeTurnText?: string
  activeTurnParts?: readonly ResponsePart[]
  localCatalog?: readonly LocalRepositoryCatalogEntry[]
  existingCloneKeys: ReadonlySet<string>
}): RepositoryCandidate[] {
  const { messages, activeTurnText, activeTurnParts, localCatalog = [], existingCloneKeys } = input
  const byKey = new Map<string, RepositoryCandidate>()
  const excludedCloneKeys = new Set<string>()
  const lines: ConversationLine[] = []

  const addModelSuggestions = (suggestions: readonly WorkspaceRepositorySuggestion[]) => {
    for (const suggestion of suggestions) {
      const normalized = normalizeRepositoryUrl(suggestion.repositoryUrl)
      const cloneKey = GitRepositorySchema.shape.repositoryUrl.safeParse(normalized).success
        ? tryCanonicalCloneKey(normalized)
        : null
      if (!cloneKey || existingCloneKeys.has(cloneKey)) {
        continue
      }
      excludedCloneKeys.delete(cloneKey)
      const name = suggestion.name?.trim() || deriveRepositoryName(normalized)
      const defaultBranch = validRepositoryBranch(suggestion.defaultBranch)
      const roleHint = suggestion.roleHint ?? inferRepositoryRoleHint(name, suggestion.reason ?? '')
      const reason = suggestion.reason?.trim() || undefined
      const existing = byKey.get(cloneKey)
      const fresh: RepositoryCandidate = {
        cloneKey,
        repositoryUrl: normalized,
        name,
        source: 'conversation'
      }
      const { assistantOnly: _drop, ...rest } = existing ?? fresh
      byKey.set(cloneKey, {
        ...rest,
        name: suggestion.name?.trim() || rest.name,
        ...((defaultBranch ?? rest.defaultBranch)
          ? { defaultBranch: defaultBranch ?? rest.defaultBranch }
          : {}),
        ...((roleHint ?? rest.roleHint) ? { roleHint: roleHint ?? rest.roleHint } : {}),
        ...((reason ?? rest.reason) ? { reason: reason ?? rest.reason } : {}),
        fromModel: true
      })
    }
  }

  for (const message of messages) {
    const modelSuggestions = collectModelSuggestions(message.parts)
    if (modelSuggestions.length > 0) {
      addModelSuggestions(modelSuggestions)
      continue
    }
    if (message.text) {
      const isAssistant = message.author?.kind === 'assistant'
      for (const text of message.text.split(/\r?\n/)) {
        lines.push({ text, isAssistant })
      }
    }
  }
  const activeModelSuggestions = collectModelSuggestions(activeTurnParts)
  if (activeModelSuggestions.length > 0) {
    addModelSuggestions(activeModelSuggestions)
  } else if (activeTurnText) {
    for (const text of activeTurnText.split(/\r?\n/)) {
      lines.push({ text, isAssistant: true })
    }
  }

  for (const { text: line, isAssistant } of lines) {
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
      const cloneKey = parsed ? tryCanonicalCloneKey(parsed.repositoryUrl) : null
      if (!parsed || !cloneKey || existingCloneKeys.has(cloneKey)) {
        continue
      }
      if (isExcludedRepositoryClause(clause)) {
        excludedCloneKeys.add(cloneKey)
        byKey.delete(cloneKey)
        continue
      }
      if (isAssistant && excludedCloneKeys.has(cloneKey)) {
        continue
      }
      if (!isAssistant) {
        excludedCloneKeys.delete(cloneKey)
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
          ...(isAssistant ? { assistantOnly: true as const } : {}),
          source: 'conversation'
        })
      } else {
        const { assistantOnly: prevAssistantOnly, ...rest } = existing
        const keepAssistantOnly = isAssistant && prevAssistantOnly
        byKey.set(cloneKey, {
          ...rest,
          defaultBranch: existing.defaultBranch ?? defaultBranch,
          roleHint: existing.roleHint ?? roleHint,
          ...(keepAssistantOnly ? { assistantOnly: true as const } : {})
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
    const cloneKey = tryCanonicalCloneKey(normalized)
    if (!cloneKey || existingCloneKeys.has(cloneKey)) {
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

    const mentioned = excludedCloneKeys.has(cloneKey)
      ? null
      : findMentionedLine(lines, [displayName, derivedName])
    const roleHint = inferRepositoryRoleHint(displayName, mentioned?.line ?? '')
    const defaultBranch = mentioned ? inferBranchFromLine(mentioned.line) : undefined
    byKey.set(cloneKey, {
      cloneKey,
      repositoryUrl: normalized,
      name: displayName,
      ...(defaultBranch ? { defaultBranch } : {}),
      ...(roleHint ? { roleHint } : {}),
      ...(mentioned?.assistantOnly ? { assistantOnly: true as const } : {}),
      source: mentioned !== null ? 'conversation-local' : 'local',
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
