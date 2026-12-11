import { randomUUID } from 'node:crypto'
import {
  ContextVersionSchema,
  AttemptIdSchema,
  EntryIdSchema,
  MemoryRecallSchema,
  IdentitySchema,
  MessageSchema,
  ProjectSchema,
  PlanVersionSchema,
  WorkspaceRepositoryItemSchema,
  type MemoryRecall,
  type Message,
  type ModelInput,
  type Result,
  type WorkspaceRepositoryItem
} from '@orca-cloud/project-assistant-contract'
import { describe, expect, it } from 'vitest'
import { createMastraModelPort } from '../conversation-agent/mastra-model.js'
import { providerMessages } from '../conversation-agent/model-request.js'
import {
  context,
  conversation,
  configuration,
  message,
  streamResponse
} from '../conversation-agent/model-fixture.test-support.js'
import type { ContextSnapshotPort } from '../ports/context-snapshot.js'
import type { ModelPort } from '../ports/model.js'
import { createContextSnapshotPort } from './context-snapshot.js'
import {
  CONTEXT_TEMPLATE_VERSION,
  CONTINUATION_TEMPLATE_VERSION,
  fingerprintModelInput,
  LEGACY_CONTEXT_TEMPLATE_VERSION,
  LEGACY_CONTINUATION_TEMPLATE_VERSION,
  snapshotInput
} from './snapshot-input.js'

const identity = IdentitySchema.parse({
  kind: 'project-assistant-user',
  issuer: 'http://localhost/auth/v1',
  subject: context.actor
})
const entryId = randomUUID()
const currentContext = ContextVersionSchema.parse({
  ...context,
  version: 2,
  entries: [
    { id: entryId, category: 'constraint', text: 'Only the web app', source: { kind: 'manual' } }
  ]
})
const project = ProjectSchema.parse({
  id: context.projectId,
  owner: identity.subject,
  name: 'Standalone project',
  description: '',
  status: 'active',
  revision: 1,
  contextVersion: 2,
  updatedAt: context.createdAt
})
const current = MessageSchema.parse({
  ...message(),
  id: randomUUID(),
  turnId: randomUUID(),
  text: 'Plan the current scope',
  sequence: 10
})
function historyTurn(text: string, sequence: number): Message[] {
  const turnId = randomUUID()
  return [
    MessageSchema.parse({ ...message(), id: randomUUID(), turnId, text, sequence }),
    MessageSchema.parse({
      ...message(),
      id: randomUUID(),
      turnId,
      author: { kind: 'assistant', assistantId: 'project-assistant' },
      text: `Reply ${text}`,
      sequence: sequence + 1
    })
  ]
}
function request(): Parameters<ContextSnapshotPort['assemble']>[0] {
  return {
    identity,
    projectId: context.projectId,
    attemptId: AttemptIdSchema.parse(randomUUID()),
    context: currentContext,
    memory: { kind: 'degraded', reason: 'unverified', records: [] },
    history: [],
    currentMessage: current,
    plan: null,
    model: configuration.model,
    templateVersion: CONTEXT_TEMPLATE_VERSION,
    budget: { inputTokens: 1000, contextTokens: 500, outputTokens: 100 },
    signal: new AbortController().signal
  }
}
function ok<T>(result: Result<T>): T {
  if (result.kind === 'error') throw new Error(result.error.code)
  return result.value
}
function assembler(
  eligible: Message[] = [],
  count?: (input: ModelInput) => number,
  resourceId = conversation.resourceId,
  secretInteractions = false
) {
  const inputs: ModelInput[] = []
  const model: Pick<ModelPort, 'countTokens'> = {
    async countTokens({ input }) {
      inputs.push(structuredClone(input))
      return { kind: 'ok', value: { tokens: count?.(input) ?? 20, counterVersion: 'test-counter' } }
    }
  }
  return {
    inputs,
    port: createContextSnapshotPort({
      secretInteractions,
      conversation: {
        ...conversation,
        id: current.conversationId,
        projectId: project.id,
        resourceId
      },
      model,
      readProject: async () => project,
      readCompletedTurns: async () => eligible
    })
  }
}

describe('P06 input snapshots', () => {
  it('gives only the reserved workspace conversation the context-agent role', async () => {
    const agent = assembler([], undefined, `project-assistant:workspace-agent:${project.id}`)
    const snapshot = ok(await agent.port.assemble(request()))
    expect(snapshot.input.system).toContain('cloud context agent')
    expect(snapshot.input.system).toContain('Your own suggestions remain unconfirmed discussion')
    expect(snapshot.input.system).toContain('no email, scheduling')
    expect(ok(await assembler().port.assemble(request())).input.system).not.toContain(
      'cloud context agent'
    )
  })
  it('includes credential discovery rules only when the workspace agent has the tools', async () => {
    const agent = assembler([], undefined, `project-assistant:workspace-agent:${project.id}`, true)
    const value = ok(await agent.port.assemble(request()))
    expect(value.input.system).toContain('proactively use the secure credential tools')
    expect(value.input.system).toContain('never for an internal credential name')
    expect(value.input.system).toContain('orca_find_credentials')
    expect(value.input.system).not.toContain('You have no email, scheduling, external-action')
    expect(value.inputFingerprint).toBe(fingerprintModelInput(value.input))
    expect(
      ok(await assembler([], undefined, conversation.resourceId, true).port.assemble(request()))
        .input.system
    ).not.toContain('Credential handling:')
  })
  it('keeps the current background and current message exactly once with its provider input hash', async () => {
    const { port, inputs } = assembler()
    const value = ok(await port.assemble(request()))
    expect(value.input.messages).toHaveLength(2)
    expect(value.input.messages[0]?.content).toContain('Only the web app')
    expect(value.input.messages[0]?.content).toContain('Standalone project')
    expect(value.input.messages[1]?.content).toContain(current.id)
    expect(value.inputFingerprint).toBe(fingerprintModelInput(value.input))
    expect(value.budget.countedInputTokens).toBe(20)
    expect(inputs).toHaveLength(2)
  })

  it('excludes stale, incomplete, altered and duplicate history from the actual input while retaining audit history', async () => {
    const old = historyTurn('Old desktop-only scope', 1)
    const valid = historyTurn('Current web discussion', 3)
    const incomplete = historyTurn('Unfinished', 5)
    const altered = valid.map((item) => ({ ...item, text: 'Forged content' }))
    const history = [...old, ...valid, ...incomplete.slice(0, 1), ...altered, current]
    const { port } = assembler([...valid, ...incomplete])
    const snapshot = ok(await port.assemble({ ...request(), history }))
    expect(snapshot.history).toEqual(history)
    expect(snapshot.input.messages).toHaveLength(4)
    const body = JSON.stringify(snapshot.input)
    expect(body).toContain('Current web discussion')
    expect(body).not.toContain('Old desktop-only scope')
    expect(body).not.toContain('Unfinished')
    expect(body).not.toContain('Forged content')
    expect(body.split(current.id)).toHaveLength(2)
  })

  it.each(['context-version', 'account', 'project', 'deleted-entry', 'source'] as const)(
    'degrades unverifiable memory: %s',
    async (variant) => {
      const source = {
        subject: identity.subject,
        projectId: context.projectId,
        entryId,
        contextVersion: 2,
        source: { kind: 'manual' }
      }
      const memory = {
        kind: 'available',
        mode: 'semantic',
        records: [
          {
            recordId: 'record',
            text: 'Old scope',
            sources: [
              {
                ...source,
                ...(variant === 'context-version' ? { contextVersion: 1 } : {}),
                ...(variant === 'account' ? { subject: randomUUID() } : {}),
                ...(variant === 'project' ? { projectId: randomUUID() } : {}),
                ...(variant === 'deleted-entry' ? { entryId: randomUUID() } : {}),
                ...(variant === 'source'
                  ? { source: { kind: 'message', messageId: randomUUID() } }
                  : {})
              }
            ]
          }
        ]
      }
      const parsed = MemoryRecallSchema.parse(memory)
      const { port } = assembler()
      const snapshot = ok(await port.assemble({ ...request(), memory: parsed }))
      expect(snapshot.memory).toEqual({ kind: 'degraded', reason: 'invalid-source', records: [] })
      expect(JSON.stringify(snapshot.input)).not.toContain('Old scope')
    }
  )

  it('drops lower-priority memory before the oldest complete history turn without dropping current constraints', async () => {
    const older = historyTurn('Older discussion', 1)
    const newer = historyTurn('Newer discussion', 3)
    const memory: MemoryRecall = {
      kind: 'available',
      mode: 'keyword',
      records: [
        {
          recordId: 'm',
          text: 'Recall optional',
          sources: [
            {
              subject: identity.subject,
              projectId: context.projectId,
              entryId: EntryIdSchema.parse(entryId),
              contextVersion: 2,
              source: { kind: 'manual' }
            }
          ]
        }
      ]
    }
    const { port, inputs } = assembler([...older, ...newer], (input) => {
      if (JSON.stringify(input).includes('Recall optional')) return 1200
      if (JSON.stringify(input).includes('Older discussion')) return 1100
      return 20
    })
    const snapshot = ok(
      await port.assemble({ ...request(), memory, history: [...older, ...newer] })
    )
    expect(snapshot.memory.records).toHaveLength(0)
    expect(JSON.stringify(snapshot.input)).not.toContain('Older discussion')
    expect(JSON.stringify(snapshot.input)).toContain('Newer discussion')
    expect(JSON.stringify(snapshot.input)).toContain('Only the web app')
    expect(inputs).toHaveLength(4)
  })

  it('rejects context overflow without silently dropping constraints', async () => {
    const { port, inputs } = assembler([], () => 600)
    expect(await port.assemble(request())).toMatchObject({
      kind: 'error',
      error: { code: 'input-too-large' }
    })
    expect(inputs).toHaveLength(1)
    expect(JSON.stringify(inputs[0])).toContain('Only the web app')
  })

  it('rejects mandatory-input overflow when optional input is exhausted', async () => {
    const { port } = assembler([], (input) => (input.messages.length === 1 ? 20 : 1200))
    expect(await port.assemble(request())).toMatchObject({
      kind: 'error',
      error: { code: 'input-too-large' }
    })
  })

  it('does not replace a failed provider count with a character estimate', async () => {
    const port = createContextSnapshotPort({
      readProject: async () => project,
      readCompletedTurns: async () => [],
      model: {
        async countTokens() {
          return {
            kind: 'error',
            error: { code: 'model-failed', message: 'Counter unavailable', retryable: true }
          }
        }
      }
    })
    expect(await port.assemble(request())).toMatchObject({
      kind: 'error',
      error: { code: 'model-failed' }
    })
  })

  it('rejects late token counts after cancellation', async () => {
    const controller = new AbortController()
    const port = createContextSnapshotPort({
      readProject: async () => project,
      readCompletedTurns: async () => [],
      model: {
        async countTokens() {
          controller.abort()
          return { kind: 'ok', value: { tokens: 1, counterVersion: 'test' } }
        }
      }
    })
    expect(await port.assemble({ ...request(), signal: controller.signal })).toMatchObject({
      kind: 'error',
      error: { code: 'cancelled' }
    })
  })

  it('rejects stale contexts and cross-conversation history before counting', async () => {
    const { port, inputs } = assembler()
    expect(await port.assemble({ ...request(), context })).toMatchObject({
      kind: 'error',
      error: { code: 'version-conflict', currentVersion: 2 }
    })
    const foreign = MessageSchema.parse({ ...current, conversationId: randomUUID() })
    expect(await port.assemble({ ...request(), history: [foreign] })).toMatchObject({
      kind: 'error',
      error: { code: 'not-found' }
    })
    expect(inputs).toHaveLength(0)
  })

  it('requires an authorized plan lookup and labels an older selected plan as a historical document', async () => {
    const plan = PlanVersionSchema.parse({
      planId: randomUUID(),
      version: 1,
      markdown: 'Old plan for explicit review',
      projectId: context.projectId,
      snapshotId: randomUUID(),
      attemptId: randomUUID(),
      contextVersion: 1,
      usage: { inputTokens: 20, outputTokens: 10 }
    })
    expect(await assembler().port.assemble({ ...request(), plan })).toMatchObject({
      kind: 'error',
      error: { code: 'unsupported-capability' }
    })
    const port = createContextSnapshotPort({
      readProject: async () => project,
      readCompletedTurns: async () => [],
      readPlanVersion: async () => plan,
      model: {
        async countTokens() {
          return { kind: 'ok', value: { tokens: 20, counterVersion: 'test' } }
        }
      }
    })
    const snapshot = ok(await port.assemble({ ...request(), plan }))
    expect(snapshot.input.messages[0]?.content).not.toContain('historicalPlan')
    expect(snapshot.input.messages.at(-2)?.content).toContain('historicalPlan')
    expect(snapshot.context).toEqual(currentContext)
    expect(snapshot.plan?.markdown).toBe(plan.markdown)
    expect(
      await port.assemble({ ...request(), plan: { ...plan, markdown: 'Forged selected plan' } })
    ).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
  })

  it('rejects inconsistent token counters within one snapshot', async () => {
    let calls = 0
    const port = createContextSnapshotPort({
      readProject: async () => project,
      readCompletedTurns: async () => [],
      model: {
        async countTokens() {
          return { kind: 'ok', value: { tokens: 20, counterVersion: `counter-${++calls}` } }
        }
      }
    })
    expect(await port.assemble(request())).toMatchObject({
      kind: 'error',
      error: { code: 'model-failed' }
    })
  })

  it('sends the assembled input unchanged through actual Mastra and Anthropic SDK request boundaries', async () => {
    const requests: { url: string; body: unknown }[] = []
    const transport: typeof fetch = async (url, init) => {
      if (typeof init?.body !== 'string') throw new Error('Expected body')
      requests.push({ url: String(url), body: JSON.parse(init.body) })
      return String(url).endsWith('/count_tokens')
        ? Response.json({ input_tokens: 20 })
        : streamResponse()
    }
    const model = createMastraModelPort({ conversation, configuration, transport })
    const port = createContextSnapshotPort({
      model,
      readProject: async () => project,
      readCompletedTurns: async () => []
    })
    const snapshot = ok(await port.assemble(request()))
    const events = []
    for await (const event of model.stream({ snapshot, signal: new AbortController().signal }))
      events.push(event)
    expect(events.at(-1)).toMatchObject({ kind: 'finished', reason: 'complete' })
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests.at(-1)?.body)).toContain('Only the web app')
    expect(JSON.stringify(requests.at(-1)?.body)).not.toContain('Old desktop')
  })

  it('injects structured repository catalog fields into project-data only when non-empty', async () => {
    const base = snapshotInput({
      projectName: project.name,
      context: currentContext,
      memory: { kind: 'degraded', reason: 'unverified', records: [] },
      history: [],
      currentMessage: current,
      plan: null,
      model: configuration.model,
      templateVersion: CONTEXT_TEMPLATE_VERSION,
      outputTokens: 100
    })
    const withEmpty = snapshotInput({
      projectName: project.name,
      context: currentContext,
      repositoryItems: [],
      memory: { kind: 'degraded', reason: 'unverified', records: [] },
      history: [],
      currentMessage: current,
      plan: null,
      model: configuration.model,
      templateVersion: CONTEXT_TEMPLATE_VERSION,
      outputTokens: 100
    })
    expect(withEmpty).toEqual(base)
    expect(fingerprintModelInput(withEmpty)).toBe(fingerprintModelInput(base))
    expect(JSON.parse(base.messages[0]!.content)).not.toHaveProperty('repositories')

    const repoItem: WorkspaceRepositoryItem = WorkspaceRepositoryItemSchema.parse({
      repositoryId: randomUUID(),
      repositoryUrl: 'https://github.com/acme/mobile-app.git',
      canonicalCloneKey: 'github.com/acme/mobile-app',
      name: 'mobile-app',
      description: 'React Native workspace client',
      defaultBranch: 'main',
      roleHint: 'mobile'
    })
    const port = createContextSnapshotPort({
      readProject: async () => project,
      readRepositoryItems: async () => [repoItem],
      readCompletedTurns: async () => [],
      model: {
        async countTokens() {
          return { kind: 'ok', value: { tokens: 20, counterVersion: 'test' } }
        }
      }
    })
    const snapshot = ok(await port.assemble(request()))
    const payload = JSON.parse(snapshot.input.messages[0]!.content) as Record<string, unknown>
    expect(payload.repositories).toEqual([
      {
        repositoryId: repoItem.repositoryId,
        name: 'mobile-app',
        description: 'React Native workspace client',
        defaultBranch: 'main',
        roleHint: 'mobile'
      }
    ])
    expect(snapshot.input.messages[0]!.content).not.toContain('repositoryUrl')
    expect(snapshot.input.messages[0]!.content).not.toContain('canonicalCloneKey')
  })

  it('preserves byte-identical wire prefixes across turns when memory or selected plans change while keeping v3/v4 compatibility', () => {
    const turn1 = historyTurn('First user requirement', 1)
    const turn2 = historyTurn('Second user requirement', 3)
    const nextMessage = MessageSchema.parse({
      ...message(),
      id: randomUUID(),
      turnId: randomUUID(),
      text: 'Third user requirement',
      sequence: 5
    })
    const recall = (recordId: string, text: string): MemoryRecall => ({
      kind: 'available',
      mode: 'semantic',
      records: [
        {
          recordId,
          text,
          sources: [
            {
              subject: identity.subject,
              projectId: context.projectId,
              entryId: EntryIdSchema.parse(entryId),
              contextVersion: 2,
              source: { kind: 'manual' }
            }
          ]
        }
      ]
    })
    const selectedPlan = PlanVersionSchema.parse({
      planId: randomUUID(),
      version: 1,
      markdown: '# Plan v1',
      projectId: context.projectId,
      snapshotId: randomUUID(),
      attemptId: randomUUID(),
      contextVersion: 2,
      usage: { inputTokens: 10, outputTokens: 10 }
    })

    const wireTurn2 = providerMessages(
      snapshotInput({
        projectName: project.name,
        context: currentContext,
        memory: recall('rec-1', 'First dynamic memory recall'),
        history: turn1,
        currentMessage: turn2[0]!,
        plan: null,
        model: configuration.model,
        templateVersion: CONTINUATION_TEMPLATE_VERSION,
        outputTokens: 100,
        checkpoint: null
      })
    )
    const wireTurn3WithPlanAndDifferentMemory = providerMessages(
      snapshotInput({
        projectName: project.name,
        context: currentContext,
        memory: recall('rec-2', 'Completely different dynamic memory recall'),
        history: [...turn1, ...turn2],
        currentMessage: nextMessage,
        plan: selectedPlan,
        model: configuration.model,
        templateVersion: CONTINUATION_TEMPLATE_VERSION,
        outputTokens: 100,
        checkpoint: null
      })
    )
    const wireTurn3WithoutOptionalTurnContext = providerMessages(
      snapshotInput({
        projectName: project.name,
        context: currentContext,
        memory: { kind: 'degraded', reason: 'timeout', records: [] },
        history: [...turn1, ...turn2],
        currentMessage: nextMessage,
        plan: null,
        model: configuration.model,
        templateVersion: CONTINUATION_TEMPLATE_VERSION,
        outputTokens: 100,
        checkpoint: null
      })
    )

    // Wire messages[0..1] (frozen project-data + checkpoint + turn1 user & assistant) stay byte-identical across turns.
    expect(JSON.stringify(wireTurn3WithPlanAndDifferentMemory.slice(0, 2))).toBe(
      JSON.stringify(wireTurn2.slice(0, 2))
    )
    expect(JSON.stringify(wireTurn3WithoutOptionalTurnContext.slice(0, 4))).toBe(
      JSON.stringify(wireTurn3WithPlanAndDifferentMemory.slice(0, 4))
    )
    expect(wireTurn3WithoutOptionalTurnContext).toHaveLength(5)

    const legacyV3 = JSON.parse(
      snapshotInput({
        projectName: project.name,
        context: currentContext,
        memory: recall('legacy-m', 'Legacy inline memory'),
        history: [],
        currentMessage: current,
        plan: selectedPlan,
        model: configuration.model,
        templateVersion: LEGACY_CONTEXT_TEMPLATE_VERSION,
        outputTokens: 100
      }).messages[0]!.content
    ) as Record<string, unknown>
    const legacyV4 = JSON.parse(
      snapshotInput({
        projectName: project.name,
        context: currentContext,
        memory: { kind: 'degraded', reason: 'unverified', records: [] },
        history: [],
        currentMessage: current,
        plan: null,
        model: configuration.model,
        templateVersion: LEGACY_CONTINUATION_TEMPLATE_VERSION,
        outputTokens: 100,
        checkpoint: null
      }).messages[0]!.content
    ) as Record<string, unknown>
    expect(legacyV3).toHaveProperty('historicalPlan')
    expect(legacyV3).toHaveProperty('memory')
    expect(legacyV4).toHaveProperty('conversationCheckpoint', null)
    expect(legacyV4).toHaveProperty('memory')
  })
})
