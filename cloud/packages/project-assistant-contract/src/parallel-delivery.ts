import { z } from 'zod'

export const VerificationAgentSchema = z.enum(['codex', 'claude'])

const section = z
  .object({
    agent: VerificationAgentSchema,
    dependsOn: z.array(z.number().int().nonnegative()).max(5)
  })
  .strict()

// Section indices are the positions in the frozen list of acceptance criteria.
export const ParallelPlanSchema = z
  .object({
    sections: z
      .array(section)
      .min(2)
      .max(6)
      .refine(
        (sections) =>
          sections.every(
            ({ dependsOn }, i) =>
              dependsOn.every((n) => n < i) && new Set(dependsOn).size === dependsOn.length
          ) && new Set(sections.filter((s) => !s.dependsOn.length).map((s) => s.agent)).size === 2
      ),
    retryOf: z.string().uuid().optional()
  })
  .strict()
export type ParallelPlan = z.infer<typeof ParallelPlanSchema>

export const ParallelProgressSchema = z
  .array(
    z.discriminatedUnion('state', [
      z.object({ state: z.literal('waiting') }).strict(),
      z.object({ state: z.literal('running'), startedAt: z.string().datetime() }).strict(),
      z
        .object({
          state: z.literal('failed'),
          startedAt: z.string().datetime(),
          reason: z.string().min(1).max(200)
        })
        .strict(),
      z
        .object({
          state: z.literal('done'),
          startedAt: z.string().datetime(),
          finishedAt: z.string().datetime(),
          text: z
            .string()
            .trim()
            .min(1)
            .max(1800)
            .refine((text) => !text.includes('\0'))
        })
        .strict()
    ])
  )
  .min(2)
  .max(6)
export type ParallelProgress = z.infer<typeof ParallelProgressSchema>
export const ParallelJobSchema = z
  .object({
    plan: ParallelPlanSchema,
    progress: ParallelProgressSchema
  })
  .strict()
export type ParallelJob = z.infer<typeof ParallelJobSchema>

export function sectionLimit(count: number) {
  return Math.floor(3600 / count)
}

export function parallelDocument(plan: ParallelPlan, progress: ParallelProgress) {
  return plan.sections
    .map(({ agent }, i) => {
      const result = progress[i]
      if (result?.state !== 'done') throw new Error('Incomplete parallel delivery')
      return `## ${i + 1} · ${agent}\n\n${result.text}`
    })
    .join('\n\n')
}
