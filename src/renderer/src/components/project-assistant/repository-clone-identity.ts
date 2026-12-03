import { canonicalCloneKey } from '@orca-cloud/project-assistant-contract'
import { getRepoExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'

export const repositoryCloneKey = (repo: Repo) =>
  JSON.stringify([getRepoExecutionHostId(repo), repo.id])

export function matchingClone(repo: Repo, url: string) {
  const remote = repo.gitRemoteIdentity?.remoteUrl
  if (!remote) {
    return false
  }
  try {
    return canonicalCloneKey(remote) === canonicalCloneKey(url)
  } catch {
    return false
  }
}
