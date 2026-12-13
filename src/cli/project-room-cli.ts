import { once } from 'node:events'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { spawnProcess } from '@orca/process-host'
import { z } from 'zod'
import { RoomCliStagesSchema } from '../main/project-assistant/project-execution-contract-bridge'
import {
  executionMcpArgs,
  readCodexAnswer,
  resolveExecutionAgentCommand,
  type TaskConnection
} from './project-execution-agent'
import { runProjectAcpTask } from './project-execution-acp'

export async function serveRoomContextStdio() {
  const url = new URL(process.env.ORCA_ROOM_CONTEXT_URL ?? '')
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    !/^\/[a-f0-9]{64}$/.test(url.pathname)
  ) {
    throw new Error('Invalid room context endpoint')
  }
  for await (const line of createInterface({ input: process.stdin })) {
    const request = z
      .object({ jsonrpc: z.literal('2.0'), id: z.union([z.number(), z.string()]).optional() })
      .parse(JSON.parse(line))
    const response = await fetch(url, {
      method: 'POST',
      body: line,
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(30000)
    })
    if (request.id !== undefined) {
      const reply = response.ok
        ? await response.json()
        : {
            jsonrpc: '2.0',
            id: request.id,
            error: { code: -32603, message: 'Context unavailable' }
          }
      process.stdout.write(`${JSON.stringify(reply)}\n`)
    }
  }
}

export async function runRoomCliStage(
  cwd: string,
  journal: string,
  connection: TaskConnection,
  endpoint: string
) {
  const url = new URL(connection.endpoint)
  url.pathname = url.pathname.replace(/\/room-cli\/mcp$/, '/room-cli/start')
  const response = await fetch(url, {
    method: 'POST',
    redirect: 'error',
    headers: { Authorization: `Bearer ${connection.token}` },
    signal: AbortSignal.timeout(15000)
  })
  if (!response.ok) {
    throw new Error('The host could not confirm authorization to start this stage.')
  }
  const { stage, index, request, sources, previousStages } = z
    .object({
      stage: z.unknown().transform((value) => RoomCliStagesSchema.element.parse(value)),
      index: z.number().int().min(0).max(7),
      request: z.string(),
      sources: z.array(z.object({ ref: z.string(), excerpt: z.string() })),
      previousStages: z.array(z.string()).max(7)
    })
    .parse(await response.json())
  const prompt = [
    'Work in the current repository. Carry out only your assigned stage. Other stage instructions and prior replies are context. Use orca_task MCP get_task_context, search_project_context and read_context_source for project material. Return your findings and handoff in at most 5000 characters.',
    JSON.stringify({
      request,
      stage: stage.instruction,
      sources: sources.slice(0, 12),
      previousStages
    })
  ].join('\n')
  let answer = ''
  try {
    if (stage.agent === 'codex') {
      const output = join(journal, `codex-stage-${index}.txt`)
      const child = spawnProcess({
        ...(await resolveExecutionAgentCommand('codex')),
        cwd,
        stdio: 'pipe',
        args: [
          'exec',
          '--sandbox',
          'workspace-write',
          '--skip-git-repo-check',
          '-o',
          output,
          ...executionMcpArgs('codex', endpoint),
          '-'
        ]
      })
      child.stdout.resume()
      child.stderr.resume()
      child.stdin.on('error', () => {})
      child.stdin.end(prompt)
      const [code] = await once(child, 'close')
      if (code !== 0) {
        throw new Error(`CLI exited with ${String(code)}`)
      }
      answer = (await readCodexAnswer(output, 192000)).trim()
    } else if (stage.agent !== 'kimi' && stage.agent !== 'agy') {
      throw new Error(`${stage.agent} runs through a local dispatch, not a room CLI stage`)
    } else {
      await runProjectAcpTask(
        cwd,
        endpoint,
        prompt,
        {
          onText: (text) => {
            if (answer.length <= 48000) {
              answer += text
            }
          }
        },
        stage.agent
      )
    }
    if (
      !answer.trim() ||
      answer.length > 48000 ||
      answer.includes(connection.token) ||
      answer.includes(new URL(endpoint).pathname.slice(1))
    ) {
      throw new Error('Invalid CLI reply')
    }
    const trimmed = answer.trim()
    if ([...previousStages, `### ${stage.agent}\n\n${trimmed}`].join('\n\n').length > 48000) {
      throw new Error('Combined reply exceeds the room limit')
    }
    return trimmed
  } catch (error) {
    throw new Error(
      `${stage.agent} (stage ${index + 1}): ${
        error instanceof Error ? error.message : 'CLI failed'
      }`
    )
  }
}
