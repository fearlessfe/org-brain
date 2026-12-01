import { translate } from '@/i18n/i18n'
import { copyConnectionDetails, type ConnectionCopyResult } from './connection-clipboard'
import type {
  OperationInput,
  ProjectAssistantBridge,
  PlanVersion,
  WorkAction
} from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type { AssistantRuntime } from './assistant-runtime'

export async function getPlanWorkWithDelivery(
  bridge: ProjectAssistantBridge,
  input: OperationInput<'getPlanWork'>
) {
  const withRepository = await bridge.getPlanWork({
    ...input,
    includeGitDelivery: true,
    includeDeliverySnapshot: true,
    includeDeliveryRepository: true
  })
  if (withRepository.kind !== 'error' || withRepository.error.code !== 'invalid-input') {
    return withRepository
  }
  const snapshot = await bridge.getPlanWork({
    ...input,
    includeGitDelivery: true,
    includeDeliverySnapshot: true
  })
  if (snapshot.kind !== 'error' || snapshot.error.code !== 'invalid-input') {
    return snapshot
  }
  const result = await bridge.getPlanWork({ ...input, includeGitDelivery: true })
  return result.kind === 'error' && result.error.code === 'invalid-input'
    ? bridge.getPlanWork(input)
    : result
}

export function createAssistantPlanWork(runtime: AssistantRuntime) {
  const { get, set, bridge } = runtime
  const loadPlanWork = (more = false) => {
    const selection = get().planSelection
    if (!selection) {
      return Promise.resolve()
    }
    const previous = get().planWork
    const existing =
      previous.kind === 'ready' && previous.value.planId === selection.planId
        ? previous.value
        : null
    const page = more ? existing : null
    return runtime.read(
      'planWork',
      async () => {
        const result = await getPlanWorkWithDelivery(bridge, {
          planId: selection.planId,
          before: page?.nextBefore ?? undefined
        })
        if (result.kind === 'error') {
          return result
        }
        if (page) {
          const seen = new Set(page.events.map((event) => event.revision))
          return {
            kind: 'ok' as const,
            value: {
              ...result.value,
              planId: selection.planId,
              events: [
                ...page.events,
                ...result.value.events.filter((event) => !seen.has(event.revision))
              ]
            }
          }
        }
        return {
          kind: 'ok' as const,
          value: {
            ...result.value,
            planId: selection.planId
          }
        }
      },
      (planWork) => set({ planWork })
    )
  }
  const updatePlanWork = async (
    version: PlanVersion,
    expectedRevision: number,
    action: WorkAction
  ) => {
    const ok = await runtime.mutate(
      'update-plan-work',
      () =>
        bridge.updatePlanWork({
          planId: version.planId,
          version: version.version,
          expectedRevision,
          requestId: createBrowserUuid(),
          action
        }),
      () => {}
    )
    if (get().planSelection?.planId === version.planId) {
      await loadPlanWork()
    }
    return ok
  }
  const copyExecutionConnection = async (
    version: PlanVersion,
    expectedRevision: number
  ): Promise<ConnectionCopyResult | null> => {
    const inConversation = runtime.capture('conversation')
    const current = () => inConversation() && get().planSelection?.planId === version.planId
    let copied: ConnectionCopyResult | null = null
    await runtime.mutate(
      'connect-execution-agent',
      async () => {
        const result = await bridge.connectExecutionAgent({
          planId: version.planId,
          expectedRevision
        })
        if (result.kind === 'error') {
          return result
        }
        if (!current()) {
          return {
            kind: 'error' as const,
            error: {
              code: 'cancelled' as const,
              message: translate('projectAssistant.selectionChanged', 'Selection changed'),
              retryable: false
            }
          }
        }
        return { kind: 'ok' as const, value: await copyConnectionDetails(result.value) }
      },
      (result) => {
        copied = result
      },
      'conversation'
    )
    return current() ? copied : null
  }
  return { loadPlanWork, updatePlanWork, copyExecutionConnection }
}
