import type { IpcMain, IpcMainInvokeEvent } from 'electron'
import {
  AuthOperationSchemas,
  OperationSchemas,
  WatchProjectSchema,
  type Result,
  type ProjectChange,
  WatchTurnSchema
} from '@orca-cloud/project-assistant-contract'
import {
  PROJECT_ASSISTANT_IPC,
  SubscriptionIdSchema,
  SubscriptionRequestSchema,
  isTerminalTurnEvent
} from '../../shared/project-assistant-ipc'
import { planWorkIpcOperations } from './plan-work-ipc-operations'
import type { ProjectAssistantClient } from './project-assistant-client'
import { clientError, failure, parseInput, resultOf } from './client-protocol'

export function registerProjectAssistantIpc(input: {
  ipcMain: Pick<IpcMain, 'handle' | 'removeHandler'>
  client: ProjectAssistantClient | null
  authorizeSender(event: IpcMainInvokeEvent): boolean
}) {
  const client = input.client
  const channels = PROJECT_ASSISTANT_IPC
  const owners = new Map<
    number,
    {
      event: IpcMainInvokeEvent
      cleanup(): void
      onNavigate(details?: { isMainFrame?: boolean; isSameDocument?: boolean }): void
    }
  >()
  const watches = new Map<string, { owner: number; unsubscribe(): void }>()
  const pending = new Map<string, number>()
  const methods: Record<string, (raw: unknown) => Promise<unknown>> = client
    ? {
        getSession: (raw) =>
          client.bridge.getSession(parseInput(AuthOperationSchemas.getSession.input, raw)),
        getUserRequestCapability: (raw) =>
          client.bridge.getUserRequestCapability(
            parseInput(OperationSchemas.getUserRequestCapability.input, raw)
          ),
        getUserRequest: (raw) =>
          client.bridge.getUserRequest(parseInput(OperationSchemas.getUserRequest.input, raw)),
        answerUserRequest: (raw) =>
          client.bridge.answerUserRequest(
            parseInput(OperationSchemas.answerUserRequest.input, raw)
          ),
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
          ),
        signIn: (raw) => client.bridge.signIn(parseInput(AuthOperationSchemas.signIn.input, raw)),
        signUp: (raw) => client.bridge.signUp(parseInput(AuthOperationSchemas.signUp.input, raw)),
        signOut: (raw) =>
          client.bridge.signOut(parseInput(AuthOperationSchemas.signOut.input, raw)),
        requestPasswordReset: (raw) =>
          client.bridge.requestPasswordReset(
            parseInput(AuthOperationSchemas.requestPasswordReset.input, raw)
          ),
        updatePassword: (raw) =>
          client.bridge.updatePassword(parseInput(AuthOperationSchemas.updatePassword.input, raw)),
        listProjects: (raw) =>
          client.bridge.listProjects(parseInput(OperationSchemas.listProjects.input, raw)),
        createProject: (raw) =>
          client.bridge.createProject(parseInput(OperationSchemas.createProject.input, raw)),
        updateProject: (raw) =>
          client.bridge.updateProject(parseInput(OperationSchemas.updateProject.input, raw)),
        listConversations: (raw) =>
          client.bridge.listConversations(
            parseInput(OperationSchemas.listConversations.input, raw)
          ),
        createConversation: (raw) =>
          client.bridge.createConversation(
            parseInput(OperationSchemas.createConversation.input, raw)
          ),
        getTurnSnapshot: (raw) =>
          client.bridge.getTurnSnapshot(parseInput(OperationSchemas.getTurnSnapshot.input, raw)),
        getMessage: (raw) =>
          client.bridge.getMessage(parseInput(OperationSchemas.getMessage.input, raw)),
        listMessages: (raw) =>
          client.bridge.listMessages(parseInput(OperationSchemas.listMessages.input, raw)),
        submitTurn: (raw) =>
          client.bridge.submitTurn(parseInput(OperationSchemas.submitTurn.input, raw)),
        getTurn: (raw) => client.bridge.getTurn(parseInput(OperationSchemas.getTurn.input, raw)),
        retryTurn: (raw) =>
          client.bridge.retryTurn(parseInput(OperationSchemas.retryTurn.input, raw)),
        cancelTurn: (raw) =>
          client.bridge.cancelTurn(parseInput(OperationSchemas.cancelTurn.input, raw)),
        getContext: (raw) =>
          client.bridge.getContext(parseInput(OperationSchemas.getContext.input, raw)),
        getMemoryStatus: (raw) =>
          client.bridge.getMemoryStatus(parseInput(OperationSchemas.getMemoryStatus.input, raw)),
        patchContext: (raw) =>
          client.bridge.patchContext(parseInput(OperationSchemas.patchContext.input, raw)),
        restoreContext: (raw) =>
          client.bridge.restoreContext(parseInput(OperationSchemas.restoreContext.input, raw)),
        listProposals: (raw) =>
          client.bridge.listProposals(parseInput(OperationSchemas.listProposals.input, raw)),
        resolveProposal: (raw) =>
          client.bridge.resolveProposal(parseInput(OperationSchemas.resolveProposal.input, raw)),
        listPlans: (raw) =>
          client.bridge.listPlans(parseInput(OperationSchemas.listPlans.input, raw)),
        listPlanVersions: (raw) =>
          client.bridge.listPlanVersions(parseInput(OperationSchemas.listPlanVersions.input, raw)),
        ...planWorkIpcOperations(client),
        getPlanVersion: (raw) =>
          client.bridge.getPlanVersion(parseInput(OperationSchemas.getPlanVersion.input, raw)),
        getSnapshot: (raw) =>
          client.bridge.getSnapshot(parseInput(OperationSchemas.getSnapshot.input, raw))
      }
    : {}
  function clearOwner(id: number) {
    const owner = owners.get(id)
    owner?.event.sender.removeListener('destroyed', owner.cleanup)
    owner?.event.sender.removeListener('render-process-gone', owner.cleanup)
    owner?.event.sender.removeListener('did-start-navigation', owner.onNavigate)
    owners.delete(id)
    for (const [key, watch] of watches) {
      if (watch.owner === id) {
        watch.unsubscribe()
        watches.delete(key)
      }
    }
    for (const [key, owner] of pending) {
      if (owner === id) {
        pending.delete(key)
      }
    }
  }
  function permitted(event: IpcMainInvokeEvent) {
    try {
      return (
        !event.sender.isDestroyed() &&
        event.senderFrame === event.sender.mainFrame &&
        input.authorizeSender(event)
      )
    } catch {
      return false
    }
  }
  function authorize(event: IpcMainInvokeEvent) {
    if (!permitted(event)) {
      throw clientError('unauthenticated', 'Unauthorized project assistant sender')
    }
    if (!client) {
      throw clientError('unsupported-capability', 'Project assistant is not configured')
    }
    if (!owners.has(event.sender.id)) {
      const cleanup = () => clearOwner(event.sender.id)
      const onNavigate = (details?: { isMainFrame?: boolean; isSameDocument?: boolean }) => {
        if (!details || (details.isMainFrame && !details.isSameDocument)) {
          cleanup()
        }
      }
      owners.set(event.sender.id, { event, cleanup, onNavigate })
      event.sender.on('destroyed', cleanup)
      event.sender.on('render-process-gone', cleanup)
      event.sender.on('did-start-navigation', onNavigate)
    }
    return client
  }
  input.ipcMain.handle(channels.invoke, async (event, name: unknown, raw: unknown) => {
    try {
      authorize(event)
      if (typeof name !== 'string' || !Object.hasOwn(methods, name)) {
        throw clientError('invalid-input', 'Unknown project assistant operation')
      }
      return await methods[name](raw)
    } catch (error) {
      return failure(error)
    }
  })
  function registerWatch<T>(
    channel: string,
    subscribe: (
      client: ProjectAssistantClient,
      raw: unknown,
      listener: (value: Result<T>) => void
    ) => Promise<Result<{ unsubscribe(): void }>>,
    terminal: (value: T) => boolean
  ) {
    input.ipcMain.handle(channel, (event, raw: unknown) =>
      resultOf(async () => {
        const authorizedClient = authorize(event)
        const request = SubscriptionRequestSchema.parse(raw)
        const key = `${event.sender.id}:${request.subscriptionId}`
        if (watches.size + pending.size >= 64) {
          throw clientError('quota-exceeded', 'Too many event subscriptions')
        }
        if (watches.has(key) || pending.has(key)) {
          throw clientError('invalid-input', 'Duplicate subscription')
        }
        pending.set(key, event.sender.id)
        let finished = false
        try {
          const result = await subscribe(authorizedClient, request.input, (value) => {
            if ((pending.has(key) || watches.has(key)) && permitted(event)) {
              event.sender.send(channels.event, {
                subscriptionId: request.subscriptionId,
                result: value
              })
            }
            if (value.kind === 'error' || terminal(value.value)) {
              finished = true
              watches.get(key)?.unsubscribe()
              watches.delete(key)
            }
          })
          if (result.kind === 'error') {
            throw clientError(result.error.code, result.error.message, result.error.retryable)
          }
          if (finished) {
            result.value.unsubscribe()
            return { subscriptionId: request.subscriptionId }
          }
          if (!pending.has(key) || !permitted(event)) {
            result.value.unsubscribe()
            throw clientError('cancelled', 'Subscription cancelled')
          }
          watches.set(key, { owner: event.sender.id, unsubscribe: result.value.unsubscribe })
          return { subscriptionId: request.subscriptionId }
        } finally {
          pending.delete(key)
        }
      })
    )
  }
  registerWatch(
    channels.watchTurn,
    (client, raw, listener) => client.bridge.watchTurn(WatchTurnSchema.parse(raw), listener),
    isTerminalTurnEvent
  )
  registerWatch<ProjectChange>(
    channels.watchProject,
    (client, raw, listener) => client.bridge.watchProject(WatchProjectSchema.parse(raw), listener),
    () => false
  )
  input.ipcMain.handle(channels.unwatch, (event, raw: unknown) =>
    resultOf(async () => {
      authorize(event)
      const id = SubscriptionIdSchema.parse(raw)
      const key = `${event.sender.id}:${id}`
      pending.delete(key)
      watches.get(key)?.unsubscribe()
      watches.delete(key)
      return null
    })
  )
  input.ipcMain.handle(channels.subscribeSession, (event) =>
    resultOf(async () => {
      authorize(event)
      return null
    })
  )
  const stopSession = client?.bridge.onSessionChanged((session) => {
    for (const { event } of owners.values()) {
      if (permitted(event)) {
        event.sender.send(channels.session, session)
      } else {
        clearOwner(event.sender.id)
      }
    }
    if (session.kind === 'signed-out') {
      for (const watch of watches.values()) {
        watch.unsubscribe()
      }
      watches.clear()
      pending.clear()
    }
  })
  return () => {
    stopSession?.()
    for (const id of owners.keys()) {
      clearOwner(id)
    }
    for (const channel of [
      channels.invoke,
      channels.watchTurn,
      channels.watchProject,
      channels.unwatch,
      channels.subscribeSession
    ]) {
      input.ipcMain.removeHandler(channel)
    }
  }
}
