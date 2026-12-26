import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { ensureProjectFolder, manageProjectFolder } from '../main/project-assistant/project-folder'
import { prepareCliDispatchWorkspace } from './project-worker-dispatch-lifecycle'
import {
  buildInitialCliDispatchRecord,
  cleanupEphemeralArtifacts,
  CliDispatchRecordSchema,
  defaultRunGit
} from './project-worker-dispatch-record'

it('keeps project files across dispatch cleanup and refuses redirected project folders', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-project-home-'))
  vi.stubEnv(process.platform === 'win32' ? 'USERPROFILE' : 'HOME', home)
  try {
    const projectId = '11111111-1111-4111-8111-111111111111'
    const hostId = '22222222-2222-4222-8222-222222222222'
    const startInput = {
      dispatchId: 'dispatch',
      attemptId: 'attempt',
      externalDispatchKey: 'key',
      action: 'modify',
      executionPolicy: 'workspace-write',
      agent: 'codex',
      localRepoId: null,
      projectFolder: { projectId, scope: hostId },
      hooksTrusted: false,
      worktreeName: 'unused',
      branchName: null,
      taskTitle: 'Write',
      taskPrompt: 'Write'
    } as const
    const input = {
      runGit: defaultRunGit,
      dispatchesDir: join(home, 'dispatches'),
      worktreesDir: join(home, 'worktrees'),
      nativeDispatchId: 'first',
      startInput
    }
    const first = await prepareCliDispatchWorkspace(input)
    expect(first.worktreePath).toBe(join(home, 'OrcaProjects', hostId, projectId))
    await writeFile(join(first.worktreePath, 'notes'), 'saved')
    const record = CliDispatchRecordSchema.parse(
      buildInitialCliDispatchRecord({ ...input, ...first })
    )
    expect(await cleanupEphemeralArtifacts(defaultRunGit, record)).toBe(true)
    const named = await ensureProjectFolder({
      ...startInput.projectFolder,
      projectName: '客户 资料'
    })
    expect(named).toBe(join(home, 'OrcaProjects', hostId, '客户 资料'))
    const duplicate = await ensureProjectFolder({
      scope: hostId,
      projectId: '44444444-4444-4444-8444-444444444444',
      projectName: '客户 资料'
    })
    expect(duplicate).toBe(join(home, 'OrcaProjects', hostId, '客户 资料 (2)'))
    const renamed = await ensureProjectFolder({
      ...startInput.projectFolder,
      projectName: '../客户:合同'
    })
    expect(renamed).toBe(join(home, 'OrcaProjects', hostId, '-客户-合同'))
    const next = await prepareCliDispatchWorkspace({ ...input, nativeDispatchId: 'second' })
    expect(await readFile(join(next.worktreePath, 'notes'), 'utf8')).toBe('saved')
    const project = { ...startInput.projectFolder, projectName: '../客户:合同' }
    const existing = join(await realpath(home), 'existing')
    await mkdir(existing)
    await writeFile(join(existing, 'notes'), 'original')
    await manageProjectFolder(project, { expectedPath: renamed, path: existing }, true)
    const linked = await prepareCliDispatchWorkspace({ ...input, nativeDispatchId: 'linked' })
    expect(linked.worktreePath).toBe(existing)
    await cleanupEphemeralArtifacts(
      defaultRunGit,
      buildInitialCliDispatchRecord({ ...input, ...linked })
    )
    expect(await readFile(join(existing, 'notes'), 'utf8')).toBe('original')
    await rename(existing, `${existing}-moved`)
    await mkdir(existing)
    await expect(prepareCliDispatchWorkspace(input)).rejects.toThrow('unavailable')
    await manageProjectFolder(project, { expectedPath: existing, path: null }, true)
    expect(
      await readFile(join((await prepareCliDispatchWorkspace(input)).worktreePath, 'notes'), 'utf8')
    ).toBe('saved')
    const otherId = '33333333-3333-4333-8333-333333333333'
    await symlink(next.worktreePath, join(home, 'OrcaProjects', hostId, otherId), 'junction')
    await expect(
      prepareCliDispatchWorkspace({
        ...input,
        startInput: { ...startInput, projectFolder: { projectId: otherId, scope: hostId } }
      })
    ).rejects.toThrow('directories')
  } finally {
    vi.unstubAllEnvs()
    await rm(home, { recursive: true, force: true })
  }
})
