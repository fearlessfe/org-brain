import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Project, ProjectHostSetup } from '../../shared/project/project-types'
import type { Repo } from '../../shared/repository/repo-types'
import {
  applyProjectRecordUpdates,
  buildStandaloneProjectRecord
} from '../persistence/tracking-repos/project-record-mutations'
import {
  createWorkspaceLocalProjectSync,
  type ActiveWorkspaceAccount,
  type LocalProjectStoreAdapter
} from './workspace-local-project-sync'

const PROJECT_ID = '11111111-1111-4111-8111-111111111111'
const REPO_CLOUD_ID_1 = '22222222-2222-4222-8222-222222222222'
const REPO_CLOUD_ID_2 = '33333333-3333-4333-8333-333333333333'
const SUBJECT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const SUBJECT_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const ORIGIN_PROD = 'https://assistant.example.test'
const ORIGIN_STAGING = 'https://staging.example.test'

function makeRepo(
  id: string,
  name: string,
  kind: Repo['kind'] = 'git',
  extra?: Partial<Repo>
): Repo {
  return {
    id,
    path: path.join('/workspace', name),
    displayName: name,
    badgeColor: '#64748b',
    addedAt: 1,
    kind,
    ...extra
  }
}

function createInMemoryStoreAdapter(seed?: {
  projects?: Project[]
  repos?: Repo[]
  hostSetups?: ProjectHostSetup[]
  remoteUrls?: Record<string, string | null>
}): LocalProjectStoreAdapter & { remoteUrls: Record<string, string | null> } {
  const projects = [...(seed?.projects ?? [])]
  const repos = [...(seed?.repos ?? [])]
  const hostSetups = [...(seed?.hostSetups ?? [])]
  const remoteUrls = { ...seed?.remoteUrls }
  return {
    remoteUrls,
    getProjects: () => projects,
    getProject: (id) => projects.find((entry) => entry.id === id),
    createProject(args) {
      const created = buildStandaloneProjectRecord(projects, args)
      projects.push(created)
      return created
    },
    updateProject(id, updates) {
      const target = projects.find((entry) => entry.id === id)
      if (!target) {
        return null
      }
      applyProjectRecordUpdates(target, updates, () => {})
      return target
    },
    getRepos: () => repos,
    getRepo: (id) => repos.find((entry) => entry.id === id),
    getProjectHostSetups: () => hostSetups,
    async readRepoRemoteUrl(repo) {
      return repo.kind === 'folder' ? null : (remoteUrls[repo.id] ?? null)
    },
    async pathExists() {
      return true
    },
    async repoHasHooks(repo) {
      return Boolean(repo.hookSettings?.scripts.setup || repo.hookSettings?.scripts.archive)
    }
  }
}

describe('workspace local project sync', () => {
  let tempDir: string

  beforeEach(async () => {
    tempDir = await mkdtemp(path.join(tmpdir(), 'orca-local-sync-test-'))
  })

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true })
  })

  it('creates an isolated project without inheriting existing Project config and syncs catalog metadata on bound members', async () => {
    const repo1 = makeRepo('repo-1', 'acme-app')
    const existingProject: Project = {
      id: 'existing-proj',
      displayName: 'Acme App',
      badgeColor: '#64748b',
      isStandalone: true,
      members: [{ id: 'm-1', displayName: 'acme-app', kind: 'git', repoId: 'repo-1' }],
      config: {
        envVars: { PROD_ENV: 'secret' },
        secretDeclarations: [{ name: 'OPENAI_API_KEY', required: true }],
        mcpServers: { prodDb: { command: 'mcp-db' } }
      },
      sourceRepoIds: ['repo-1'],
      createdAt: 1,
      updatedAt: 1
    }
    const store = createInMemoryStoreAdapter({
      projects: [existingProject],
      repos: [repo1],
      remoteUrls: { 'repo-1': 'git@github.com:Acme/App.git' }
    })
    const sync = createWorkspaceLocalProjectSync({
      userDataPath: tempDir,
      store,
      getActiveAccount: async () => ({ apiOrigin: ORIGIN_PROD, subject: SUBJECT_A })
    })

    const state = await sync.syncProject({
      cloudProjectId: PROJECT_ID,
      cloudProjectName: 'Acme App',
      items: [
        {
          repositoryId: REPO_CLOUD_ID_1,
          repositoryUrl: 'https://github.com/acme/app.git',
          canonicalCloneKey: 'github.com/acme/app',
          name: 'App',
          defaultBranch: 'main',
          description: 'Primary app'
        }
      ]
    })

    expect(state.localProjectId).not.toBe('existing-proj')
    const created = store.getProject(state.localProjectId!)!
    expect(created.config).toEqual({})
    expect(created.members).toEqual([
      expect.objectContaining({
        repoId: 'repo-1',
        displayName: 'App',
        defaultBaseBranch: 'main',
        description: 'Primary app'
      })
    ])

    const localOnly = {
      id: 'local-only-docs',
      displayName: 'local-docs',
      kind: 'folder' as const,
      sourcePath: path.join('/workspace', 'docs'),
      description: 'Local notes'
    }
    store.updateProject(created.id, { members: [...(created.members ?? []), localOnly] })

    await sync.syncProject({
      cloudProjectId: PROJECT_ID,
      cloudProjectName: 'Acme App',
      items: [
        {
          repositoryId: REPO_CLOUD_ID_1,
          repositoryUrl: 'https://github.com/acme/app.git',
          canonicalCloneKey: 'github.com/acme/app',
          name: 'Acme Core',
          defaultBranch: 'develop',
          description: 'Updated description'
        }
      ]
    })
    const updatedMembers = store.getProject(created.id)!.members!
    expect(updatedMembers.find((m) => m.repoId === 'repo-1')).toEqual(
      expect.objectContaining({
        displayName: 'Acme Core',
        defaultBaseBranch: 'develop',
        description: 'Updated description'
      })
    )
    expect(updatedMembers.find((m) => m.id === 'local-only-docs')).toEqual(localOnly)

    await sync.syncProject({
      cloudProjectId: PROJECT_ID,
      cloudProjectName: 'Acme App',
      items: [
        {
          repositoryId: REPO_CLOUD_ID_1,
          repositoryUrl: 'https://github.com/acme/app.git',
          canonicalCloneKey: 'github.com/acme/app',
          name: 'Acme Core',
          description: ''
        }
      ]
    })
    const cleared = store.getProject(created.id)!.members!.find((m) => m.repoId === 'repo-1')!
    expect(cleared.defaultBaseBranch).toBeUndefined()
    expect(cleared.description).toBeUndefined()
    // Auto-matched cloud-managed repositories stay pending-confirmation until explicitly confirmed by the member.
    expect(
      await sync.getReadyRepositories({
        apiOrigin: ORIGIN_PROD,
        subject: SUBJECT_A,
        cloudProjectId: PROJECT_ID
      })
    ).toEqual([])
    const confirmedState = await sync.confirmRepository({
      cloudProjectId: PROJECT_ID,
      cloudRepositoryId: REPO_CLOUD_ID_1
    })
    expect(confirmedState.repositories[0]?.status).toBe('ready')
    expect(
      await sync.getReadyRepositories({
        apiOrigin: ORIGIN_PROD,
        subject: SUBJECT_A,
        cloudProjectId: PROJECT_ID
      })
    ).toEqual([
      {
        cloudRepositoryId: REPO_CLOUD_ID_1,
        localRepoId: 'repo-1',
        localPath: repo1.path,
        hooksTrusted: false,
        linkMode: 'cloud-managed'
      }
    ])

    await sync.trustRepositoryHooks({
      cloudProjectId: PROJECT_ID,
      cloudRepositoryId: REPO_CLOUD_ID_1,
      trusted: true
    })
    expect(
      await sync.getReadyRepositories({
        apiOrigin: ORIGIN_PROD,
        subject: SUBJECT_A,
        cloudProjectId: PROJECT_ID
      })
    ).toEqual([
      {
        cloudRepositoryId: REPO_CLOUD_ID_1,
        localRepoId: 'repo-1',
        localPath: repo1.path,
        hooksTrusted: true,
        linkMode: 'cloud-managed'
      }
    ])
  })

  it('previews trust transfer details and requires explicit confirmation to link an existing local project', async () => {
    const repo1 = makeRepo('repo-1', 'service', 'git', {
      hookSettings: { mode: 'override', scripts: { setup: 'pnpm install', archive: '' } }
    })
    const existingProject: Project = {
      id: 'existing-proj',
      displayName: 'My Local Project',
      badgeColor: '#64748b',
      isStandalone: true,
      members: [
        { id: 'm-1', displayName: 'service', kind: 'git', repoId: 'repo-1' },
        { id: 'm-2', displayName: 'local-docs', kind: 'folder', sourcePath: '/workspace/docs' }
      ],
      config: {
        envVars: { API_BASE: 'http://localhost' },
        secretDeclarations: [{ name: 'DB_PASSWORD' }],
        mcpServers: { postgres: true, disabledServer: false }
      },
      sourceRepoIds: ['repo-1'],
      createdAt: 1,
      updatedAt: 1
    }
    const store = createInMemoryStoreAdapter({
      projects: [existingProject],
      repos: [repo1],
      remoteUrls: { 'repo-1': 'https://github.com/acme/service.git' }
    })
    const sync = createWorkspaceLocalProjectSync({
      userDataPath: tempDir,
      store,
      getActiveAccount: async () => ({ apiOrigin: ORIGIN_PROD, subject: SUBJECT_A })
    })

    expect(await sync.previewExistingProjectLink({ localProjectId: 'existing-proj' })).toEqual({
      localProjectId: 'existing-proj',
      displayName: 'My Local Project',
      extraMemberNames: ['service', 'local-docs'],
      envVarNames: ['API_BASE'],
      secretNames: ['DB_PASSWORD'],
      mcpServerNames: ['postgres'],
      hookRepos: ['service']
    })

    await expect(
      sync.linkExistingProject({
        cloudProjectId: PROJECT_ID,
        localProjectId: 'existing-proj',
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: intentionally passes invalid runtime boolean to verify the confirmTrustTransfer runtime guard
        confirmTrustTransfer: false as never
      })
    ).rejects.toThrow(/confirmation/i)

    expect(
      (
        await sync.linkExistingProject({
          cloudProjectId: PROJECT_ID,
          localProjectId: 'existing-proj',
          confirmTrustTransfer: true
        })
      ).linkMode
    ).toBe('user-linked')

    const afterSync = await sync.syncProject({
      cloudProjectId: PROJECT_ID,
      cloudProjectName: 'Renamed On Cloud',
      items: [
        {
          repositoryId: REPO_CLOUD_ID_1,
          repositoryUrl: 'https://github.com/acme/service',
          canonicalCloneKey: 'github.com/acme/service',
          name: 'Service API',
          description: ''
        }
      ]
    })
    expect(afterSync.localProjectName).toBe('My Local Project')
    expect(
      store.getProject('existing-proj')?.members?.find((m) => m.id === 'm-1')?.displayName
    ).toBe('service')
    expect(afterSync.localOnlyMembers).toEqual([
      expect.objectContaining({ localMemberId: 'm-2', displayName: 'local-docs', kind: 'folder' })
    ])
  })

  it('flags remote-mismatch on URL change, supports folder bind/unbind, and isolates scopes across reloads', async () => {
    const repo1 = makeRepo('repo-1', 'app')
    const folderRepo = makeRepo('folder-1', 'notes-folder', 'folder')
    const store = createInMemoryStoreAdapter({
      repos: [repo1, folderRepo],
      remoteUrls: { 'repo-1': 'https://github.com/acme/app.git' }
    })
    let activeAccount: ActiveWorkspaceAccount | null = {
      apiOrigin: ORIGIN_PROD,
      subject: SUBJECT_A
    }
    const createInstance = () =>
      createWorkspaceLocalProjectSync({
        userDataPath: tempDir,
        store,
        getActiveAccount: async () => activeAccount
      })

    const sync1 = createInstance()
    const mobileItem = {
      repositoryId: REPO_CLOUD_ID_2,
      repositoryUrl: 'https://github.com/acme/mobile',
      canonicalCloneKey: 'github.com/acme/mobile',
      name: 'Mobile',
      description: ''
    }
    await sync1.syncProject({
      cloudProjectId: PROJECT_ID,
      cloudProjectName: 'Cloud Project',
      items: [
        {
          repositoryId: REPO_CLOUD_ID_1,
          repositoryUrl: 'https://github.com/acme/app',
          canonicalCloneKey: 'github.com/acme/app',
          name: 'App',
          description: ''
        },
        mobileItem
      ]
    })

    const afterUrlChange = await sync1.syncProject({
      cloudProjectId: PROJECT_ID,
      cloudProjectName: 'Cloud Project v2',
      items: [
        {
          repositoryId: REPO_CLOUD_ID_1,
          repositoryUrl: 'https://github.com/acme/app-v2',
          canonicalCloneKey: 'github.com/acme/app-v2',
          name: 'App v2',
          description: ''
        },
        mobileItem
      ]
    })
    expect(
      afterUrlChange.repositories.find((r) => r.cloudRepositoryId === REPO_CLOUD_ID_1)?.status
    ).toBe('remote-mismatch')
    expect(store.remoteUrls['repo-1']).toBe('https://github.com/acme/app.git')

    await sync1.bindRepository({
      cloudProjectId: PROJECT_ID,
      cloudRepositoryId: REPO_CLOUD_ID_2,
      localRepoId: 'folder-1'
    })
    expect(
      await sync1.getReadyRepositories({
        apiOrigin: ORIGIN_PROD,
        subject: SUBJECT_A,
        cloudProjectId: PROJECT_ID
      })
    ).toEqual([
      {
        cloudRepositoryId: REPO_CLOUD_ID_2,
        localRepoId: 'folder-1',
        localPath: folderRepo.path,
        hooksTrusted: false,
        linkMode: 'cloud-managed'
      }
    ])

    const afterUnbind = await sync1.unbindRepository({
      cloudProjectId: PROJECT_ID,
      cloudRepositoryId: REPO_CLOUD_ID_2
    })
    expect(
      afterUnbind.repositories.find((r) => r.cloudRepositoryId === REPO_CLOUD_ID_2)?.status
    ).toBe('unlinked')

    const sync2 = createInstance()
    expect((await sync2.getState({ cloudProjectId: PROJECT_ID })).localProjectId).toBe(
      afterUnbind.localProjectId
    )
    activeAccount = { apiOrigin: ORIGIN_PROD, subject: SUBJECT_B }
    expect((await sync2.getState({ cloudProjectId: PROJECT_ID })).localProjectId).toBeNull()
    activeAccount = { apiOrigin: ORIGIN_STAGING, subject: SUBJECT_A }
    expect((await sync2.getState({ cloudProjectId: PROJECT_ID })).localProjectId).toBeNull()
    activeAccount = null
    await expect(
      sync2.syncProject({ cloudProjectId: PROJECT_ID, cloudProjectName: 'X', items: [] })
    ).rejects.toThrow(/sign in/i)
  })

  it('treats a legacy cloud-managed binding persisted without confirmedByUser as pending until confirmed', async () => {
    const repo1 = makeRepo('repo-1', 'app')
    const store = createInMemoryStoreAdapter({
      repos: [repo1],
      remoteUrls: { 'repo-1': 'https://github.com/acme/app.git' }
    })
    const account = { apiOrigin: ORIGIN_PROD, subject: SUBJECT_A }
    const sync = createWorkspaceLocalProjectSync({
      userDataPath: tempDir,
      store,
      getActiveAccount: async () => account
    })
    await sync.syncProject({
      cloudProjectId: PROJECT_ID,
      cloudProjectName: 'Cloud Project',
      items: [
        {
          repositoryId: REPO_CLOUD_ID_1,
          repositoryUrl: 'https://github.com/acme/app',
          canonicalCloneKey: 'github.com/acme/app',
          name: 'App',
          description: ''
        }
      ]
    })

    // Bindings persisted before confirmedByUser existed carry no flag; simulate that upgrade state.
    const persistedPath = path.join(tempDir, 'project-assistant', 'local-project-sync.json')
    const legacy: {
      projects: Record<string, { repositories: Record<string, { confirmedByUser?: boolean }> }>
    } = JSON.parse(await readFile(persistedPath, 'utf8'))
    for (const binding of Object.values(legacy.projects)) {
      for (const repoBinding of Object.values(binding.repositories)) {
        delete repoBinding.confirmedByUser
      }
    }
    await writeFile(persistedPath, JSON.stringify(legacy, null, 2))

    const reloaded = createWorkspaceLocalProjectSync({
      userDataPath: tempDir,
      store,
      getActiveAccount: async () => account
    })
    const state = await reloaded.getState({ cloudProjectId: PROJECT_ID })
    expect(state.repositories.find((r) => r.cloudRepositoryId === REPO_CLOUD_ID_1)?.status).toBe(
      'pending-confirmation'
    )
    expect(
      await reloaded.getReadyRepositories({
        apiOrigin: ORIGIN_PROD,
        subject: SUBJECT_A,
        cloudProjectId: PROJECT_ID
      })
    ).toEqual([])

    await reloaded.confirmRepository({
      cloudProjectId: PROJECT_ID,
      cloudRepositoryId: REPO_CLOUD_ID_1
    })
    const confirmed = await reloaded.getState({ cloudProjectId: PROJECT_ID })
    expect(
      confirmed.repositories.find((r) => r.cloudRepositoryId === REPO_CLOUD_ID_1)?.status
    ).toBe('ready')
    expect(
      await reloaded.getReadyRepositories({
        apiOrigin: ORIGIN_PROD,
        subject: SUBJECT_A,
        cloudProjectId: PROJECT_ID
      })
    ).toEqual([
      {
        cloudRepositoryId: REPO_CLOUD_ID_1,
        localRepoId: 'repo-1',
        localPath: repo1.path,
        hooksTrusted: false,
        linkMode: 'cloud-managed'
      }
    ])
  })
})
