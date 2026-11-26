import { createInterface } from 'node:readline/promises'
import { spawnProcess } from '@orca/process-host'
import { resolveCliCommandAsync } from '../shared/shell/command-resolution/node-cli-command-async-resolution'
import { z } from 'zod'
import { AcpJsonRpcPeer } from '../main/acp/transport/acp-json-rpc-peer'
import { AcpRpcError } from '../main/acp/transport/acp-errors'
import type { TaskConnection } from './project-execution-agent'

const readPermissions = new Set([
  'mcp__orca_task__get_task_context',
  'mcp__orca_task__search_project_context',
  'mcp__orca_task__read_context_source'
])

export async function runKimiTask(
  cwd: string,
  connection: TaskConnection,
  prompt: string,
  unattended?: { onText: (text: string) => void; onStarted: () => void }
) {
  const child = spawnProcess({
    program: await resolveCliCommandAsync('kimi'),
    args: ['acp'],
    cwd,
    stdio: 'pipe'
  })
  if (unattended) {
    child.once('spawn', unattended.onStarted)
  }
  const terminal = unattended
    ? undefined
    : createInterface({ input: process.stdin, output: process.stderr })
  child.stderr.pipe(process.stderr)
  const peer = new AcpJsonRpcPeer(child.stdout, child.stdin, {
    onNotification(method, params) {
      const chunk = z
        .object({
          update: z.object({
            sessionUpdate: z.literal('agent_message_chunk'),
            content: z.object({ type: z.literal('text'), text: z.string() })
          })
        })
        .safeParse(params)
      if (method === 'session/update' && chunk.success) {
        if (unattended) {
          unattended.onText(chunk.data.update.content.text)
        } else {
          process.stdout.write(chunk.data.update.content.text)
        }
      }
    },
    async onRequest(method, params, { signal }) {
      if (method !== 'session/request_permission') {
        throw new AcpRpcError(-32601, 'Unsupported client capability')
      }
      const request = z
        .object({
          toolCall: z.object({ title: z.string() }),
          options: z.array(
            z.object({ optionId: z.string(), name: z.string(), kind: z.string().optional() })
          )
        })
        .parse(params)
      if (!terminal) {
        const once = readPermissions.has(request.toolCall.title)
          ? request.options.find((option) => option.kind === 'allow_once')
          : undefined
        return {
          outcome: once
            ? { outcome: 'selected', optionId: once.optionId }
            : { outcome: 'cancelled' }
        }
      }
      const choices = request.options.map((option, i) => `${i + 1}. ${option.name}`)
      process.stderr.write(['', request.toolCall.title, ...choices, ''].join('\n'))
      const answer = await terminal.question('Select an option (Enter to cancel): ', { signal })
      const option = request.options[Number(answer) - 1]
      return {
        outcome: option
          ? { outcome: 'selected', optionId: option.optionId }
          : { outcome: 'cancelled' }
      }
    }
  })
  child.once('error', (error) => peer.close(error))
  try {
    const init = await peer.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'orca', version: '1' }
    })
    if (
      !z
        .object({
          agentCapabilities: z.object({ mcpCapabilities: z.object({ http: z.literal(true) }) })
        })
        .safeParse(init).success
    ) {
      throw new Error('This Kimi Code version requires ACP HTTP MCP support.')
    }
    const { sessionId, modes } = z
      .object({
        sessionId: z.string(),
        modes: z
          .object({
            availableModes: z.array(
              z.object({ id: z.string(), description: z.string().nullable().optional() })
            )
          })
          .nullish()
      })
      .parse(
        await peer.request('session/new', {
          cwd,
          mcpServers: [
            {
              type: 'http',
              name: 'orca_task',
              url: connection.endpoint,
              headers: [{ name: 'Authorization', value: `Bearer ${connection.token}` }]
            }
          ]
        })
      )
    if (
      unattended &&
      modes?.availableModes.some(
        (mode) => mode.id === 'auto' && mode.description === 'Auto-approve safe operations.'
      )
    ) {
      await peer.request('session/set_mode', { sessionId, modeId: 'auto' })
    }
    await peer.request(
      'session/prompt',
      { sessionId, prompt: [{ type: 'text', text: prompt }] },
      { timeoutMs: null }
    )
    if (!unattended) {
      process.stdout.write('\n')
    }
  } finally {
    terminal?.close()
    peer.close()
    child.stdin.end()
    child.kill()
  }
}
