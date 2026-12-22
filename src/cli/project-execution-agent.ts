import { open, rm } from 'node:fs/promises'
import { executionWorktree, type ExecutionStart } from './project-execution-worktree'
import { once } from 'node:events'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { spawnProcess } from '@orca/process-host'
import {
  resolveExecutableCommandAsync,
  withCliRuntimeOnPathAsync
} from '../shared/shell/command-resolution/node-cli-command-async-resolution'
import { executionAgentEnv, openExecutionMcpSession } from './project-execution-mcp-session'
import { z } from 'zod'

const connectionSchema = z.object({
  endpoint: z.string().url(),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  expiresAt: z.string().datetime()
})
export type TaskConnection = Pick<z.infer<typeof connectionSchema>, 'token' | 'endpoint'>

export async function readExecutionConnection<T extends { endpoint: string }>(
  schema: z.ZodType<T>,
  suffix: string,
  prompt: string
) {
  if (!process.stdin.isTTY) {
    throw new Error('Open a terminal on the execution host to paste the task connection.')
  }
  const silent = new Writable({
    write(_chunk, _encoding, done) {
      done()
    }
  })
  const input = createInterface({
    input: process.stdin,
    output: silent,
    terminal: true,
    historySize: 0
  })
  process.stderr.write(prompt)
  try {
    const raw = await input.question('')
    const connection = schema.parse(JSON.parse(raw))
    const url = new URL(connection.endpoint)
    if (
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      !url.pathname.endsWith(`/v1/project-assistant/${suffix}`) ||
      !(
        url.protocol === 'https:' ||
        (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
      )
    ) {
      throw new Error('Invalid execution endpoint')
    }
    return connection
  } catch {
    throw new Error('Invalid connection. Copy the connection from Orca and paste it at the prompt.')
  } finally {
    input.close()
    process.stderr.write('\n')
  }
}

export async function callExecutionContext(
  connection: TaskConnection,
  name: 'get_task_context' | 'search_project_context' | 'read_context_source',
  args: unknown
) {
  const response = await fetch(connection.endpoint, {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.timeout(15000),
    headers: {
      Authorization: `Bearer ${connection.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream'
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: args }
    })
  })
  if (!response.ok) {
    throw new Error(
      'Task context unavailable. Check the connection and the execution host network.'
    )
  }
  const envelope = z
    .object({
      result: z.object({
        isError: z.literal(false).optional(),
        content: z.array(z.object({ text: z.string() })).min(1)
      })
    })
    .parse(await response.json())
  return envelope.result.content[0].text
}

export async function readExecutionTask(connection: TaskConnection) {
  return z
    .object({
      checkout: z
        .object({ repositoryUrl: z.string().min(1), branch: z.string().min(1) })
        .partial()
        .optional(),
      taskId: z.string().uuid().optional(),
      planId: z.string().uuid().optional(),
      piParent: z
        .object({ runId: z.string().uuid(), submission: z.number().int().positive() })
        .optional(),
      title: z.string(),
      version: z.number(),
      contextVersion: z.number(),
      criteria: z.array(z.string()),
      plan: z.object({ text: z.string() }),
      rework: z
        .object({
          submission: z.number(),
          artifact: z.string(),
          evidence: z.string().optional(),
          failedChecks: z.array(z.object({ criterion: z.string(), note: z.string() }))
        })
        .optional(),
      entries: z.array(z.object({ ref: z.string(), category: z.string(), excerpt: z.string() }))
    })
    .parse(JSON.parse(await callExecutionContext(connection, 'get_task_context', {})))
}

export async function prepareExecutionTask(
  connection: TaskConnection,
  cwd: string,
  start?: ExecutionStart
) {
  const task = await readExecutionTask(connection)
  const workingDirectory = await executionWorktree(cwd, task.checkout, undefined, start)
  const prompt = [
    ...(workingDirectory !== cwd
      ? [
          'Orca has prepared the Git worktree for this task. Work directly in the current directory.'
        ]
      : []),
    'Execute this approved Orca task in the current working folder. First call get_task_context for the complete references. Use search_project_context and read_context_source when needed.',
    JSON.stringify({
      goal: task.title,
      planVersion: task.version,
      contextVersion: task.contextVersion,
      criteria: task.criteria,
      planExcerpt: task.plan.text.slice(0, 1500),
      ...(task.rework
        ? {
            rework: {
              submission: task.rework.submission,
              artifact: task.rework.artifact.slice(0, 500),
              failedChecks: task.rework.failedChecks.map(({ criterion, note }) => ({
                criterion: criterion.slice(0, 200),
                note: note.slice(0, 240)
              }))
            }
          }
        : {}),
      constraints: task.entries.filter((e) => e.category === 'constraint').slice(0, 8)
    })
  ].join('\n')
  return { prompt, cwd: workingDirectory, context: task }
}

export async function readCodexAnswer(path: string, limit: number) {
  const file = await open(path, 'r')
  try {
    const buffer = Buffer.alloc(limit + 1)
    const { bytesRead } = await file.read(buffer)
    if (bytesRead > limit) {
      throw new Error('Final response exceeds limit')
    }
    return buffer.toString('utf8', 0, bytesRead)
  } finally {
    await file.close()
    await rm(path, { force: true })
  }
}

export async function resolveExecutionAgentCommand(agent: string) {
  const program = await resolveExecutableCommandAsync(agent)
  if (!program) {
    throw Object.assign(new Error(`The configured ${agent} executable is unavailable.`), {
      code: 'ENOENT'
    })
  }
  return { program, env: await withCliRuntimeOnPathAsync(program, executionAgentEnv()) }
}

export async function runProjectExecutionAgent(agent: string, cwd: string) {
  if (!['codex', 'claude', 'kimi'].includes(agent)) {
    throw new Error('Choose codex, claude or kimi.')
  }
  if (process.env.ORCA_CLI_CWD && process.cwd() !== cwd) {
    throw new Error('Run the installed Orca CLI directly on the execution host.')
  }
  const connection = await readExecutionConnection(
    connectionSchema,
    'execution-context/mcp',
    'Paste the connection copied from the Orca plan, then press Enter: '
  )
  const task = await prepareExecutionTask(connection, cwd)
  if (task.cwd !== cwd) {
    process.stderr.write(`Task worktree: ${task.cwd}\n`)
  }
  const session = await openExecutionMcpSession(connection)
  try {
    if (agent === 'kimi') {
      const { runProjectAcpTask } = await import('./project-execution-acp.js')
      await runProjectAcpTask(task.cwd, session.endpoint, task.prompt)
      return
    }
    const child = spawnProcess({
      ...(await resolveExecutionAgentCommand(agent)),
      args: [...executionMcpArgs(agent, session.endpoint), '--', task.prompt],
      cwd: task.cwd,
      stdio: 'inherit'
    })
    const [code] = await once(child, 'exit')
    process.exitCode = typeof code === 'number' ? code : 1
  } finally {
    session.close()
  }
}

export function executionMcpArgs(agent: string, endpoint: string) {
  return agent === 'codex'
    ? ['-c', `mcp_servers.orca_task.url=${JSON.stringify(endpoint)}`]
    : [
        '--mcp-config',
        JSON.stringify({ mcpServers: { orca_task: { type: 'http', url: endpoint } } })
      ]
}
