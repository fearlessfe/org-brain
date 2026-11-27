import type {
  OperationInput,
  ProjectAssistantBridge,
  PlanVersion,
  WorkAction
} from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { translate } from '@/i18n/i18n'
import type { AssistantRuntime } from './assistant-runtime'

export async function getPlanWorkWithDelivery(
  bridge: ProjectAssistantBridge,
  input: OperationInput<'getPlanWork'>
) {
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
    const page =
      more && previous.kind === 'ready' && previous.value.planId === selection.planId
        ? previous.value
        : null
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
        return {
          kind: 'ok' as const,
          value: {
            ...result.value,
            planId: selection.planId,
            events: page ? [...page.events, ...result.value.events] : result.value.events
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
  const copyExecutionConnection = (version: PlanVersion, expectedRevision: number) =>
    runtime.mutate(
      'connect-execution-agent',
      async () => {
        const result = await bridge.connectExecutionAgent({
          planId: version.planId,
          expectedRevision
        })
        if (result.kind === 'error') {
          return result
        }
        if (get().planSelection?.planId !== version.planId) {
          return {
            kind: 'error' as const,
            error: {
              code: 'cancelled' as const,
              message: translate('projectAssistant.selectionChanged', 'Selection changed'),
              retryable: false
            }
          }
        }
        await window.api.ui.writeClipboardText(JSON.stringify(result.value))
        return { kind: 'ok' as const, value: true }
      },
      () => {}
    )
  return { loadPlanWork, updatePlanWork, copyExecutionConnection }
}
