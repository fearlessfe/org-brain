import type { Identity, OperationInput } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { createConversation, listConversations } from './conversations.js'
import { domainResult } from './domain-error.js'
import { getMessage, getMessageImage, listMessages } from './messages.js'
import {
  createProject,
  listProjects,
  updateProject,
  type ArchiveGuard,
  type ProjectChangeRecorder
} from './projects.js'

export function createProjectDomain(options: {
  pool: Pool
  assertProjectCanArchive: ArchiveGuard
  recordChange?: ProjectChangeRecorder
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
    }) => execute((client) => listMessages(client, identity, input))
  }
}
export type ProjectDomain = ReturnType<typeof createProjectDomain>
