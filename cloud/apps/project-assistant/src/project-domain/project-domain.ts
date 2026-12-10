import type { Identity, OperationInput } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import type { AccountDirectory } from '../identity/account-directory.js'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { createConversation, listConversations } from './conversations.js'
import { domainResult } from './domain-error.js'
import { getMessage, getMessageImage, listMessages } from './messages.js'
import {
  cancelLocalDispatch,
  confirmLocalDispatch,
  getLocalDispatch,
  listConversationLocalDispatches,
  proposeFollowUpModifyDispatch,
  retryLocalDispatch,
  shareLocalDispatchResult
} from './local-dispatches.js'
import {
  acceptProjectInvitation,
  createProjectInvitation,
  listProjectInvitations,
  revokeProjectInvitation
} from './project-invitations.js'
import {
  listProjectMembers,
  listProjectRoomMembers,
  removeProjectMember,
  revokeProjectRoomAccess,
  updateProjectMemberRole
} from './project-members.js'
import {
  createProject,
  listProjectRepositories,
  listProjects,
  updateProject,
  updateProjectRepositoryItems,
  type ArchiveGuard,
  type ProjectChangeRecorder
} from './projects.js'

export function createProjectDomain(options: {
  pool: Pool
  assertProjectCanArchive: ArchiveGuard
  recordChange?: ProjectChangeRecorder
  directory?: Pick<AccountDirectory, 'get'>
  multiMemberExecutionEnabled?: boolean
}) {
  function execute<T>(operation: Parameters<typeof domainTransaction<T>>[1]) {
    return domainResult(() => domainTransaction(options.pool, operation))
  }
  return {
    getMessage: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getMessage'>
    }) => execute((client) => getMessage(client, identity, input)),
    getMessageImage: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getMessageImage'>
    }) => execute((client) => getMessageImage(client, identity, input)),
    listProjects: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'listProjects'>
    }) => execute((client) => listProjects(client, identity, input)),
    createProject: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'createProject'>
    }) => execute((client) => createProject(client, identity, input, options.recordChange)),
    updateProject: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'updateProject'>
    }) =>
      execute((client) =>
        updateProject(
          client,
          identity,
          input,
          options.assertProjectCanArchive,
          options.recordChange
        )
      ),
    listProjectRepositories: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'listProjectRepositories'>
    }) => execute((client) => listProjectRepositories(client, identity, input)),
    updateProjectRepositoryItems: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'updateProjectRepositoryItems'>
    }) =>
      execute((client) =>
        updateProjectRepositoryItems(client, identity, input, options.recordChange)
      ),
    listProjectMembers: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'listProjectMembers'>
    }) => execute((client) => listProjectMembers(client, identity, input)),
    updateProjectMemberRole: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'updateProjectMemberRole'>
    }) =>
      execute((client) =>
        updateProjectMemberRole(
          client,
          identity,
          input,
          options.recordChange,
          options.multiMemberExecutionEnabled
        )
      ),
    removeProjectMember: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'removeProjectMember'>
    }) => execute((client) => removeProjectMember(client, identity, input, options.recordChange)),
    createProjectInvitation: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'createProjectInvitation'>
    }) =>
      execute((client) =>
        createProjectInvitation(
          client,
          identity,
          input,
          options.recordChange,
          options.multiMemberExecutionEnabled
        )
      ),
    listProjectInvitations: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'listProjectInvitations'>
    }) => execute((client) => listProjectInvitations(client, identity, input)),
    revokeProjectInvitation: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'revokeProjectInvitation'>
    }) =>
      execute((client) => revokeProjectInvitation(client, identity, input, options.recordChange)),
    acceptProjectInvitation: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'acceptProjectInvitation'>
    }) =>
      domainResult(() =>
        acceptProjectInvitation({
          pool: options.pool,
          identity,
          input,
          directory: options.directory,
          recordChange: options.recordChange,
          multiMemberExecutionEnabled: options.multiMemberExecutionEnabled
        })
      ),
    listProjectRoomMembers: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'listProjectRoomMembers'>
    }) => execute((client) => listProjectRoomMembers(client, identity, input)),
    revokeProjectRoomAccess: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'revokeProjectRoomAccess'>
    }) =>
      execute((client) => revokeProjectRoomAccess(client, identity, input, options.recordChange)),
    listConversations: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'listConversations'>
    }) => execute((client) => listConversations(client, identity, input)),
    createConversation: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'createConversation'>
    }) => execute((client) => createConversation(client, identity, input, options.recordChange)),
    listMessages: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'listMessages'>
    }) => execute((client) => listMessages(client, identity, input)),
    listConversationLocalDispatches: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'listConversationLocalDispatches'>
    }) => execute((client) => listConversationLocalDispatches(client, identity, input)),
    getLocalDispatch: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'getLocalDispatch'>
    }) => execute((client) => getLocalDispatch(client, identity, input)),
    confirmLocalDispatch: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'confirmLocalDispatch'>
    }) => execute((client) => confirmLocalDispatch(client, identity, input, options.recordChange)),
    cancelLocalDispatch: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'cancelLocalDispatch'>
    }) => execute((client) => cancelLocalDispatch(client, identity, input, options.recordChange)),
    retryLocalDispatch: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'retryLocalDispatch'>
    }) => execute((client) => retryLocalDispatch(client, identity, input, options.recordChange)),
    shareLocalDispatchResult: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'shareLocalDispatchResult'>
    }) =>
      execute((client) => shareLocalDispatchResult(client, identity, input, options.recordChange)),
    proposeFollowUpModifyDispatch: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'proposeFollowUpModifyDispatch'>
    }) =>
      execute((client) =>
        proposeFollowUpModifyDispatch(client, identity, input, options.recordChange)
      )
  }
}
export type ProjectDomain = ReturnType<typeof createProjectDomain>
