import type { Identity, OperationInput } from '@orca-cloud/project-assistant-contract'
import type { Pool } from 'pg'
import { domainTransaction } from '../postgres/domain-transaction.js'
import { createConversation, listConversations } from './conversations.js'
import { domainResult } from './domain-error.js'
import { listMessages } from './messages.js'
import { createProject, listProjects, updateProject, type ArchiveGuard } from './projects.js'

export function createProjectDomain(options: {
  pool: Pool
  assertProjectCanArchive: ArchiveGuard
}) {
  function execute<T>(operation: Parameters<typeof domainTransaction<T>>[1]) {
    return domainResult(() => domainTransaction(options.pool, operation))
  }
  return {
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
    }) => execute((client) => createProject(client, identity, input)),
    updateProject: ({
      identity,
      input
    }: {
      identity: Identity
      input: OperationInput<'updateProject'>
    }) =>
      execute((client) => updateProject(client, identity, input, options.assertProjectCanArchive)),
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
    }) => execute((client) => createConversation(client, identity, input)),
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
