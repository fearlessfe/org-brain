import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, opendir, realpath, rename, rm } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { fsError } from './project-worker-journal'
import type { PiTool } from './project-pi-runtime'

const limit = 256 * 1024
const pathField = { type: 'string', maxLength: 2048 }
export function piParameters(
  properties: Record<string, unknown>,
  required = Object.keys(properties)
) {
  return { type: 'object', properties, required, additionalProperties: false }
}

export function containsDirectory(parent: string, child: string) {
  const path = relative(parent, child)
  return path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path)
}
export function piFileTools(root: string): PiTool[] {
  async function target(path: string) {
    const parts = path.split('/')
    if (
      parts.some(
        (part) =>
          !part ||
          /^[. ]|[. ]$|[<>:"\\|?*~\p{Cc}]/u.test(part) ||
          /^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)
      )
    ) {
      throw new Error('Use a relative, non-hidden workspace path.')
    }
    const file = join(root, ...parts)
    if ((await realpath(dirname(file))) !== dirname(file)) {
      throw new Error('Linked directory')
    }
    return file
  }
  const pathArg = z.object({ path: z.string().min(1).max(2048) }).strict()
  return [
    {
      name: 'list_files',
      description: 'List up to 500 visible workspace entries. Use "." for the task root.',
      parameters: piParameters({ path: pathField }),
      async call(args) {
        const { path } = pathArg.parse(args)
        const dir = path === '.' ? root : await target(path)
        if ((await realpath(dir)) !== dir) {
          throw new Error('Linked directory')
        }
        const entries: string[] = []
        for await (const entry of await opendir(dir)) {
          if (!entry.name.startsWith('.') && (entry.isFile() || entry.isDirectory())) {
            entries.push(entry.name + (entry.isDirectory() ? '/' : ''))
            if (entries.length === 500) {
              break
            }
          }
        }
        return JSON.stringify(entries)
      }
    },
    {
      name: 'read_file',
      description: 'Read a workspace text file (up to 256 KiB).',
      parameters: piParameters({ path: pathField }),
      async call(args) {
        const file = await target(pathArg.parse(args).path)
        if (!(await lstat(file)).isFile()) {
          throw new Error('Expected a regular file')
        }
        const handle = await open(
          file,
          constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
        )
        try {
          const stat = await handle.stat()
          if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit) {
            throw new Error('Unsupported workspace file')
          }
          const buffer = Buffer.alloc(limit + 1)
          let bytesRead = 0
          while (bytesRead < buffer.length) {
            const chunk = await handle.read(buffer, bytesRead, buffer.length - bytesRead)
            if (!chunk.bytesRead) {
              break
            }
            bytesRead += chunk.bytesRead
          }
          if (bytesRead > limit) {
            throw new Error('File too large')
          }
          return buffer.toString('utf8', 0, bytesRead)
        } finally {
          await handle.close()
        }
      }
    },
    {
      name: 'write_file',
      description: 'Create or replace a workspace text file in an existing directory.',
      parameters: piParameters({ path: pathField, text: { type: 'string', maxLength: limit } }),
      async call(args) {
        const { path, text } = pathArg.extend({ text: z.string().max(limit) }).parse(args)
        if (Buffer.byteLength(text) > limit) {
          throw new Error('File too large')
        }
        const file = await target(path)
        const previous = await lstat(file).catch((error) => {
          if (!fsError(error, 'ENOENT')) {
            throw error
          }
          return null
        })
        if (previous && (!previous.isFile() || previous.nlink !== 1)) {
          throw new Error('Unsupported workspace file')
        }
        const temporary = join(dirname(file), `.orca-${randomUUID()}`)
        const handle = await open(temporary, 'wx', previous ? previous.mode & 0o777 : 0o600)
        try {
          try {
            await handle.writeFile(text)
          } finally {
            await handle.close()
          }
          await rename(temporary, file)
          return 'Saved'
        } finally {
          await rm(temporary, { force: true })
        }
      }
    }
  ]
}
