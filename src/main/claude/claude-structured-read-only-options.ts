// A read-only Claude session (a bot's look-around or tidy-up): every tool call is decided by Orca.
import type { HookCallback, Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import {
  allowsReadOnlyTools,
  LOOK_AROUND_DISALLOWED_TOOLS,
  lookAroundToolDecision,
  type ReadOnlySessionMode,
  REPLY_ONLY_REFUSAL
} from '../bots/bot-look-around-policy'

const READ_ONLY_ASK_REFUSAL =
  'This call needs a confirmation that no one can give in this run. Carry on without it, and do not retry it outside the sandbox.'

/** Claude still asks past the hook's allow (an unsandboxed retry, a safety check on a network
 *  path). A read-only run has no one to answer, and the model controls what raises those asks
 *  (`dangerouslyDisableSandbox`, the paths it reads), so every ask is refused, never approved. */
export function claudeReadOnlyAskRefusal(mode: ReadOnlySessionMode): string {
  return allowsReadOnlyTools(mode) ? READ_ONLY_ASK_REFUSAL : REPLY_ONLY_REFUSAL
}

/** An SDK hook beats the user's allow rules and full access, and covers MCP tools. */
function preToolUse(mode: ReadOnlySessionMode): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== 'PreToolUse') {
      return {}
    }
    const answer = allowsReadOnlyTools(mode)
      ? lookAroundToolDecision(input.tool_name, input.tool_input, mode)
      : { decision: 'deny' as const, reason: REPLY_ONLY_REFUSAL }
    return {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: answer.decision,
        ...(answer.decision === 'deny' ? { permissionDecisionReason: answer.reason } : {})
      }
    }
  }
}

export const claudeReadOnlyPreToolUse: HookCallback = preToolUse('look-around')

export type ClaudeReadOnlyOptions = Pick<
  ClaudeAgentSdkOptions,
  'hooks' | 'disallowedTools' | 'tools' | 'strictMcpConfig' | 'settings' | 'persistSession'
>

/** Read-only workers additionally block `.mcp.json` and external hooks while keeping read tools;
 *  reply-only runs also turn built-in tools and transcript persistence off. */
export function claudeReadOnlyOptions(
  mode: ReadOnlySessionMode = 'look-around'
): ClaudeReadOnlyOptions {
  const guarded = {
    hooks: { PreToolUse: [{ hooks: [preToolUse(mode)] }] },
    disallowedTools: [...LOOK_AROUND_DISALLOWED_TOOLS]
  }
  switch (mode) {
    case 'look-around':
      return guarded
    case 'read-only-worker':
      return {
        ...guarded,
        strictMcpConfig: true,
        settings: { disableAllHooks: true }
      }
    case 'reply-only':
      return {
        ...guarded,
        tools: [],
        strictMcpConfig: true,
        settings: { disableAllHooks: true },
        persistSession: false
      }
  }
}
