import { describe, expect, it } from 'vitest'
import {
  collectExistingCloneKeys,
  extractRepositoryCandidates,
  type LocalRepositoryCatalogEntry
} from './conversation-repository-candidates'

describe('extractRepositoryCandidates', () => {
  it('extracts and deduplicates multi-repo URLs, branches, roles, and mentioned local repos while rejecting credentialed or non-repo URLs', () => {
    const localCatalog: LocalRepositoryCatalogEntry[] = [
      {
        path: '/Users/dev/acme-mobile',
        displayName: 'acme-mobile',
        gitRemoteIdentity: {
          remoteUrl: 'git@github.com:acme/acme-mobile.git'
        }
      },
      {
        path: '/Users/dev/acme-infra',
        displayName: 'acme-infra',
        gitRemoteIdentity: {
          remoteUrl: 'https://github.com/acme/acme-infra.git'
        }
      }
    ]

    const candidates = extractRepositoryCandidates({
      messages: [
        {
          text: [
            '前端仓库 https://github.com/acme/web-portal/tree/develop?tab=readme-ov-file#setup 和后端服务 git@gitlab.com:acme/platform/api-server.git（release/v2 分支）一起加进来',
            '移动端直接用本机的 acme-mobile，走 main 分支',
            '已关联仓库 https://github.com/acme/already-linked.git 不应重复出现',
            '安全与噪音过滤：https://user:secret@github.com/acme/leaked.git https://github.com/settings/tokens https://react.dev/learn ssh://git@-oProxyCommand=evil/repo.git'
          ].join('\n')
        }
      ],
      localCatalog,
      existingCloneKeys: collectExistingCloneKeys(['git@github.com:acme/already-linked.git'])
    })

    expect(candidates).toEqual([
      {
        cloneKey: 'github.com/acme/web-portal',
        repositoryUrl: 'https://github.com/acme/web-portal',
        name: 'web-portal',
        defaultBranch: 'develop',
        roleHint: 'frontend',
        source: 'conversation'
      },
      {
        cloneKey: 'gitlab.com/acme/platform/api-server',
        repositoryUrl: 'ssh://git@gitlab.com/acme/platform/api-server.git',
        name: 'api-server',
        defaultBranch: 'release/v2',
        roleHint: 'backend',
        source: 'conversation'
      },
      {
        cloneKey: 'github.com/acme/acme-mobile',
        repositoryUrl: 'ssh://git@github.com/acme/acme-mobile.git',
        name: 'acme-mobile',
        defaultBranch: 'main',
        roleHint: 'mobile',
        source: 'conversation-local',
        localRepoPath: '/Users/dev/acme-mobile'
      },
      {
        cloneKey: 'github.com/acme/acme-infra',
        repositoryUrl: 'https://github.com/acme/acme-infra.git',
        name: 'acme-infra',
        roleHint: 'infra',
        source: 'local',
        localRepoPath: '/Users/dev/acme-infra'
      }
    ])
  })
})
