import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from './schema/lazy-zod-schema'
import { readNodeFileWithinLimit } from './file-content/node-bounded-file-reader'

export const MAX_REGISTERED_WORKER_IDS = 1024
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
  const entries: { workerId: string; mtimeMs: number }[] = []
  for (const directory of directories) {
    if (!directory.isDirectory() || !/^[a-f0-9]{64}$/.test(directory.name)) {
      continue
    }
    try {
      const path = workerRegistrationFile(join(root, directory.name))
      const file = await readNodeFileWithinLimit(path, 16 * 1024, { regularFileOnly: true })
      const entry = registration.safeParse(JSON.parse(file.buffer.toString('utf8')))
      if (entry.success) {
        entries.push({ workerId: entry.data.workerId, mtimeMs: file.stats.mtimeMs })
      }
    } catch {
      // Skip unreadable, oversized, or transiently replaced worker entries so active workers stay visible.
      continue
    }
  }
  entries.sort((left, right) => right.mtimeMs - left.mtimeMs)
  const seen = new Set<string>()
  for (const entry of entries) {
    seen.add(entry.workerId)
    if (seen.size >= MAX_REGISTERED_WORKER_IDS) {
      break
    }
  }
  return [...seen]
}
