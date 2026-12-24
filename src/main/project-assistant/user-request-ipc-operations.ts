import { OperationSchemas } from '@orca-cloud/project-assistant-contract'
import type { ProjectAssistantClient } from './project-assistant-client'
import { parseInput } from './client-protocol'

export function userRequestIpcOperations(
  client: ProjectAssistantClient
): Record<string, (raw: unknown) => Promise<unknown>> {
  return {
    getUserRequestCapability: (raw) =>
      client.bridge.getUserRequestCapability(
        parseInput(OperationSchemas.getUserRequestCapability.input, raw)
      ),
    getUserRequest: (raw) =>
      client.bridge.getUserRequest(parseInput(OperationSchemas.getUserRequest.input, raw)),
    answerUserRequest: (raw) =>
      client.bridge.answerUserRequest(parseInput(OperationSchemas.answerUserRequest.input, raw)),
    officeConnector: (raw) =>
      client.bridge.officeConnector(parseInput(OperationSchemas.officeConnector.input, raw)),
    personalConnector: (raw) =>
      client.bridge.personalConnector(parseInput(OperationSchemas.personalConnector.input, raw)),
    getSecretCapability: (raw) =>
      client.bridge.getSecretCapability(
        parseInput(OperationSchemas.getSecretCapability.input, raw)
      ),
    getSecretRequest: (raw) =>
      client.bridge.getSecretRequest(parseInput(OperationSchemas.getSecretRequest.input, raw)),
    submitSecret: (raw) =>
      client.bridge.submitSecret(parseInput(OperationSchemas.submitSecret.input, raw)),
    resolveSecretRequest: (raw) =>
      client.bridge.resolveSecretRequest(
        parseInput(OperationSchemas.resolveSecretRequest.input, raw)
      )
  }
}
