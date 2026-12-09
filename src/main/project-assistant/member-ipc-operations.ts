import { OperationSchemas } from '@orca-cloud/project-assistant-contract'
import type { ProjectAssistantClient } from './project-assistant-client'
import { parseInput } from './client-protocol'

export function memberIpcOperations(
  client: ProjectAssistantClient
): Record<string, (raw: unknown) => Promise<unknown>> {
  return {
    listProjectMembers: (raw) =>
      client.bridge.listProjectMembers(parseInput(OperationSchemas.listProjectMembers.input, raw)),
    updateProjectMemberRole: (raw) =>
      client.bridge.updateProjectMemberRole(
        parseInput(OperationSchemas.updateProjectMemberRole.input, raw)
      ),
    removeProjectMember: (raw) =>
      client.bridge.removeProjectMember(
        parseInput(OperationSchemas.removeProjectMember.input, raw)
      ),
    createProjectInvitation: (raw) =>
      client.bridge.createProjectInvitation(
        parseInput(OperationSchemas.createProjectInvitation.input, raw)
      ),
    listProjectInvitations: (raw) =>
      client.bridge.listProjectInvitations(
        parseInput(OperationSchemas.listProjectInvitations.input, raw)
      ),
    revokeProjectInvitation: (raw) =>
      client.bridge.revokeProjectInvitation(
        parseInput(OperationSchemas.revokeProjectInvitation.input, raw)
      ),
    acceptProjectInvitation: (raw) =>
      client.bridge.acceptProjectInvitation(
        parseInput(OperationSchemas.acceptProjectInvitation.input, raw)
      ),
    listProjectRoomMembers: (raw) =>
      client.bridge.listProjectRoomMembers(
        parseInput(OperationSchemas.listProjectRoomMembers.input, raw)
      ),
    revokeProjectRoomAccess: (raw) =>
      client.bridge.revokeProjectRoomAccess(
        parseInput(OperationSchemas.revokeProjectRoomAccess.input, raw)
      )
  }
}
