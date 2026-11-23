import type { CommandSpec } from '../args'
import { GLOBAL_FLAGS } from '../args'

export const AGENT_LAUNCH_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'view-secret'],
    summary: 'Let the user view a saved credential in the current Orca chat',
    usage:
      'orca agent view-secret (--host <host> --account <login> --kind <token|password> | --name <filename>) --reason <purpose> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'reason', 'host', 'account', 'kind'],
    notes: [
      'The user chooses when to show the value. The command returns the status and credential name.'
    ]
  },
  {
    path: ['agent', 'use-secret'],
    summary: 'Run an approved server command with a saved credential',
    usage:
      'orca agent use-secret --name <credential> --reason <purpose> --program <absolute-path> [--argv <json-array>] [--env <variable>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'reason', 'program', 'argv', 'env'],
    notes: [
      'The current Orca chat asks the user to approve this executable, its arguments, and the credential delivery method.',
      'The program receives the credential on stdin by default. Pass --env to set a variable for this invocation.',
      'The tool reports the status and credential name. The program receives the plaintext value and must be trusted.'
    ]
  },
  {
    path: ['agent', 'request-secret'],
    summary: 'Ask for a credential in the current Orca chat and wait for the result',
    usage:
      'orca agent request-secret (--host <host> --account <login> --kind <token|password> | --name <filename>) --reason <purpose> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'name', 'reason', 'host', 'account', 'kind'],
    notes: [
      'Run from an Orca native chat on the execution host. The user enters the value in the secure chat form.',
      'Pass the credential name and purpose. The command returns its status and name.'
    ]
  },
  {
    path: ['agent', 'launch'],
    summary: 'Start an agent in an existing workspace, as a chat or a terminal per your settings',
    usage:
      'orca agent launch --agent <id> [--worktree <selector>] [--prompt <text>] [--model <id>] [--effort <level>] [--focus] [--retry-launch <operationId>] [--json]',
    allowedFlags: [
      ...GLOBAL_FLAGS,
      'agent',
      'worktree',
      'prompt',
      'model',
      'effort',
      'focus',
      'retry-launch'
    ],
    notes: [
      'Starts the agent the way a new agent tab does: as a chat when your Chat UI setting is on and the agent and host support it, otherwise as a terminal. The result says which (`outcome.kind`) and why (`receipt.detail`).',
      '--worktree defaults to the native folder workspace or worktree containing the current directory. For a new checkout with its agent, use `orca worktree create --agent`.',
      '--model takes a provider model id and --effort a reasoning effort for that model; --effort requires --model. They apply to either surface.',
      'The tab opens without switching focus; pass --focus to switch to it.',
      'If the launch reply is lost, re-issue the same command from the same directory on the same host with --retry-launch <operationId> from the error. Never retry as a fresh launch; older hosts require inspecting the workspace first.'
    ],
    examples: [
      'orca agent launch --agent codex --json',
      'orca agent launch --agent codex --model gpt-6-astra --effort high --prompt "Write the design doc" --json',
      'orca agent launch --agent claude --worktree path:/projects/myapp --focus'
    ]
  }
]
