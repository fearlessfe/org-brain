import {
  GitRepositorySchema,
  type WorkspaceRepositoryRoleHint
} from '@orca-cloud/project-assistant-contract'
import { normalizeRepositoryUrl } from './ExecutionCheckoutFields'

const KNOWN_FORGE_HOSTS = new Set([
  'github.com',
  'gitlab.com',
  'gitee.com',
  'bitbucket.org',
  'codeberg.org',
  'git.sr.ht',
  'sr.ht'
])

const RESERVED_FORGE_ROOTS = new Set([
  '-',
  'about',
  'account',
  'codespaces',
  'collections',
  'dashboard',
  'explore',
  'features',
  'gist',
  'help',
  'import',
  'issues',
  'login',
  'marketplace',
  'new',
  'notifications',
  'orgs',
  'organizations',
  'pricing',
  'pulls',
  'search',
  'security',
  'settings',
  'signin',
  'signup',
  'snippets',
  'sponsors',
  'topics',
  'trending',
  'users'
])

const FORGE_SUBROUTE_MARKERS = new Set([
  'actions',
  'blob',
  'branches',
  'commit',
  'commits',
  'compare',
  'issues',
  'merge_requests',
  'packages',
  'pipelines',
  'pull',
  'pulls',
  'raw',
  'releases',
  'src',
  'tags',
  'tree',
  'wiki'
])

const IGNORED_BRANCH_WORDS = new Set([
  'and',
  'branch',
  'default',
  'for',
  'from',
  'git',
  'in',
  'is',
  'on',
  'or',
  'repo',
  'repository',
  'the',
  'to',
  'url',
  'with'
])

// Stop URL tokens before ASCII/CJK/full-width delimiters or CJK prose written adjacent to a URL.
export const REPOSITORY_URL_TOKEN_PATTERN =
  /(?:https:\/\/|ssh:\/\/git@|git@[\w.-]+:)[A-Za-z0-9._~:/?#[\]@!$&'*+,;=%-]+/gi

function trimTrailingPunctuation(token: string): string {
  return token.replace(/[.,;:!?)'"`\]>]+$/u, '')
}

function isKnownForgeHost(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return (
    KNOWN_FORGE_HOSTS.has(lower) ||
    lower.startsWith('git.') ||
    lower.startsWith('gitlab.') ||
    lower.startsWith('github.') ||
    lower.startsWith('gitee.')
  )
}

export function validRepositoryBranch(raw: string | undefined): string | undefined {
  if (!raw) {
    return undefined
  }
  const cleaned = raw.trim().replace(/^[`'"]+|[`'"]+$/g, '')
  if (!cleaned || IGNORED_BRANCH_WORDS.has(cleaned.toLowerCase())) {
    return undefined
  }
  const parsed = GitRepositorySchema.shape.branch.safeParse(cleaned)
  return parsed.success ? parsed.data : undefined
}

function parseCandidateHttpsUrl(rawToken: string): {
  repositoryUrl: string
  urlBranch?: string
} | null {
  if (!URL.canParse(rawToken)) {
    return null
  }
  const url = new URL(rawToken)
  if (url.protocol !== 'https:' || url.username || url.password || url.hostname.startsWith('-')) {
    return null
  }
  url.search = ''
  url.hash = ''

  const rawPath = url.pathname.replace(/\/+$/, '')
  const segments = rawPath
    .split('/')
    .filter(Boolean)
    .map((segment) => decodeURIComponent(segment))

  if (rawPath.endsWith('.git')) {
    if (segments.length === 0) {
      return null
    }
    const candidate = `${url.origin}${rawPath}`
    return GitRepositorySchema.shape.repositoryUrl.safeParse(candidate).success
      ? { repositoryUrl: candidate }
      : null
  }

  if (!isKnownForgeHost(url.hostname) || segments.length < 2) {
    return null
  }
  if (RESERVED_FORGE_ROOTS.has(segments[0].toLowerCase())) {
    return null
  }

  let repoSegments: string[]
  let urlBranch: string | undefined
  const dashIndex = segments.indexOf('-')
  if (dashIndex >= 2) {
    repoSegments = segments.slice(0, dashIndex)
    const action = segments[dashIndex + 1]
    if ((action === 'tree' || action === 'blob') && segments[dashIndex + 2]) {
      urlBranch = validRepositoryBranch(segments[dashIndex + 2])
    }
  } else {
    const markerIndex = segments.findIndex(
      (segment, index) => index >= 2 && FORGE_SUBROUTE_MARKERS.has(segment.toLowerCase())
    )
    if (markerIndex >= 2) {
      repoSegments = segments.slice(0, markerIndex)
      const marker = segments[markerIndex].toLowerCase()
      if (
        (marker === 'tree' || marker === 'blob' || marker === 'src') &&
        segments[markerIndex + 1]
      ) {
        urlBranch = validRepositoryBranch(segments[markerIndex + 1])
      }
    } else if (segments.length === 2 || url.hostname.toLowerCase().includes('gitlab')) {
      repoSegments = segments
    } else {
      return null
    }
  }

  const repositoryUrl = `${url.origin}/${repoSegments.map(encodeURIComponent).join('/')}`
  return GitRepositorySchema.shape.repositoryUrl.safeParse(repositoryUrl).success
    ? { repositoryUrl, urlBranch }
    : null
}

export function parseCandidateRepositoryToken(rawToken: string): {
  repositoryUrl: string
  urlBranch?: string
} | null {
  const trimmed = trimTrailingPunctuation(rawToken.trim())
  if (!trimmed) {
    return null
  }
  if (trimmed.startsWith('https://')) {
    return parseCandidateHttpsUrl(trimmed)
  }
  const normalized = normalizeRepositoryUrl(trimmed)
  return GitRepositorySchema.shape.repositoryUrl.safeParse(normalized).success
    ? { repositoryUrl: normalized }
    : null
}

function matchRoleText(text: string): WorkspaceRepositoryRoleHint | undefined {
  if (/\bmonorepo\b|单仓|大仓/iu.test(text)) {
    return 'monorepo'
  }
  if (/\b(mobile|ios|android|flutter|react[-_]?native)\b|移动端|手机端|客户端\s*app/iu.test(text)) {
    return 'mobile'
  }
  if (
    /\b(frontend|front[-_]?end|webapp|web[-_]?app|web[-_]?client|admin[-_]?ui|portal|web|ui)\b|前端|网页端|管理后台/iu.test(
      text
    )
  ) {
    return 'frontend'
  }
  if (
    /\b(backend|back[-_]?end|api[-_]?server|server|api|service|gateway|worker)\b|后端|服务端|接口服务/iu.test(
      text
    )
  ) {
    return 'backend'
  }
  if (
    /\b(infra|infrastructure|deploy|deployment|terraform|k8s|helm|devops|ops)\b|基础设施|运维|部署/iu.test(
      text
    )
  ) {
    return 'infra'
  }
  if (/\b(docs|documentation|handbook|wiki)\b|文档仓|文档库/iu.test(text)) {
    return 'docs'
  }
  return undefined
}

const EXCLUDED_REPOSITORY_CLAUSE_PATTERNS: readonly RegExp[] = [
  /(?:不是|并非)(?:我们的|当前|本项目|该项目的)?(?:工作|目标|业务|核心|要添加的|需要关联的)?(?:仓库|项目|repo)/iu,
  /不(?:需要|用|要|必)(?:添加|关联|加入|拉取|同步|纳入)/iu,
  /(?:非|排除|忽略)(?:工作|目标)?(?:仓库|项目)/iu,
  /不要把.{0,24}(?:当成|当作|识别成|识别为|作为)/iu,
  /上游(?:仓库|项目|源|地址|链接|代码库)/iu,
  /原始(?:仓库|项目|代码库)/iu,
  /(?:参考|示例|对比|竞品|依赖)(?:仓库|项目|代码库|实现)/iu,
  /(?:fork|派生|衍生|分叉)\s*(?:自|来自|于)/iu,
  /\b(?:not|isn't|is\s+not|never)\s+(?:our|the|a|your)?\s*(?:working|workspace|target|project|main|primary)?\s*(?:repo|repository|project)\b/iu,
  /\b(?:do\s+not|don't|no\s+need\s+to)\s+(?:add|link|include|associate|track)\b/iu,
  /\bnon-?workspace\s+(?:repo|repository)\b/iu,
  /\bupstream(?:\s+(?:repo|repository|project|origin|source))?\b/iu,
  /\boriginal\s+(?:repo|repository|project)\b/iu,
  /\bfork(?:ed)?\s+from\b/iu,
  /\b(?:reference|example|sample|demo|comparison|third[- ]party|external|dependency)\s+(?:repo|repository|project)\b/iu
]

export function isExcludedRepositoryClause(clauseContext: string): boolean {
  const withoutUrls = clauseContext.replace(REPOSITORY_URL_TOKEN_PATTERN, ' ')
  return EXCLUDED_REPOSITORY_CLAUSE_PATTERNS.some((pattern) => pattern.test(withoutUrls))
}

export function inferRepositoryRoleHint(
  repoName: string,
  clauseContext: string
): WorkspaceRepositoryRoleHint | undefined {
  return matchRoleText(repoName) ?? matchRoleText(clauseContext)
}

export function inferBranchFromLine(clauseContext: string): string | undefined {
  const withoutUrls = clauseContext.replace(REPOSITORY_URL_TOKEN_PATTERN, ' ')
  const patterns = [
    /(?:default\s+branch|base\s+branch|branch|默认分支|基准分支|分支)\s*(?:is|为|:|：)?\s*[`'"]?([A-Za-z0-9._/-]{1,120})[`'"]?/iu,
    /[`'"]?([A-Za-z0-9._/-]{2,120})[`'"]?\s*分支/u
  ]
  for (const pattern of patterns) {
    const match = pattern.exec(withoutUrls)
    const candidate = validRepositoryBranch(match?.[1])
    if (candidate) {
      return candidate
    }
  }
  return undefined
}
