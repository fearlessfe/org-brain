import type { WorkspaceRepositoryItem } from '@orca-cloud/project-assistant-contract'

export type RoomTaskDestination =
  | { kind: 'project-folder' }
  | { kind: 'temporary' }
  | { kind: 'repository'; repositoryId: WorkspaceRepositoryItem['repositoryId'] }

export type RoomTaskLocation = { hostId: string; destination: RoomTaskDestination }

export function destinationKey(destination: RoomTaskDestination) {
  return destination.kind === 'repository'
    ? `repository:${destination.repositoryId}`
    : destination.kind
}

export function workspaceForDestination(destination: RoomTaskDestination) {
  switch (destination.kind) {
    case 'project-folder':
      return { projectWorkspace: true }
    case 'temporary':
      return { temporaryWorkspace: true }
    case 'repository':
      return { repositoryId: destination.repositoryId }
  }
}
