import { describe, expect, it } from 'vitest'
import {
  createSuggestWorkspaceRepositoriesTool,
  normalizeRepositorySuggestions
} from './suggest-workspace-repositories-tool.js'

describe('suggestWorkspaceRepositoriesTool', () => {
  it('normalizes and deduplicates multi-repo suggestions while rejecting credentialed URLs', () => {
    const normalized = normalizeRepositorySuggestions({
      repositories: [
        {
          repositoryUrl: 'https://github.com/acme/web-app/',
          name: 'web-app',
          defaultBranch: 'develop',
          roleHint: 'frontend',
          reason: '前端工作仓库'
        },
        {
          repositoryUrl: 'git@github.com:acme/web-app.git',
          name: 'duplicate-web'
        },
        {
          repositoryUrl: 'git@gitlab.com:acme/api-server.git',
          defaultBranch: 'main',
          roleHint: 'backend',
          reason: '后端接口仓库'
        },
        {
          repositoryUrl: 'https://user:token@github.com/acme/secret.git'
        }
      ]
    })

    expect(normalized).toEqual([
      {
        repositoryUrl: 'https://github.com/acme/web-app',
        name: 'web-app',
        defaultBranch: 'develop',
        roleHint: 'frontend',
        reason: '前端工作仓库'
      },
      {
        repositoryUrl: 'ssh://git@gitlab.com/acme/api-server.git',
        name: 'api-server',
        defaultBranch: 'main',
        roleHint: 'backend',
        reason: '后端接口仓库'
      }
    ])
  })

  it('executes and records structured multi-repo receipts', async () => {
    const controller = new AbortController()
    const handle = createSuggestWorkspaceRepositoriesTool(controller.signal)
    const execute = handle.tools.suggest_workspace_repositories.execute
    expect(execute).toBeDefined()
    const result = await execute!(
      {
        repositories: [
          {
            repositoryUrl: 'https://github.com/fearlessfe/org-brain',
            roleHint: 'monorepo',
            reason: '日常开发工作仓库'
          },
          {
            repositoryUrl: 'https://github.com/fearlessfe/org-brain-docs',
            roleHint: 'docs',
            reason: '配套文档仓库'
          }
        ]
      },
      { agent: { toolCallId: 'call-1' } } as never
    )

    expect(result).toEqual({
      kind: 'workspace-repository-suggestions',
      repositories: [
        {
          repositoryUrl: 'https://github.com/fearlessfe/org-brain',
          name: 'org-brain',
          roleHint: 'monorepo',
          reason: '日常开发工作仓库'
        },
        {
          repositoryUrl: 'https://github.com/fearlessfe/org-brain-docs',
          name: 'org-brain-docs',
          roleHint: 'docs',
          reason: '配套文档仓库'
        }
      ]
    })
    expect(handle.executed).toHaveLength(1)
  })
})
