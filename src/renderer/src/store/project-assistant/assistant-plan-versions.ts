import type { PlanId } from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'

export function createAssistantPlanVersions(runtime: AssistantRuntime) {
  const { bridge, get, set, read } = runtime
  const loadPlanVersions = (planId: PlanId, more = false) => {
    const previous = get().planVersions
    const page =
      more &&
      previous.kind === 'ready' &&
      previous.value.items.every((item) => item.planId === planId)
        ? previous.value
        : null
    if (previous.kind === 'ready' && previous.value.items.some((item) => item.planId !== planId)) {
      set({ planVersions: { kind: 'loading' } })
    }
    return read(
      'planVersions',
      async () => {
        const result = await bridge.listPlanVersions({
          planId,
          limit: 50,
          cursor: page?.nextCursor ?? undefined
        })
        if (result.kind === 'ok' && page) {
          return {
            kind: 'ok',
            value: {
              ...result.value,
              items: [
                ...page.items,
                ...result.value.items.filter(
                  (item) => !page.items.some((old) => old.version === item.version)
                )
              ]
            }
          }
        }
        return result
      },
      (planVersions) => set({ planVersions })
    )
  }
  const readPlanVersion = (planId: PlanId, version: number) => {
    const previous = get().planVersion
    if (
      previous.kind === 'ready' &&
      (previous.value.planId !== planId || previous.value.version !== version)
    ) {
      set({ planVersion: { kind: 'loading' } })
    }
    return read(
      'planVersion',
      () => bridge.getPlanVersion({ planId, version }),
      (planVersion) => set({ planVersion })
    )
  }
  const loadPlanVersion = (planId: PlanId, version: number, followLatest = false) => {
    const previousPlanId = get().planSelection?.planId
    set({
      planSelection: { planId, version: followLatest ? 'latest' : version },
      ...(previousPlanId !== planId
        ? {
            planWork: { kind: 'loading' },
            contributionReview: { kind: 'loading' },
            planExecution: { kind: 'loading' }
          }
        : {})
    })
    return readPlanVersion(planId, version)
  }
  return { loadPlanVersions, readPlanVersion, loadPlanVersion }
}
