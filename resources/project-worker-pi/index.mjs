import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic'
import { Harness, createRegistry, defineExtension, defineTool } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'

async function configuration(selection) {
  const [provider, modelId] = selection.split('/')
  const key = provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'
  const models = createModels({
    authContext: {
      env: async (name) => (name === key ? process.env[key] : undefined),
      fileExists: async () => false
    }
  })
  if (provider === 'openai') {
    models.setProvider(openaiProvider())
  }
  if (provider === 'anthropic') {
    models.setProvider(anthropicProvider())
  }
  if (!(await models.getAvailable(provider)).some((model) => model.id === modelId)) {
    throw new Error('Pi model or provider credentials unavailable')
  }
  return { models, model: { provider, modelId } }
}

export async function probe(selection) {
  await configuration(selection)
  const storage = await openNodeSqliteStorage(':memory:')
  await storage.close(context)
}

export async function execute(input) {
  const { models, model } = await configuration(input.selection)
  const registry = createRegistry()
  registry.install(
    defineExtension({
      name: 'orca-workspace',
      tools: input.tools.map(({ name, description, parameters, call }) =>
        defineTool({
          name,
          description,
          parameters,
          execute: async (args) => ({
            output: [{ type: 'text', text: await call(args) }],
            ...(name === 'submit_deliverable' && { control: { terminate: true } })
          })
        })
      )
    })
  )
  const storage = await openNodeSqliteStorage(input.database)
  const harness = await Harness.open(
    storage,
    { models, registry, settings: { toolExecution: 'sequential' } },
    context
  )
  try {
    const root = await harness.root(context, { agent: { model, cwd: input.cwd } })
    input.bind(root.id)
    await root.configure({ model }, context)
    const submission = await root.submit(
      {
        type: 'input',
        content: input.prompt,
        requestId: input.runId
      },
      context
    )
    const settled = await submission.wait(context)
    if (settled.status !== 'done') {
      throw new Error('Pi did not complete this input')
    }
  } finally {
    await harness.close(context)
  }
}
