import { once } from 'node:events'
import { dirname, join } from 'node:path'
import { open, rm, writeFile } from 'node:fs/promises'
import { spawnProcess } from '@orca/process-host'
import { resolveCliCommandAsync } from '../shared/shell/command-resolution/node-cli-command-async-resolution'
import { prepareExecutionTask, executionMcpArgs } from './project-execution-agent'
import { DeliveryReviewUrlSchema } from '../main/project-assistant/project-execution-contract-bridge'
import { z } from 'zod'
import {
  ExecutionCheckoutError,
  type ExecutionStart,
  executionHead,
  readGitDelivery
} from './project-execution-worktree'
import {
  deliverableSchema,
  supervisorInput,
  readJournal,
  receiptSchema,
  writeJournal
} from './project-worker-journal'

const agentReportSchema = deliverableSchema.extend({ reviewUrl: z.string().max(2048).optional() })

export async function superviseProjectJob(input: z.infer<typeof supervisorInput>) {
  const { job, journal, cwd, endpoint } = input
  if (!(await writeJournal(join(journal, 'started.json'), { runId: job.runId }, false))) {
    return
  }

  const heartbeat = () => {
    void writeFile(join(journal, 'heartbeat'), '1', { mode: 0o600 }).catch(() => {})
  }
  heartbeat()
  const timer = setInterval(heartbeat, 3000)
  timer.unref()
  const connection = { endpoint, token: job.contextToken }
  let report = ''
  let failure = 'The agent did not return a valid deliverable and verification report.'
  try {
    let start: ExecutionStart | undefined
    if (job.start?.kind === 'worktree') {
      const receipt = await readJournal(
        join(dirname(journal), job.start.runId, 'result.json'),
        receiptSchema
      )
      if (receipt?.kind !== 'complete' || !receipt.gitDelivery) {
        throw new ExecutionCheckoutError(
          'The previous worktree receipt is missing on this host. Restore the delivered commit or start from the base branch.'
        )
      }
      start = { kind: 'worktree', delivery: receipt.gitDelivery }
    } else {
      start = job.start
    }
    const task = await prepareExecutionTask(connection, cwd, start)
    const baseSha =
      job.supportsGitDelivery && task.cwd !== cwd
        ? start?.kind === 'worktree'
          ? start.delivery.baseSha
          : await executionHead(task.cwd).catch(() => undefined)
        : undefined
    const prompt = `${task.prompt}\nFinish with a single JSON object with two nonempty string fields, artifact and evidence (up to 4000 characters each). Name the exact deliverable or changed files and the checks actually performed. ${baseSha ? 'If this work has an existing pull or merge request, include its HTTPS URL in an optional reviewUrl field.' : 'Include any existing review link in the artifact.'} Return the JSON only.`
    if (job.agent === 'kimi') {
      const { runKimiTask } = await import('./project-execution-kimi.js')
      await runKimiTask(task.cwd, connection, prompt, {
        onText: (text) => {
          report = (report + text).slice(-20000)
        }
      })
    } else {
      const config = executionMcpArgs(job.agent, endpoint)
      const resultFile = join(journal, 'codex-answer.txt')
      const args =
        job.agent === 'codex'
          ? [
              'exec',
              '--skip-git-repo-check',
              '--sandbox',
              'workspace-write',
              '-o',
              resultFile,
              ...config,
              '--',
              prompt
            ]
          : [
              '-p',
              '--permission-mode',
              'acceptEdits',
              '--allowedTools',
              'mcp__orca_task__get_task_context',
              'mcp__orca_task__search_project_context',
              'mcp__orca_task__read_context_source',
              ...config,
              '--',
              prompt
            ]
      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        ORCA_TASK_CONTEXT_TOKEN: job.contextToken
      }
      delete childEnv.ELECTRON_RUN_AS_NODE
      const child = spawnProcess({
        program: await resolveCliCommandAsync(job.agent),
        args,
        cwd: task.cwd,
        env: childEnv,
        stdio: 'pipe'
      })
      child.stdin.end()
      child.stderr.resume()
      child.stdout.on('data', (chunk) => {
        report = (report + String(chunk)).slice(-20000)
      })
      const [code] = await once(child, 'close')
      if (code !== 0) {
        failure = `The agent exited without a deliverable (exit ${String(code)}).`
        throw new Error(failure)
      }
      if (job.agent === 'codex') {
        const file = await open(resultFile, 'r')
        try {
          const buffer = Buffer.alloc(65537)
          const { bytesRead } = await file.read(buffer)
          if (bytesRead === buffer.length) {
            throw new Error('Final report exceeds limit')
          }
          report = buffer.toString('utf8', 0, bytesRead)
        } finally {
          await file.close()
          await rm(resultFile, { force: true })
        }
      }
    }
    const reportFields = agentReportSchema.parse(
      JSON.parse(report.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, ''))
    )
    const { artifact, evidence, reviewUrl } = reportFields
    const url = DeliveryReviewUrlSchema.safeParse(reviewUrl)
    const gitDelivery = baseSha
      ? await readGitDelivery(
          task.cwd,
          baseSha,
          url.success ? url.data : undefined,
          job.supportsDeliverySnapshot
        ).catch(() => undefined)
      : undefined
    const payload = {
      artifact:
        task.cwd !== cwd && !gitDelivery
          ? `Worktree: ${task.cwd}\n${artifact}`.slice(0, 4000)
          : artifact,
      evidence,
      gitDelivery
    }
    if (
      JSON.stringify(reportFields).includes(connection.token) ||
      JSON.stringify(payload).includes(connection.token)
    ) {
      throw new Error('Task credential in report')
    }
    await writeJournal(join(journal, 'result.json'), { kind: 'complete', ...payload }, false)
  } catch (error) {
    if (error instanceof ExecutionCheckoutError) {
      failure = error.message
    }
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      failure = 'The configured agent executable or final report is missing on the execution host.'
    }
    await writeJournal(join(journal, 'result.json'), { kind: 'fail', evidence: failure }, false)
  } finally {
    clearInterval(timer)
  }
}

async function main() {
  delete process.env.ELECTRON_RUN_AS_NODE
  let raw = ''
  for await (const chunk of process.stdin) {
    raw += String(chunk)
    if (raw.length > 16384) {
      throw new Error('Invalid execution job')
    }
  }
  await superviseProjectJob(supervisorInput.parse(JSON.parse(raw)))
}
if (require.main === module) {
  void main().catch(() => {
    process.exitCode = 1
  })
}
