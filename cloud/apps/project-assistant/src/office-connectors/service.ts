import type { Pool } from 'pg'
import {
  OfficeProviderSchema,
  OfficeConnectorOperation,
  type Identity,
  type OfficeConnectorInput,
  type OfficeConnectorResult,
  type PersonalConnectorItem
} from '@orca-cloud/project-assistant-contract'
import { domainResult, fail } from '../project-domain/domain-error.js'
import type { ModelConfiguration } from '../conversation-agent/model-configuration.js'
import { answerFromResults } from '../personal-connectors/answer.js'
import { Bot, dingCalendar, feishuCalendar, matches, wecomCalendar } from './calendar.js'
import { Directory, directoryMembers } from './directory.js'
import { OAuthTokens, type OfficeApps } from './oauth.js'
import { officeGrants } from './grants.js'
import { vendorRequest } from './http.js'

type Options = {
  pool: Pool
  issuer: string
  key: string
  apps?: OfficeApps
  transport?: typeof fetch
  model?: ModelConfiguration
  modelTransport?: typeof fetch
}

export function createOfficeConnectors(options: Options) {
  const { pool, issuer, key, apps = {} } = options
  const grants = officeGrants(pool, issuer, key, apps)
  const active = new Set<string>()

  async function execute(
    identity: Identity,
    input: OfficeConnectorInput
  ): Promise<OfficeConnectorResult> {
    const { subject, scope, conversationId, action } = input
    if (identity.issuer !== issuer || identity.subject !== subject) fail('not-found')
    async function access(managing = false) {
      const result = await pool.query<{ id: string; name: string; owner: boolean; status: string }>(
        `SELECT p.id,p.name,p.owner_subject=$2 AS owner,p.status
         FROM project_assistant.conversations c JOIN project_assistant.projects p ON p.id=c.project_id
         JOIN project_assistant.visible_room_members m ON m.conversation_id=c.id AND m.project_id=p.id
         WHERE c.id=$1 AND c.is_workspace_agent AND m.subject=$2`,
        [conversationId, subject]
      )
      const project = result.rows[0]
      if (!project) fail('not-found')
      if (scope === 'workspace') {
        if (managing && !project.owner) fail('forbidden')
        if (
          project.status !== 'active' &&
          !(project.owner && (action.kind === 'list' || action.kind === 'disconnect'))
        )
          fail('project-archived')
      }
      return project
    }
    const project = await access(action.kind !== 'list' && action.kind !== 'read')
    const workspace = scope === 'workspace'
    const owner = { scope, id: workspace ? project.id : subject }
    const catalog = async (): Promise<OfficeConnectorResult> =>
      OfficeConnectorOperation.output.parse({
        kind: 'officeCatalog',
        manage: !workspace || project.owner,
        workspaceName: project.name,
        available: OfficeProviderSchema.options.filter((p) =>
          workspace ? project.status === 'active' : p === 'wecom' || apps[p]
        ),
        accounts: await grants.list(owner),
        questions: !!options.model
      })
    if (action.kind === 'list') return catalog()
    const { provider } = action
    const connector = grants.connector(owner, provider)
    if (action.kind === 'disconnect') {
      await connector.disconnect(action.revision)
      return catalog()
    }
    if (active.has(subject) || active.size >= 24) fail('quota-exceeded')
    active.add(subject)
    try {
      const request = vendorRequest(options.transport ?? fetch)
      if (action.kind === 'authorize') return await grants.start(subject, action.provider)
      if (action.kind === 'confirm') {
        const { tokens, state } = await grants.confirm(
          subject,
          action.provider,
          action.pin,
          request
        )
        const calendar = await (action.provider === 'feishu' ? feishuCalendar : dingCalendar)(
          tokens.access,
          request
        )
        await access(true)
        await connector.save(calendar.label, tokens, state)
        return await catalog()
      }
      if (action.kind === 'connectDirectory') {
        const settings = Directory.parse(action)
        await directoryMembers(provider, settings, request)
        await access(true)
        await connector.save(settings.department, settings)
        return await catalog()
      }
      if (action.kind === 'connectBot') {
        const settings = Bot.parse(action)
        await wecomCalendar(settings, request)
        await access(true)
        await connector.save('', settings)
        return await catalog()
      }
      const { revision, filter, question } = action
      const current = async () => {
        await access()
        await connector.assertCurrent(revision)
      }
      const grant = await connector.read(revision, request)
      let items: PersonalConnectorItem[]
      if (workspace)
        items = await directoryMembers(provider, Directory.parse(grant), request, filter)
      else if (provider === 'wecom')
        items = matches(await wecomCalendar(Bot.parse(grant), request), filter)
      else {
        const calendar = await (provider === 'feishu' ? feishuCalendar : dingCalendar)(
          OAuthTokens.parse(grant).access,
          request
        )
        items = matches(calendar.items, filter)
      }
      await current()
      if (!question || !items.length) return { kind: 'results', items, answerFailed: false }
      if (!options.model) fail('unsupported-capability')
      const answer = await answerFromResults(
        options.model,
        options.modelTransport ?? fetch,
        provider + (workspace ? ' department members (names only)' : ' calendar (next 7 days)'),
        items,
        question
      ).catch(() => undefined)
      await current()
      return { kind: 'results', items, answer, answerFailed: !answer }
    } finally {
      active.delete(subject)
    }
  }

  return {
    callback: grants.callback,
    officeConnector: ({ identity, input }: { identity: Identity; input: OfficeConnectorInput }) =>
      domainResult(() => execute(identity, OfficeConnectorOperation.input.parse(input)))
  }
}
