import { constants } from 'node:fs'
import { access, lstat, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

export const FolderLinkSchema = lazyZodSchema(() =>
  z
    .object({
      path: z.string().min(1).max(4096),
      device: z.string(),
      inode: z.string(),
      created: z.string()
    })
    .strict()
)

type FolderLink = z.infer<typeof FolderLinkSchema>

function within(root: string, path: string) {
  const child = relative(root, path)
  return !isAbsolute(child) && child !== '..' && !child.startsWith(`..${sep}`)
}

function visible(name: string) {
  return !name.startsWith('.') && !/[\p{Cc}]/u.test(name)
}

async function inspectDirectory(path: string, mobile: boolean, browsing = false) {
  if (!isAbsolute(path) || resolve(path) !== path || /[\p{Cc}]/u.test(path)) {
    throw new Error('Choose an absolute directory path.')
  }
  const home = await realpath(homedir())
  if (mobile && (!within(home, path) || !relative(home, path).split(sep).every(visible))) {
    throw new Error('Choose a visible directory under your home folder.')
  }
  const actual = await realpath(path)
  if (
    relative(path, actual) !== '' ||
    within(join(home, 'OrcaProjects'), actual) ||
    (!browsing && (within(actual, home) || dirname(actual) === actual))
  ) {
    throw new Error(
      'Choose a project directory outside OrcaProjects, not a link or a home directory.'
    )
  }
  const stat = await lstat(actual, { bigint: true })
  if (!stat.isDirectory() || stat.ino === 0n) {
    throw new Error('Choose an existing directory.')
  }
  await access(actual, constants.R_OK | constants.X_OK | (browsing ? 0 : constants.W_OK))
  return {
    path: actual,
    device: String(stat.dev),
    inode: String(stat.ino),
    created: String(stat.birthtimeNs)
  }
}

export async function validateMobileDirectory(path: string) {
  await inspectDirectory(path, true)
}

export function linkDirectory(path: string, mobile: boolean) {
  return inspectDirectory(path, mobile)
}

export async function isOriginalDirectory(link: FolderLink) {
  try {
    const current = await linkDirectory(link.path, false)
    return (
      link.device === current.device &&
      link.inode === current.inode &&
      link.created === current.created
    )
  } catch {
    return false
  }
}

export async function browseProjectDirectories({
  path,
  offset
}: {
  path?: string
  offset: number
}) {
  const home = await realpath(homedir())
  const current = (await inspectDirectory(path ?? home, true, true)).path
  const names = (await readdir(current, { withFileTypes: true }))
    .filter(
      (entry) =>
        entry.isDirectory() &&
        !entry.isSymbolicLink() &&
        visible(entry.name) &&
        !within(join(home, 'OrcaProjects'), join(current, entry.name))
    )
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b))
  return {
    status: 'listing' as const,
    path: current,
    parent: current === home ? null : dirname(current),
    directories: names
      .slice(offset, offset + 50)
      .map((name) => ({ name, path: join(current, name) })),
    more: offset + 50 < names.length
  }
}
