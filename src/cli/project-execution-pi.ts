import { realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { z } from 'zod'
import {
  DeliveryReviewUrlSchema,
  type GitDelivery
} from '../main/project-assistant/project-execution-contract-bridge'
import {
  callExecutionContext,
  type prepareExecutionTask,
  type TaskConnection
} from './project-execution-agent'
import {
  ExecutionCheckoutError,
  matchesGitDelivery,
  readGitDelivery
} from './project-execution-git'
import { containsDirectory, piFileTools, piParameters } from './project-pi-files'
import { loadProjectPi, type PiTool } from './project-pi-runtime'
import type { supervisorInput } from './project-worker-journal'
import {
  deliverableSchema,
  readJournal,
  receiptSchema,
  writeJournal
} from './project-worker-journal'
import { getDefaultUserDataPath } from './runtime/profile/metadata'

const locator = z.object({ rootRun: z.string().uuid() })
const reportSchema = deliverableSchema.extend({ reviewUrl: z.string().optional() }).strict()
const resumeError =
  'The original Pi session or delivered worktree has changed. Restore the delivery or start a fresh run.'

export async function runProjectPi(
  input: z.infer<typeof supervisorInput>,
  task: Awaited<ReturnType<typeof prepareExecutionTask>>,
  connection: TaskConnection,
  baseSha: string | undefined,
  priorDelivery?: GitDelivery
) {
  const { journal, job } = input
  if (job.room) {
    throw new Error('Pi requires a plan job')
  }
  const { taskId, planId, version, piParent, rework } = task.context
  if (!taskId || !planId) {
    throw new ExecutionCheckoutError('The task service must supply a Pi task identity.')
  }
  const cwd = await realpath(task.cwd)
  const profile = await realpath(getDefaultUserDataPath())
  if (
    containsDirectory(cwd, profile) ||
    (containsDirectory(profile, cwd) &&
      !containsDirectory(join(profile, 'project-checkouts', 'worktrees'), cwd))
  ) {
    throw new ExecutionCheckoutError(
      'Pair a task folder separate from the worker profile and Pi installation.'
    )
  }

  const { runtime, selection } = await loadProjectPi(cwd)
  let rootRun = job.runId
  if (piParent) {
    if (
      job.start?.kind !== 'worktree' ||
      piParent.runId !== job.start.runId ||
      !rework ||
      piParent.submission !== rework.submission ||
      !priorDelivery ||
      !(await matchesGitDelivery(priorDelivery))
    ) {
      throw new ExecutionCheckoutError(resumeError)
    }
    const saved = await readJournal(
      join(dirname(journal), piParent.runId, 'pi-session.json'),
      locator
    )
    if (!saved) {
      throw new ExecutionCheckoutError(resumeError)
    }
    rootRun = saved.rootRun
  }
  const database = join(dirname(journal), rootRun, 'pi.sqlite')
  if (piParent && !(await stat(database)).isFile()) {
    throw new ExecutionCheckoutError(resumeError)
  }
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(database)
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS orca_runs (
      run TEXT PRIMARY KEY, plan TEXT NOT NULL, task TEXT NOT NULL, version INTEGER NOT NULL,
      cwd TEXT NOT NULL, conversation INTEGER NOT NULL, receipt TEXT
    )`)
    let previousConversation: number | undefined
    if (piParent) {
      const previous = db
        .prepare(
          'SELECT conversation,receipt FROM orca_runs WHERE run=? AND plan=? AND task=? AND version=? AND cwd=?'
        )
        .get(piParent.runId, planId, taskId, version, cwd)
      const receipt =
        previous &&
        typeof previous.receipt === 'string' &&
        receiptSchema.parse(JSON.parse(previous.receipt))
      if (
        !receipt ||
        receipt.kind !== 'complete' ||
        receipt.artifact !== rework?.artifact ||
        receipt.evidence !== rework.evidence ||
        !isDeepStrictEqual(receipt.gitDelivery, priorDelivery)
      ) {
        throw new ExecutionCheckoutError(resumeError)
      }
      previousConversation = z.number().int().parse(previous?.conversation)
    }
    await writeJournal(join(journal, 'pi-session.json'), { rootRun }, false)
    const contextText = (
      name: 'get_task_context' | 'search_project_context' | 'read_context_source',
      args: unknown
    ) => callExecutionContext(connection, name, args)
    const authorize = () => contextText('get_task_context', {})
    let accepted: z.infer<typeof reportSchema> | undefined
    let delivery: z.infer<typeof receiptSchema> | undefined
    const contextTools: PiTool[] = [
      {
        name: 'get_task_context',
        description: 'Read the authorized task and acceptance criteria.',
        parameters: piParameters({}),
        call: authorize
      },
      {
        name: 'search_project_context',
        description: 'Search authorized project context.',
        parameters: piParameters({ query: { type: 'string' } }),
        call: (args) => contextText('search_project_context', args)
      },
      {
        name: 'read_context_source',
        description: 'Read a source by its authorized reference.',
        parameters: piParameters(
          { ref: { type: 'string' }, offset: { type: 'integer', minimum: 0 } },
          ['ref']
        ),
        call: (args) => contextText('read_context_source', args)
      }
    ]
    const submit: PiTool = {
      name: 'submit_deliverable',
      description:
        'Submit the final deliverable and verification evidence. Orca records the Git snapshot.',
      parameters: piParameters(
        {
          artifact: { type: 'string', maxLength: 4000 },
          evidence: { type: 'string', maxLength: 4000 },
          reviewUrl: { type: 'string', maxLength: 2048 }
        },
        ['artifact', 'evidence']
      ),
      async call(args) {
        const fields = reportSchema.parse(args)
        if (fields.reviewUrl !== undefined) {
          DeliveryReviewUrlSchema.parse(fields.reviewUrl)
        }
        if (accepted) {
          if (!isDeepStrictEqual(fields, accepted)) {
            throw new Error('A different delivery was already submitted.')
          }
          return 'Already submitted'
        }
        const gitDelivery = baseSha
          ? await readGitDelivery(task.cwd, baseSha, fields.reviewUrl, job.supportsDeliverySnapshot)
          : undefined
        if (
          task.cwd !== input.cwd &&
          (!gitDelivery || (job.supportsDeliverySnapshot && !gitDelivery.snapshotSha))
        ) {
          throw new Error('Could not capture the delivery snapshot.')
        }
        const artifact =
          !gitDelivery && fields.reviewUrl
            ? `${fields.artifact}\n${fields.reviewUrl}`
            : fields.artifact
        const result = receiptSchema.parse({
          kind: 'complete',
          artifact,
          evidence: fields.evidence,
          gitDelivery
        })
        if (JSON.stringify(result).includes(connection.token)) {
          throw new Error('Task credential in report')
        }
        db.prepare('UPDATE orca_runs SET receipt=? WHERE run=?').run(
          JSON.stringify(result),
          job.runId
        )
        accepted = fields
        delivery = result
        return 'Submitted'
      }
    }
    const tools = [...contextTools, ...piFileTools(cwd), submit].map((tool) => ({
      ...tool,
      async call(args: unknown) {
        if (accepted && tool !== submit) {
          throw new Error('Delivery already submitted')
        }
        if (!contextTools.includes(tool)) {
          await authorize()
        }
        return tool.call(args)
      }
    }))
    await authorize()
    await runtime.execute({
      selection,
      database,
      cwd,
      runId: job.runId,
      tools,
      prompt: `${
        task.prompt
      }\nUse submit_deliverable once the work and verification are complete. Report only checks actually performed.`,
      bind(id) {
        if (previousConversation !== undefined && id !== previousConversation) {
          throw new ExecutionCheckoutError(resumeError)
        }
        db.prepare(
          'INSERT INTO orca_runs(run,plan,task,version,cwd,conversation) VALUES(?,?,?,?,?,?)'
        ).run(job.runId, planId, taskId, version, cwd, id)
      }
    })
    if (!delivery) {
      throw new ExecutionCheckoutError('Pi ended without a validated submit_deliverable call.')
    }
    await writeJournal(join(journal, 'result.json'), delivery, false)
  } finally {
    db.close()
  }
}
