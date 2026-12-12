import {
  copyFileSync,
  lstatSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { runProcessSync } from '@orca/process-host'

const PACKAGE = '@orca-cloud/project-assistant-contract'
// Outputs and build scratch space, not inputs.
const isNotMirrored = (name) =>
  name === 'dist' || name === 'node_modules' || name.startsWith('.dist-')

function entryType(path) {
  const stats = lstatSync(path, { throwIfNoEntry: false })
  if (!stats) {
    return 'missing'
  }
  if (stats.isDirectory()) {
    return 'directory'
  }
  return stats.isSymbolicLink() ? 'symlink' : 'file'
}

function isSameFile(left, right) {
  try {
    const [a, b] = [statSync(left, { bigint: true }), statSync(right, { bigint: true })]
    return a.ino !== 0n && a.ino === b.ino && a.dev === b.dev
  } catch {
    return false
  }
}

function install(source, target, type) {
  if (type === 'directory') {
    if (entryType(target) !== 'directory') {
      rmSync(target, { recursive: true, force: true })
    }
    mkdirSync(target, { recursive: true })
    return
  }
  if (entryType(target) === 'directory') {
    rmSync(target, { recursive: true, force: true })
  }
  if (type === 'symlink') {
    if (entryType(target) !== 'symlink' || readlinkSync(target) !== readlinkSync(source)) {
      rmSync(target, { force: true })
      symlinkSync(readlinkSync(source), target)
    }
    return
  }
  const staged = `${target}.${process.pid}.staged`
  rmSync(staged, { force: true })
  try {
    linkSync(source, staged)
  } catch {
    copyFileSync(source, staged)
  }
  // Renamed into place so a concurrent compiler never reads a partial file.
  renameSync(staged, target)
}

/** Makes `target` hold the working tree's files, sharing inodes where the filesystem allows. */
export function mirrorDirectory(source, target, root = true) {
  const skipped = (name) => root && isNotMirrored(name)
  install(source, target, 'directory')
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (skipped(entry.name)) {
      continue
    }
    const from = join(source, entry.name)
    const to = join(target, entry.name)
    if (entry.isDirectory()) {
      mirrorDirectory(from, to, false)
    } else if (entry.isSymbolicLink()) {
      if (entryType(to) !== 'symlink' || readlinkSync(to) !== readlinkSync(from)) {
        install(from, to, 'symlink')
      }
    } else if (!isSameFile(from, to)) {
      install(from, to, 'file')
    }
  }
  for (const name of readdirSync(target)) {
    if (!skipped(name) && entryType(join(source, name)) === 'missing') {
      rmSync(join(target, name), { recursive: true, force: true })
    }
  }
}

export function buildProjectAssistantContract(root = resolve(import.meta.dirname, '../..')) {
  const source = realpathSync(join(root, 'cloud/packages/project-assistant-contract'))
  const installed = dirname(realpathSync(join(root, 'node_modules', PACKAGE, 'package.json')))
  if (JSON.parse(readFileSync(join(installed, 'package.json'), 'utf8')).name !== PACKAGE) {
    throw new Error(`Refusing to mirror into ${installed}: not an installed copy of ${PACKAGE}`)
  }
  // pnpm installs the `file:` dependency as a hard-linked copy, and only there does the contract resolve its own
  // Zod 3 rather than desktop Zod 4. An editor that replaces a file breaks the link, leaving the copy on old sources.
  if (installed !== source) {
    mirrorDirectory(source, installed)
  }
  return runProcessSync({
    program: process.execPath,
    args: [
      resolve(root, 'node_modules/typescript/bin/tsc'),
      '-p',
      join(installed, 'tsconfig.build.json')
    ],
    cwd: root,
    stdio: 'inherit',
    timeoutMs: null
  })
}

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  process.exitCode = buildProjectAssistantContract().code ?? 1
}
