import { RoomCliAgents, type RoomCliIntent } from '@orca-cloud/project-assistant-contract'

type RoomCliAgent = RoomCliIntent['stages'][number]['agent']
type ReportedHost = {
  label?: string
  capabilities?: { agents?: readonly string[] } | null
  roomStageAgents?: readonly string[] | null
} | null

export type AgentMention = {
  atIndex: number
  query: string
  /** The text before the `@` on its own line. */
  linePrefix: string
}

const NAME_RUN = /@([\p{L}\p{M}\p{N}_-]*)$/u
const WORD_START = /[\s\p{Ps},、，،]/u
const DIRECTIVE_START = new RegExp(`^@(?:host|${RoomCliAgents.join('|')})\\b`, 'i')
const HOST_LINE = /^@host\s[^\n]*(?:\n|$)/i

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
  return {
    atIndex,
    query: match[1] ?? '',
    linePrefix: value.slice(value.lastIndexOf('\n', atIndex - 1) + 1, atIndex)
  }
}

/** The agents an `@` directive can name on `host`: those it reports, in the contract's order. */
export function callableRoomCliAgents(host: ReportedHost): RoomCliAgent[] {
  const reported = new Set<string>([
    ...(host?.capabilities?.agents ?? []),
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
  if (mention.linePrefix.trim() === '') {
    return { value: `${lead}${directive}${rest}`, caret: mention.atIndex + directive.length }
  }
  if (startsWithRoomCliDirective(value.trimStart())) {
    const cut = `${lead.trimEnd()}\n`
    return { value: `${cut}${directive}${rest.trimStart()}`, caret: cut.length + directive.length }
  }
  const message = lead.trimEnd() === '' ? rest.trimStart() : `${lead.trimEnd()} ${rest.trimStart()}`
  const hostLine = HOST_LINE.exec(message)?.[0]
  const head = hostLine === undefined ? '' : hostLine.endsWith('\n') ? hostLine : `${hostLine}\n`
  return {
    value: `${head}${directive}${message.slice(hostLine?.length ?? 0)}`,
    caret: head.length + directive.length
  }
}
