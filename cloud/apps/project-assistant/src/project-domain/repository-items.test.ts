import { randomUUID } from 'node:crypto'
import type {
  WorkspaceRepositoryItem,
  WorkspaceRepositoryItemInput
} from '@orca-cloud/project-assistant-contract'
import { describe, expect, it } from 'vitest'
import { DomainError } from './domain-error.js'
import {
  normalizeRepositoryItems,
  reconcileRepositoryUrlsIntoItems
} from './repository-items.js'

const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

function expectInvalidInput(run: () => unknown) {
  let caught: unknown
  try {
    run()
  } catch (error) {
    caught = error
  }
  expect(caught).toBeInstanceOf(DomainError)
  expect((caught as DomainError).detail.code).toBe('invalid-input')
}

describe('normalizeRepositoryItems', () => {
  it('recomputes canonicalCloneKey on the server, derives omitted names, and ignores untrusted keys', () => {
    const untrusted = {
      repositoryUrl: 'https://GitHub.com/Acme/Mobile-App.git',
      canonicalCloneKey: 'forged/key',
      description: '  iOS and Android client  ',
      defaultBranch: 'main',
      roleHint: 'mobile'
    } as WorkspaceRepositoryItemInput

    const result = normalizeRepositoryItems(
      [
        untrusted,
        {
          repositoryUrl: 'ssh://git@git.example.org:22/Team/Core-Api.git',
          name: '  Core API  ',
          description: ''
        }
      ],
      []
    )

    expect(result).toEqual([
      {
        repositoryId: expect.stringMatching(uuidV4Pattern),
        repositoryUrl: 'https://GitHub.com/Acme/Mobile-App.git',
        canonicalCloneKey: 'github.com/acme/mobile-app',
        name: 'Mobile-App',
        description: 'iOS and Android client',
        defaultBranch: 'main',
        roleHint: 'mobile'
      },
      {
        repositoryId: expect.stringMatching(uuidV4Pattern),
        repositoryUrl: 'ssh://git@git.example.org:22/Team/Core-Api.git',
        canonicalCloneKey: 'git.example.org/Team/Core-Api',
        name: 'Core API',
        description: ''
      }
    ])
    expect(result[0]!.repositoryId).not.toBe(result[1]!.repositoryId)
  })

  it('preserves existing repositoryId on URL change and assigns fresh IDs for new or unknown items', () => {
    const existingId = randomUUID()
    const foreignId = randomUUID()
    const existing: WorkspaceRepositoryItem[] = [
      {
        repositoryId: existingId,
        repositoryUrl: 'https://github.com/acme/old-repo.git',
        canonicalCloneKey: 'github.com/acme/old-repo',
        name: 'Old Repo',
        description: 'Core service'
      }
    ]

    const result = normalizeRepositoryItems(
      [
        {
          repositoryId: existingId,
          repositoryUrl: 'https://github.com/acme/renamed-repo.git',
          name: 'Renamed Repo',
          description: 'Moved repository'
        },
        {
          repositoryId: foreignId,
          repositoryUrl: 'https://github.com/acme/old-repo.git',
          description: 'Re-added under new identity'
        }
      ],
      existing
    )

    expect(result).toEqual([
      {
        repositoryId: existingId,
        repositoryUrl: 'https://github.com/acme/renamed-repo.git',
        canonicalCloneKey: 'github.com/acme/renamed-repo',
        name: 'Renamed Repo',
        description: 'Moved repository'
      },
      {
        repositoryId: expect.stringMatching(uuidV4Pattern),
        repositoryUrl: 'https://github.com/acme/old-repo.git',
        canonicalCloneKey: 'github.com/acme/old-repo',
        name: 'old-repo',
        description: 'Re-added under new identity'
      }
    ])
    expect(result[1]!.repositoryId).not.toBe(foreignId)
    expect(result[1]!.repositoryId).not.toBe(existingId)
  })

  it('rejects duplicate canonicalCloneKey or duplicate repositoryId within a project', () => {
    const sharedId = randomUUID()
    const existing: WorkspaceRepositoryItem[] = [
      {
        repositoryId: sharedId,
        repositoryUrl: 'https://github.com/acme/web.git',
        canonicalCloneKey: 'github.com/acme/web',
        name: 'web',
        description: ''
      }
    ]

    expectInvalidInput(() =>
      normalizeRepositoryItems(
        [
          { repositoryUrl: 'https://github.com/Acme/Web.git', description: '' },
          { repositoryUrl: 'ssh://git@github.com/acme/web', description: '' }
        ],
        []
      )
    )

      expectInvalidInput(() =>
        normalizeRepositoryItems(
          [
            {
              repositoryId: sharedId,
              repositoryUrl: 'https://github.com/acme/web.git',
              description: ''
            },
            {
              repositoryId: sharedId,
              repositoryUrl: 'https://github.com/acme/api.git',
              description: ''
            }
          ],
          existing
        )
      )
    })

    it('reconciles flat URL arrays into repository_items preserving existing IDs and metadata while deduplicating canonical keys', () => {
      const mobileId = randomUUID()
      const existing: WorkspaceRepositoryItem[] = [
        {
          repositoryId: mobileId,
          repositoryUrl: 'https://github.com/acme/mobile.git',
          canonicalCloneKey: 'github.com/acme/mobile',
          name: 'Mobile Client',
          description: 'Primary app',
          defaultBranch: 'main',
          roleHint: 'mobile'
        }
      ]
      const reconciled = reconcileRepositoryUrlsIntoItems(
        [
          'ssh://git@github.com/acme/mobile.git',
          'https://github.com/Acme/Mobile',
          'https://git.example.org/Team/Docs.git'
        ],
        existing
      )
      expect(reconciled).toHaveLength(2)
      expect(reconciled[0]).toEqual({
        repositoryId: mobileId,
        repositoryUrl: 'ssh://git@github.com/acme/mobile.git',
        canonicalCloneKey: 'github.com/acme/mobile',
        name: 'Mobile Client',
        description: 'Primary app',
        defaultBranch: 'main',
        roleHint: 'mobile'
      })
      expect(reconciled[1]).toMatchObject({
        repositoryId: expect.stringMatching(uuidV4Pattern),
        repositoryUrl: 'https://git.example.org/Team/Docs.git',
        canonicalCloneKey: 'git.example.org/Team/Docs',
        name: 'Docs',
        description: ''
      })
    })
  })
