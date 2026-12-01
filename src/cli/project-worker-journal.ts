import { createHash, randomUUID } from 'node:crypto'
import { link, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ReworkStartSchema,
  GitDeliverySchema,
  type ReworkStart,
  type GitDelivery
} from '../main/project-assistant/project-execution-contract-bridge'
import { z } from 'zod'
import { getDefaultUserDataPath } from './runtime/profile/metadata'

export const hostConnection = z.object({
  hostId: z.string().uuid(),
  endpoint: z.string().url(),
  token: z.string().regex(/^[a-f0-9]{64}$/)
})
export const workerConnection = hostConnection.extend({ workerId: z.string().uuid() })
export const jobSchema = z.object({
  runId: z.string().uuid(),
  agent: z.enum(['codex', 'claude', 'kimi']),
  start: z.custom<ReworkStart>((value) => ReworkStartSchema.safeParse(value).success).optional(),
  supportsGitDelivery: z.literal(true).optional(),
  supportsDeliverySnapshot: z.literal(true).optional(),
  contextToken: z.string().regex(/^[a-f0-9]{64}$/)
})
export const deliverableSchema = z
  .object({
    artifact: z.string().trim().min(1).max(4000),
    evidence: z.string().trim().min(1).max(4000)
  })
  .strict()
export const receiptSchema = z.discriminatedUnion('kind', [
  deliverableSchema.extend({
    kind: z.literal('complete'),
    gitDelivery: z
      .custom<GitDelivery>((value) => GitDeliverySchema.safeParse(value).success)
      .optional()
  }),
  z.object({ kind: z.literal('fail'), evidence: z.string().min(1).max(4000) })
])
export const supervisorInput = z.object({
  cwd: z.string(),
  journal: z.string(),
  endpoint: z.string().url(),
  job: jobSchema
})
export const workerDirectory = (cwd: string) =>
  join(getDefaultUserDataPath(), 'project-workers', createHash('sha256').update(cwd).digest('hex'))
export function fsError(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code
}
export async function readJournal<T>(file: string, schema: z.ZodType<T>) {
  try {
    return schema.parse(JSON.parse(await readFile(file, 'utf8')))
  } catch (error) {
    if (fsError(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}
export async function writeJournal(file: string, value: unknown, replace: boolean) {
  const temp = `${file}.${randomUUID()}`
  try {
    await writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    await (replace ? rename(temp, file) : link(temp, file))
    return true
  } catch (error) {
    if (!replace && fsError(error, 'EEXIST')) {
      return false
    }
    throw error
  } finally {
    await rm(temp, { force: true })
  }
}
export async function journalDirectory(path: string) {
  await mkdir(path, { mode: 0o700, recursive: true })
}
export async function journalTime(path: string) {
  try {
    return (await stat(path)).mtimeMs
  } catch (error) {
    if (fsError(error, 'ENOENT')) {
      return null
    }
    throw error
  }
}
