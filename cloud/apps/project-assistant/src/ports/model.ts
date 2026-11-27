import type {
  ApiError,
  ContextPatch,
  ContextVersion,
  Message,
  ModelInput,
  Result,
  Snapshot,
  TurnMode,
  Usage
} from '@orca-cloud/project-assistant-contract'
import type { ResponseActivity } from '@orca-cloud/project-assistant-contract'

import type { ExecutionCheckout } from '@orca-cloud/project-assistant-contract'
export type { ExecutionCheckout }

export type Extraction =
  | {
      kind: 'none'
      mode: TurnMode
    }
  | {
      kind: 'patch'
      disposition: 'explicit' | 'proposal'
      baseVersion: number
      patch: ContextPatch
      mode: TurnMode
    }
export type ModelStreamEvent =
  | { kind: 'delta'; text: string }
  | { kind: 'activity'; activity: ResponseActivity }
  | { kind: 'finished'; reason: 'complete' | 'length'; usage: Usage }
  | { kind: 'error'; error: ApiError }

export interface ModelPort {
  extract(input: {
    message: Message
    context: ContextVersion
    signal: AbortSignal
  }): Promise<Result<{ extraction: Extraction; checkout?: ExecutionCheckout; usage: Usage }>>
  countTokens(input: {
    input: ModelInput
    signal: AbortSignal
  }): Promise<Result<{ tokens: number; counterVersion: string }>>
  stream(input: { snapshot: Snapshot; signal: AbortSignal }): AsyncIterable<ModelStreamEvent>
}
