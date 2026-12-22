import { runRoomCliStage, serveRoomContextStdio } from './project-room-cli'
import { verifyProjectDelivery } from './project-worker-verification'
import { once } from 'node:events'
import { dirname, join } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { spawnProcess } from '@orca/process-host'
import { openExecutionMcpSession } from './project-execution-mcp-session'
import { assignHostProcessToStrictKillOnCloseJob } from '../main/windows/windows-pty-job'
import {
  prepareExecutionTask,
  executionMcpArgs,
  readCodexAnswer,
  resolveExecutionAgentCommand
} from './project-execution-agent'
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

const agentReportSchema = deliverableSchema.extend({ reviewUrl: z.string().max(2048).nullish() })

export function parseDeliveryReport(text: string) {
  const end = text.trimEnd().replace(/```$/, '').trimEnd()
  for (let i = end.lastIndexOf('{'); i >= 0; i = i > 0 ? end.lastIndexOf('{', i - 1) : -1) {
    if (!/^\{\s*"(?:artifact|evidence|reviewUrl)"\s*:/.test(end.slice(i))) {
      continue
    }
    try {
      return agentReportSchema.parse(JSON.parse(end.slice(i)))
    } catch {
      // Braces inside a quoted report field can precede the final delimiter.
    }
  }
  throw new Error('The agent did not return a valid deliverable and verification report.')
}

export async function superviseProjectJob(input: z.infer<typeof supervisorInput>) {
  const { job, journal, cwd, endpoint } = input
  if (
    !(await writeJournal(
      join(journal, 'started.json'),
      { runId: job.runId, pid: process.pid },
      false
    ))
  ) {
    return
  }

  const heartbeat = () => {
    void writeFile(join(journal, 'heartbeat'), '1', { mode: 0o600 }).catch(() => {})
  }
  heartbeat()
  const timer = setInterval(heartbeat, 3000)
  timer.unref()
  const connection = { endpoint, token: job.contextToken }
  let session: Awaited<ReturnType<typeof openExecutionMcpSession>> | undefined
  let report = ''
  let failure = 'The execution host could not prepare the task or read its execution context.'
  try {
    if (job.room) {
      session = await openExecutionMcpSession(connection)
      try {
        const answer = await runRoomCliStage(cwd, journal, connection, session.endpoint)
        await writeJournal(join(journal, 'result.json'), { kind: 'room-result', answer }, false)
      } catch (error) {
        failure = error instanceof Error ? error.message : 'CLI stage failed.'
        if (
          failure.includes(connection.token) ||
          failure.includes(new URL(session.endpoint).pathname.slice(1))
        ) {
          failure = 'CLI stage failed.'
        }
        failure = failure.slice(0, 512) || 'CLI stage failed.'
        throw error
      }
      return
    }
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
    if (job.verifier && (job.agent === 'pi' || job.agent === job.verifier)) {
      throw new Error('Invalid verification assignment')
    }
    if (job.agent === 'pi') {
      failure = 'Pi could not run the configured model or record its delivery.'
      const { runProjectPi } = await import('./project-execution-pi.js')
      await runProjectPi(
        input,
        task,
        connection,
        baseSha,
        start?.kind === 'worktree' ? start.delivery : undefined
      )
      return
    }
    const prompt = `${task.prompt}\nFinish with a single JSON object with two nonempty string fields, artifact and evidence (up to ${job.verifier ? 1800 : 4000} characters each). Name the exact deliverable or changed files and the checks actually performed. ${baseSha ? 'If this work has an existing pull or merge request, include its HTTPS URL in an optional reviewUrl field.' : 'Include any existing review link in the artifact.'} Return the JSON only.`
    session = await openExecutionMcpSession(connection)
    failure = 'The agent could not complete the requested task.'
    if (job.agent === 'kimi') {
      const { runProjectAcpTask } = await import('./project-execution-acp.js')
      await runProjectAcpTask(task.cwd, session.endpoint, prompt, {
        onText: (text) => {
          report = (report + text).slice(-20000)
        }
      })
    } else {
      const config = executionMcpArgs(job.agent, session.endpoint)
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
      const child = spawnProcess({
        ...(await resolveExecutionAgentCommand(job.agent)),
        args,
        cwd: task.cwd,
        stdio: 'pipe'
      })
      child.stdin.end()
      child.stderr.resume()
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        report = (report + chunk).slice(-20000)
      })
      const [code] = await once(child, 'close')
      if (code !== 0) {
        failure = `The agent exited without a deliverable (exit ${String(code)}).`
        throw new Error(failure)
      }
      if (job.agent === 'codex') {
        report = await readCodexAnswer(resultFile, 65536)
      }
    }
    failure = 'The agent did not return a valid deliverable and verification report.'
    const reportFields = parseDeliveryReport(report)
    const { artifact, evidence, reviewUrl } = reportFields
    const sessionSecret = new URL(session.endpoint).pathname.slice(1)
    if (report.includes(connection.token) || report.includes(sessionSecret)) {
      throw new Error('Task credential in report')
    }
    session.close()
    session = undefined
    if (job.verifier) {
      failure = `The ${job.verifier} verification did not finish. No delivery was submitted.`
    }
    const verification = job.verifier
      ? await verifyProjectDelivery({
          agent: job.verifier,
          connection,
          journal,
          cwd: task.cwd,
          report: { artifact, evidence }
        })
      : undefined
    if (verification && evidence.length + verification.findings.length > 3970) {
      throw new Error('Combined report exceeds limit')
    }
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
      ...(verification && { verification }),
      gitDelivery
    }
    if (
      JSON.stringify(payload).includes(connection.token) ||
      JSON.stringify(payload).includes(sessionSecret)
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
    session?.close()
    clearInterval(timer)
  }
}

async function main() {
  if (process.argv.includes('--room-context-stdio')) {
    return serveRoomContextStdio()
  }
  delete process.env.ELECTRON_RUN_AS_NODE
  if (process.argv.includes('--managed')) {
    if (!process.connected) {
      throw new Error('The worker disconnected before startup.')
    }
    const ownerDisconnected = () => {
      if (process.platform !== 'win32') {
        // Managed supervisors are detached group leaders, including their agent and its children.
        process.kill(-process.pid, 'SIGKILL')
      }
      process.exit(1)
    }
    process.once('disconnect', ownerDisconnected)
    process.channel?.unref()
    if (!process.connected) {
      ownerDisconnected()
    }
  }
  let raw = ''
  process.stdin.setEncoding('utf8')
  for await (const chunk of process.stdin) {
    raw += String(chunk)
    if (raw.length > 16384) {
      throw new Error('Invalid execution job')
    }
  }
  const input = supervisorInput.parse(JSON.parse(raw))
  if (
    process.argv.includes('--managed') &&
    process.platform === 'win32' &&
    !assignHostProcessToStrictKillOnCloseJob()
  ) {
    await writeJournal(
      join(input.journal, 'result.json'),
      {
        kind: 'fail',
        evidence:
          'This Windows execution host could not establish process tree ownership. Check the installed Orca runtime.'
      },
      false
    )
    return
  }
  await superviseProjectJob(input)
}
if (require.main === module) {
  void main().catch(() => {
    process.exitCode = 1
  })
}
