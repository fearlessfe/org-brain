import type { ApiError } from '@orca-cloud/project-assistant-contract'

export function modelError(signal: AbortSignal, callerSignal: AbortSignal): ApiError {
  if (callerSignal.aborted)
    return { code: 'cancelled', message: 'Model request cancelled', retryable: false }
  if (signal.aborted)
    return { code: 'service-unavailable', message: 'Model request timed out', retryable: true }
  return { code: 'model-failed', message: 'Model request failed', retryable: true }
}

export const INVALID_MODEL_INPUT: ApiError = {
  code: 'invalid-input',
  message: 'Model input does not match the conversation',
  retryable: false
}
