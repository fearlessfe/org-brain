import { once } from 'node:events'
import { join } from 'node:path'
import { open, rm, writeFile } from 'node:fs/promises'
import { spawnProcess } from '@orca/process-host'
import { resolveCliCommandAsync } from '../shared/shell/command-resolution/node-cli-command-async-resolution'
import type { z } from 'zod'
import { prepareExecutionTask, executionMcpArgs } from './project-execution-agent'
import { ExecutionCheckoutError } from './project-execution-worktree'
import { deliverableSchema, supervisorInput, writeJournal } from './project-worker-journal'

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
    const task = await prepareExecutionTask(connection, cwd)
    const prompt = `${task.prompt}\nFinish with a single JSON object with two nonempty string fields, artifact and evidence (up to 4000 characters each). Name the exact deliverable or changed files and the checks actually performed. Return the JSON only.`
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
      const child = spawnProcess({
        program: await resolveCliCommandAsync(job.agent),
        args,
        cwd: task.cwd,
        env: { ...process.env, ORCA_TASK_CONTEXT_TOKEN: job.contextToken },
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
    const payload = deliverableSchema.parse(
      JSON.parse(report.trim().replace(/^\x60\x60\x60(?:json)?\s*|\s*\x60\x60\x60$/g, ''))
    )
    if (JSON.stringify(payload).includes(connection.token)) {
      throw new Error('Task credential in report')
    }
    if (task.cwd !== cwd) {
      payload.artifact = `Worktree: ${task.cwd}\n${payload.artifact}`.slice(0, 4000)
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
