import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PAIRING_WORKSPACE_REPOSITORIES_METHOD = 'pairing.workspaceRepositories'

const path = () => z.string().min(1).max(4096)
const url = () => z.string().min(1).max(2048)
const preview = () =>
  z
    .object({
      path: path(),
      url: url().nullable(),
      clone: z.boolean(),
      branch: z.string().nullable()
    })
    .strict()

export const DesktopRepositoriesParamsSchema = lazyZodSchema(() =>
  z
    .object({
      expectedSubject: z.string().min(1).max(256),
      projectId: z.string().uuid(),
      projectName: z.string().trim().min(1).max(200),
      action: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('list') }).strict(),
        z.object({ kind: z.literal('local'), offset: z.number().int().nonnegative() }).strict(),
        z
          .object({
            kind: z.literal('browse'),
            path: path().optional(),
            offset: z.number().int().nonnegative()
          })
          .strict(),
        z.object({ kind: z.literal('inspect'), path: path() }).strict(),
        z.object({ kind: z.literal('resolve'), url: url() }).strict(),
        z
          .object({
            kind: z.literal('link'),
            selection: preview(),
            revision: z.number().int().positive()
          })
          .strict(),
        z
          .object({
            kind: z.literal('unlink'),
            repositoryId: z.string().uuid(),
            revision: z.number().int().positive()
          })
          .strict(),
        z
          .object({
            kind: z.literal('remove'),
            repositoryId: z.string().uuid(),
            revision: z.number().int().positive()
          })
          .strict()
      ])
    })
    .strict()
)

export const PairedRepositoriesParamsSchema = lazyZodSchema(() =>
  DesktopRepositoriesParamsSchema.extend({ apiOrigin: z.string().url().max(512) })
)
export type DesktopRepositoriesParams = z.infer<typeof DesktopRepositoriesParamsSchema>

export const PairedRepositoriesResultSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('error'),
      code: z.enum([
        'account',
        'unavailable',
        'invalid-url',
        'not-git',
        'ambiguous',
        'conflict',
        'clone',
        'access',
        'permission',
        'sync'
      ])
    }),
    z.object({
      kind: z.literal('list'),
      revision: z.number().int(),
      items: z
        .array(
          z.object({
            repositoryId: z.string().uuid(),
            name: z.string(),
            url: url().nullable(),
            path: path().nullable(),
            ready: z.boolean(),
            branch: z.string().nullable()
          })
        )
        .max(100)
    }),
    z.object({
      kind: z.literal('choices'),
      path: path().nullable(),
      parent: path().nullable(),
      git: z.boolean(),
      more: z.boolean(),
      directories: z.array(z.object({ path: path(), name: z.string() })).max(50)
    }),
    z.object({ kind: z.literal('preview'), selection: preview() }),
    z.object({ kind: z.literal('saved') })
  ])
)
export type PairedRepositoriesParams = z.infer<typeof PairedRepositoriesParamsSchema>
export type PairedRepositoriesResult = z.infer<typeof PairedRepositoriesResultSchema>
export type PairedRepoPreview = Extract<PairedRepositoriesResult, { kind: 'preview' }>['selection']
