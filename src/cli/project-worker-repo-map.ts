import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { z } from 'zod'
import type { ReadyLocalDispatchRepository } from '../shared/project-assistant-host/local-dispatch-executor-types'
import { fsError, readJournal, writeJournal } from './project-worker-journal'

async function isValidGitRepository(dir: string): Promise<boolean> {
  try {
    const result = await runProcess({
      program: 'git',
      args: ['rev-parse', '--is-inside-work-tree'],
      cwd: dir,
      timeoutMs: 30_000
    })
    return result.code === 0 && result.stdout.trim() === 'true'
  } catch {
    return false
  }
}

const RepoEntrySchema = z
  .object({
    cloudRepositoryId: z.string().uuid(),
    localPath: z.string().trim().min(1),
    hooksTrusted: z.boolean().optional()
  })
  .strict()

const RepoMapFileSchema = z
  .object({
    repositories: z.array(RepoEntrySchema).max(100)
  })
  .strict()

export type CliWorkerRepositoryMappingInput = {
  cloudRepositoryId: string
  localPath: string
  hooksTrusted?: boolean
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Parses `uuid=path[,uuid2=path2]` specs from `--repo` or `ORCA_PROJECT_WORKER_REPOS`. */
export function parseInlineRepoMappings(
  raw: string,
  baseDir: string
): CliWorkerRepositoryMappingInput[] {
  const trimmed = raw.trim()
  if (!trimmed) {
    return []
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    const parsed: unknown = JSON.parse(trimmed)
    const items = Array.isArray(parsed)
      ? z.array(RepoEntrySchema).max(100).parse(parsed)
      : RepoMapFileSchema.parse(parsed).repositories
    return items.map((item) => ({
      cloudRepositoryId: item.cloudRepositoryId,
      localPath: isAbsolute(item.localPath) ? item.localPath : resolve(baseDir, item.localPath),
      ...(item.hooksTrusted !== undefined ? { hooksTrusted: item.hooksTrusted } : {})
    }))
  }
  const results: CliWorkerRepositoryMappingInput[] = []
  for (const segment of trimmed
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const eqIndex = segment.indexOf('=')
    if (eqIndex <= 0 || eqIndex === segment.length - 1) {
      throw new Error(
        `Invalid repository mapping "${segment}". Expected <cloudRepositoryId>=<localPath>.`
      )
    }
    const cloudRepositoryId = segment.slice(0, eqIndex).trim()
    const rawPath = segment.slice(eqIndex + 1).trim()
    if (!UUID_RE.test(cloudRepositoryId)) {
      throw new Error(`Invalid cloud repository UUID "${cloudRepositoryId}" in repository mapping.`)
    }
    results.push({
      cloudRepositoryId,
      localPath: isAbsolute(rawPath) ? rawPath : resolve(baseDir, rawPath)
    })
  }
  return results
}

export async function readRepoMapFile(
  filePath: string,
  baseDir: string
): Promise<CliWorkerRepositoryMappingInput[]> {
  try {
    const content = await readFile(filePath, 'utf8')
    return parseInlineRepoMappings(content, baseDir)
  } catch (error) {
    if (fsError(error, 'ENOENT')) {
      return []
    }
    throw error
  }
}

export async function resolveCliWorkerRepositories(input: {
  root: string
  cwd: string
  explicitMappings?: readonly CliWorkerRepositoryMappingInput[]
  repoFlag?: string
  repoMapFile?: string
}): Promise<ReadyLocalDispatchRepository[]> {
  const persistedFile = join(input.root, 'repositories.json')
  const byId = new Map<string, CliWorkerRepositoryMappingInput>()

  const persisted = await readJournal(persistedFile, RepoMapFileSchema)
  for (const item of persisted?.repositories ?? []) {
    byId.set(item.cloudRepositoryId, item)
  }

  const envRaw = process.env.ORCA_PROJECT_WORKER_REPOS
  if (envRaw?.trim()) {
    for (const item of parseInlineRepoMappings(envRaw, input.cwd)) {
      byId.set(item.cloudRepositoryId, item)
    }
  }

  if (input.repoMapFile) {
    const resolvedMap = isAbsolute(input.repoMapFile)
      ? input.repoMapFile
      : resolve(input.cwd, input.repoMapFile)
    for (const item of await readRepoMapFile(resolvedMap, input.cwd)) {
      byId.set(item.cloudRepositoryId, item)
    }
  }

  if (input.repoFlag) {
    for (const item of parseInlineRepoMappings(input.repoFlag, input.cwd)) {
      byId.set(item.cloudRepositoryId, item)
    }
  }

  for (const item of input.explicitMappings ?? []) {
    byId.set(item.cloudRepositoryId, item)
  }

  const resolved: ReadyLocalDispatchRepository[] = []
  for (const item of byId.values()) {
    try {
      const realLocalPath = await realpath(item.localPath)
      const info = await stat(realLocalPath)
      if (!info.isDirectory() || !(await isValidGitRepository(realLocalPath))) {
        continue
      }
      resolved.push({
        cloudRepositoryId: item.cloudRepositoryId,
        localRepoId: realLocalPath,
        localPath: realLocalPath,
        hooksTrusted: item.hooksTrusted ?? false
      })
    } catch {
      // Skip missing, unreadable, or non-Git local paths rather than advertising unready repositories.
    }
  }

  if ((input.repoFlag || input.repoMapFile) && resolved.length > 0) {
    await writeJournal(
      persistedFile,
      {
        repositories: resolved.map((repo) => ({
          cloudRepositoryId: repo.cloudRepositoryId,
          localPath: repo.localPath,
          hooksTrusted: repo.hooksTrusted
        }))
      },
      true
    ).catch(() => {})
  }

  return resolved
}
