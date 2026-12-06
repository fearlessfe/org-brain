import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import { readNodeFileWithinLimit } from './file-content/node-bounded-file-reader'

export const workerRegistrationsPath = (profile: string) => join(profile, 'project-workers')
export const workerRegistrationFile = (directory: string) => join(directory, 'host.json')

const registration = lazyZodSchema(() =>
  z.object({ hostId: z.string().uuid(), workerId: z.string().uuid() })
)

export async function listRegisteredWorkerIds(profile: string): Promise<string[]> {
  const root = workerRegistrationsPath(profile)
  const directories = await readdir(root, { withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return []
    }
    throw error
  })
  const ids: string[] = []
  for (const directory of directories) {
    if (!directory.isDirectory() || !/^[a-f0-9]{64}$/.test(directory.name)) {
      continue
    }
    try {
      const path = workerRegistrationFile(join(root, directory.name))
      const file = await readNodeFileWithinLimit(path, 16 * 1024, { regularFileOnly: true })
      const entry = registration.safeParse(JSON.parse(file.buffer.toString('utf8')))
      if (entry.success) {
        ids.push(entry.data.workerId)
      }
    } catch (error) {
      if (
        error instanceof SyntaxError ||
        (error instanceof Error && 'code' in error && error.code === 'ENOENT')
      ) {
        continue
      }
      throw new Error('Could not read project worker registrations.')
    }
  }
  return ids
}
