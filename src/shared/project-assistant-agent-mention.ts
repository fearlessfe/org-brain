import { RoomCliAgents, type RoomCliIntent } from '@orca-cloud/project-assistant-contract'

export type RoomCliAgent = RoomCliIntent['stages'][number]['agent']
type ReportedHost = {
  capabilities?: {
    agents?: readonly string[]
    temporaryWorkspaceAgents?: readonly string[]
  } | null
  roomStageAgents?: readonly string[] | null
} | null

export type AgentMention = {
  atIndex: number
  query: string
}

const NAME_RUN = /[@＠]([\p{L}\p{M}\p{N}_-]*)$/u
const WORD_START = /[\s\p{Ps}\p{Script=Han},、，。？！：،]/u
const DIRECTIVE_START = new RegExp(`^@(?:host|${RoomCliAgents.join('|')})\\b`, 'i')

/** The `@query` being typed at `caret`; an `@` inside a word, as in an email address, is not one. */
export function findAgentMention(value: string, caret: number): AgentMention | null {
  const beforeCaret = value.slice(0, caret)
  const match = NAME_RUN.exec(beforeCaret)
  if (!match) {
    return null
  }
  const atIndex = beforeCaret.length - match[0].length
  if (atIndex > 0 && !WORD_START.test(value[atIndex - 1] ?? '')) {
    return null
  }
  const query = match[1] ?? ''
  return matchingRoomCliAgents(RoomCliAgents, query).length ? { atIndex, query } : null
}

/** The agents an `@` directive can name on `host`: those it reports, in the contract's order. */
export function callableRoomCliAgents(host: ReportedHost): RoomCliAgent[] {
  const reported = new Set<string>([
    ...(host?.capabilities?.agents ?? []),
    ...(host?.capabilities?.temporaryWorkspaceAgents ?? []),
    ...(host?.roomStageAgents ?? [])
  ])
  return RoomCliAgents.filter((agent) => reported.has(agent))
}

export function startsWithRoomCliDirective(text: string): boolean {
  return DIRECTIVE_START.test(text)
}

/** The agents matching what the user typed after `@`. */
export function matchingRoomCliAgents(
  agents: readonly RoomCliAgent[],
  query: string
): RoomCliAgent[] {
  return agents.filter((agent) => agent.startsWith(query.toLowerCase()))
}

/** Puts `@agent ` where the service reads a directive, keeping everything else the user typed. */
export function applyAgentMention(
  value: string,
  mention: AgentMention,
  agent: RoomCliAgent
): { value: string; caret: number } {
  const directive = `@${agent} `
  const lead = value.slice(0, mention.atIndex)
  const rest = value.slice(mention.atIndex + 1 + mention.query.length)
  if (!lead.trim() || (lead.endsWith('\n') && startsWithRoomCliDirective(lead.trimStart()))) {
    return { value: `${lead}${directive}${rest}`, caret: mention.atIndex + directive.length }
  }
  if (startsWithRoomCliDirective(lead.trimStart())) {
    const cut = `${lead.trimEnd()}\n`
    return { value: `${cut}${directive}${rest.trimStart()}`, caret: cut.length + directive.length }
  }
  const message = [lead.trimEnd(), rest.trimStart()].filter(Boolean).join(' ')
  return { value: directive + message, caret: directive.length }
}
