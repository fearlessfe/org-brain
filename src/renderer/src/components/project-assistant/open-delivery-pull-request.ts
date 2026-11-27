import type { GitDelivery } from '@orca-cloud/project-assistant-contract'
import {
  githubRepoIdentityKey,
  repoUpstreamIdentityKey
} from '../../../../shared/github/repositories/repository-identity-key'
import type { NativeChatOpenedPullRequest } from '../../../../shared/native-chat/tools/native-chat-opened-pull-requests'
import type { Repo } from '../../../../shared/repository/repo-types'
import { buildTaskSourceContextFromRepo } from '../../../../shared/work-items/task-source-context'
import { lookupGitHubWorkItemByOwnerRepoForSource } from '@/lib/work-items/github/github-work-item-source-lookup'
import { lookupGitLabWorkItemByPathForSource } from '@/lib/work-items/gitlab/gitlab-work-item-source-lookup'
import { resolveRepoSlug } from '@/lib/workspace/catalog/repo-slug-index'
import { gitLabApiFor } from '@/runtime/repository-gitlab/gitlab-owner-api'
import { useAppStore } from '@/store'
import { resolveDeliveryWorktree } from './open-delivery-worktree-diff'

async function resolvePullRequestRepos(
  delivery: GitDelivery,
  link: NativeChatOpenedPullRequest,
  signal: AbortSignal
): Promise<Repo[]> {
  const owner = await resolveDeliveryWorktree(delivery, signal)
  signal.throwIfAborted()
  if (owner) {
    return [owner.repo]
  }
  const gitRepos = useAppStore.getState().repos.filter((repo) => !repo.kind || repo.kind === 'git')
  if (gitRepos.length === 0) {
    return []
  }
  if (link.provider === 'github') {
    const targetKey = githubRepoIdentityKey(link.slug)
    const slugs = await Promise.all(
      gitRepos.map(async (repo) => ({ repo, slug: await resolveRepoSlug(repo) }))
    )
    signal.throwIfAborted()
    const originMatches = slugs.filter(({ slug }) => slug === targetKey).map(({ repo }) => repo)
    if (originMatches.length > 0) {
      return originMatches
    }
    return slugs
      .filter(({ repo, slug }) => repoUpstreamIdentityKey(repo, slug) === targetKey)
      .map(({ repo }) => repo)
  }
  const targetHost = link.slug.host.trim().toLowerCase()
  const targetPath = link.slug.path.trim().toLowerCase()
  const projects = await Promise.all(
    gitRepos.map(async (repo) => {
      const sourceContext = buildTaskSourceContextFromRepo({
        provider: 'gitlab',
        projectId: repo.projectGroupId ?? repo.id,
        repo
      })
      const selector = { repoPath: repo.path, repoId: repo.id, sourceContext }
      const project = await gitLabApiFor(selector)
        .projectSlug(selector)
        .catch(() => null)
      return { repo, project }
    })
  )
  signal.throwIfAborted()
  const exactMatches = projects
    .filter(
      ({ project }) =>
        project !== null &&
        project.host.trim().toLowerCase() === targetHost &&
        project.path.trim().toLowerCase() === targetPath
    )
    .map(({ repo }) => repo)
  if (exactMatches.length > 0) {
    return exactMatches
  }
  // Remote runtime environments answer null for projectSlug; let workItemByPath probe them.
  return projects
    .filter(({ repo, project }) => project === null && Boolean(repo.executionHostId))
    .map(({ repo }) => repo)
}

export async function openDeliveryPullRequest(
  delivery: GitDelivery,
  link: NativeChatOpenedPullRequest,
  signal: AbortSignal
) {
  const repos = await resolvePullRequestRepos(delivery, link, signal)
  if (repos.length === 0) {
    return 'missing'
  }
  for (const repo of repos) {
    const sourceContext = buildTaskSourceContextFromRepo({
      provider: link.provider,
      projectId: repo.projectGroupId ?? repo.id,
      repo
    })
    if (!sourceContext) {
      continue
    }
    const target = { repoId: repo.id, repoPath: repo.path, sourceContext }
    if (link.provider === 'github') {
      const item = await lookupGitHubWorkItemByOwnerRepoForSource({
        ...target,
        ...link.slug,
        number: link.number,
        type: 'pr',
        accepts: () => !signal.aborted
      }).catch(() => null)
      signal.throwIfAborted()
      if (!item) {
        continue
      }
      useAppStore.getState().openTaskPage({
        taskSource: 'github',
        preselectedRepoId: repo.id,
        openGitHubWorkItem: item,
        openGitHubSourceContext: sourceContext,
        openGitHubInitialTab: 'files'
      })
      return 'opened'
    }
    const item = await lookupGitLabWorkItemByPathForSource({
      ...target,
      ...link.slug,
      iid: link.number,
      type: 'mr'
    }).catch(() => null)
    signal.throwIfAborted()
    if (!item) {
      continue
    }
    useAppStore.getState().openTaskPage({
      taskSource: 'gitlab',
      preselectedRepoId: repo.id,
      openGitLabWorkItem: item,
      openGitLabSourceContext: sourceContext
    })
    return 'opened'
  }
  return 'review-unavailable'
}
