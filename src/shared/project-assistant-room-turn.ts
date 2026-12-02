import type {
  OperationInput,
  ProjectAssistantBridge,
  Turn
} from '@orca-cloud/project-assistant-contract'

export function isActiveTurn(turn: Turn) {
  return ['queued', 'extracting', 'streaming'].includes(turn.attempt.state.kind)
}

export async function listRoomMessages(
  bridge: ProjectAssistantBridge,
  input: OperationInput<'listMessages'>
) {
  const result = await bridge.listMessages(input)
  if (input.includeActiveTurn && result.kind === 'error' && result.error.code === 'invalid-input') {
    const { includeActiveTurn: _, ...legacy } = input
    return bridge.listMessages(legacy)
  }
  return result
}
