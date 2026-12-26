import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { z } from 'zod'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'

export function desktopFolderScope(account: { apiOrigin: string; subject: string }) {
  const key = JSON.stringify([new URL(account.apiOrigin).origin, account.subject])
  return createHash('sha256').update(key).digest('hex').slice(0, 16)
}

function folderName(raw: string) {
  const cleaned = raw
    .normalize('NFC')
    .trim()
    .replaceAll(/[<>:"/\\|?*\p{Cc}]/gu, '-')
  let name = ''
  for (const char of cleaned) {
    if (Buffer.byteLength(name + char) > 200) {
      break
    }
    name += char
  }
  name = name.replace(/^[.\s]+|[.\s]+$/gu, '') || 'Project'
  if (
    /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(\.|$)/i.test(name) ||
    z.string().uuid().safeParse(name).success
  ) {
    return `_${name}`
  }
  return name
}

function hasCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}

async function inspect(path: string) {
  try {
    return await lstat(path, { bigint: true })
  } catch (error) {
    if (hasCode(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}

async function ensureDirectory(path: string) {
  try {
    await mkdir(path, { mode: 0o700 })
  } catch (error) {
    if (!hasCode(error, 'EEXIST')) {
      throw error
    }
  }
  if (!(await inspect(path))?.isDirectory()) {
    throw new Error('Project folders must be directories, not links.')
  }
}

type Binding = { base: string; name: string; inode: string; previous?: string }

async function readBinding(file: string): Promise<Binding | null> {
  const stat = await inspect(file)
  if (!stat) {
    return null
  }
  if (!stat.isFile() || stat.size > 2048) {
    throw new Error('Invalid project folder binding.')
  }
  const binding = z
    .object({
      base: z.string(),
      name: z.string(),
      inode: z.string(),
      previous: z.string().optional()
    })
    .parse(JSON.parse(await readFile(file, 'utf8')))
  if (
    (binding.previous !== undefined &&
      (!binding.previous ||
        /^[.]/.test(binding.previous) ||
        /[\\/:\p{Cc}]/u.test(binding.previous))) ||
    folderName(binding.base) !== binding.base ||
    !(
      binding.name === binding.base ||
      (binding.name.startsWith(binding.base) &&
        /^ \([0-9]+\)$/.test(binding.name.slice(binding.base.length)))
    )
  ) {
    throw new Error('Invalid project folder name.')
  }
  return binding
}

async function saveBinding(file: string, binding: Binding) {
  const temp = `${file}.${randomUUID()}.tmp`
  await writeFile(temp, JSON.stringify(binding), { mode: 0o600, flag: 'wx' })
  await rename(temp, file)
}

async function resolveFolder(root: string, file: string, projectId: string, projectName?: string) {
  const binding = await readBinding(file)
  let currentName = binding?.name ?? projectId
  let current = join(root, currentName)
  if (!binding) {
    await ensureDirectory(current)
  }
  let existing = await inspect(current)
  // Recover a move interrupted between publishing the binding and renaming the directory.
  if (binding?.previous && existing?.ino.toString() !== binding.inode) {
    currentName = binding.previous
    current = join(root, currentName)
    existing = await inspect(current)
  }
  if (!existing?.isDirectory() || (binding && existing.ino.toString() !== binding.inode)) {
    throw new Error('Project folders must be the original directories, not links or replacements.')
  }
  const base = projectName ? folderName(projectName) : binding?.base
  if (!base || (binding?.base === base && binding.name === currentName)) {
    return current
  }
  let name = base
  for (let n = 2; ; n++) {
    const occupied = await inspect(join(root, name))
    if (
      !occupied ||
      (existing.ino !== 0n && occupied.dev === existing.dev && occupied.ino === existing.ino)
    ) {
      break
    }
    name = `${base} (${n})`
  }
  const target = join(root, name)
  const next = { base, name, inode: existing.ino.toString() }
  await saveBinding(file, { ...next, previous: currentName })
  if (target !== current) {
    await rename(current, target)
  }
  await saveBinding(file, next)
  return target
}

export async function ensureProjectFolder(folder: {
  projectId: string
  scope: string
  projectName?: string
}) {
  const projectId = z.string().uuid().parse(folder.projectId)
  const scope = z.union([z.string().regex(/^[a-f0-9]{16}$/), z.string().uuid()]).parse(folder.scope)
  const parent = join(homedir(), 'OrcaProjects')
  const root = join(parent, scope)
  const index = join(root, '.orca-folders')
  for (const path of [parent, root, index]) {
    await ensureDirectory(path)
  }
  return withFileTransactionLock(join(index, 'catalog'), () =>
    resolveFolder(root, join(index, projectId), projectId, folder.projectName)
  )
}
