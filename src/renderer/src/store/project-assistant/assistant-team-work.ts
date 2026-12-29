import { readContributionWindow } from './contribution-review-pages'
import { copyConnectionDetails, type ConnectionCopyResult } from './connection-clipboard'
import { listExecutionHosts, getPlanExecution } from './execution-checkout-capabilities'
import type {
  MemberTarget,
  ConversationId,
  OperationInput,
  PlanId
} from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { getPlanWorkWithDelivery } from './assistant-plan-work'
import type { AssistantRuntime } from './assistant-runtime'

export function createAssistantTeamWork(
  runtime: AssistantRuntime,
  loadWork: () => Promise<void>,
  onRoomShared?: () => void
) {
  const { bridge, get, set, read, mutate } = runtime
  async function loadReviews(more = false) {
    const { projectId, planSelection, contributionReview } = get()
    if (!projectId || !planSelection) {
      return
    }
    const { planId, version } = planSelection
    const existing =
      contributionReview.kind === 'ready' &&
      contributionReview.value.planId === planId &&
      contributionReview.value.selectedVersion === version
        ? contributionReview.value
        : null
    const count = (existing?.reviews.length ?? 0) + (more ? 1 : 0)
    await read(
      'contributionReview',
      () => readContributionWindow(bridge, projectId, planSelection, count),
      (contributionReview) => set({ contributionReview })
    )
  }
  async function loadExecutionHosts() {
    const { projectId } = get()
    if (!projectId) {
      return
    }
    await read(
      'executionHosts',
      () => listExecutionHosts(bridge, projectId),
      (executionHosts) => set({ executionHosts })
    )
  }
  async function loadExecution() {
    const { planSelection } = get()
    if (!planSelection) {
      return
    }
    const { planId } = planSelection
    await read(
      'planExecution',
      async () => {
        const result = await getPlanExecution(bridge, planId)
        if (result.kind === 'error') {
          return result
        }
        return { kind: 'ok' as const, value: { ...result.value, planId } }
      },
      (planExecution) => set({ planExecution })
    )
  }
  const mutatePlan = async (
    planId: PlanId,
    action: OperationInput<'updateContributionReview'>['action']
  ) => {
    const { projectId } = get()
    if (!projectId) {
      return false
    }
    const ok = await mutate(
      action.kind,
      () =>
        bridge.updateContributionReview({
          projectId,
          planId,
          action,
          requestId: createBrowserUuid()
        }),
      () => set({ workRevision: get().workRevision + 1 })
    )
    if (get().planSelection?.planId === planId) {
      await Promise.all([loadReviews(), loadWork()])
    }
    return ok
  }
  async function loadContributionHistory(reviewId: string, more = false) {
    const { projectId, planSelection, contributionHistory } = get()
    if (!planSelection || !projectId) {
      return
    }
    const { planId } = planSelection
    const page =
      more &&
      contributionHistory.kind === 'ready' &&
      contributionHistory.value.reviewId === reviewId
        ? contributionHistory.value
        : null
    await read(
      'contributionHistory',
      async () => {
        const result = await bridge.listContributionHistory({
          projectId,
          planId,
          reviewId,
          before: page?.nextBefore ?? undefined
        })
        if (result.kind === 'error') {
          return result
        }
        return {
          kind: 'ok' as const,
          value: {
            ...result.value,
            reviewId,
            history: page ? [...page.history, ...result.value.history] : result.value.history
          }
        }
      },
      (contributionHistory) => set({ contributionHistory })
    )
  }
  async function pairExecutionHost(label: string): Promise<ConnectionCopyResult | null> {
    const { projectId } = get()
    if (!projectId) {
      return null
    }
    const valid = runtime.capture()
    let copied: ConnectionCopyResult | null = null
    await mutate(
      'pair-execution-host',
      async () => {
        const result = await bridge.pairExecutionHost({ projectId, label })
        if (result.kind === 'error') {
          return result
        }
        return {
          kind: 'ok' as const,
          value: valid() ? await copyConnectionDetails(result.value) : null
        }
      },
      (result) => {
        copied = result
      }
    )
    if (!valid()) {
      return null
    }
    await loadExecutionHosts()
    return valid() ? copied : null
  }
  async function revokeExecutionHost(hostId: string) {
    const { projectId } = get()
    if (!projectId) {
      return false
    }
    const ok = await mutate(
      'revoke-execution-host',
      () => bridge.revokeExecutionHost({ projectId, hostId }),
      () => {}
    )
    if (get().projectId === projectId) {
      await loadExecutionHosts()
    }
    return ok
  }
  async function dispatchPlanExecution(
    input: Omit<OperationInput<'dispatchPlanExecution'>, 'requestId'>
  ) {
    const ok = await mutate(
      'dispatch-plan',
      () => bridge.dispatchPlanExecution({ ...input, requestId: createBrowserUuid() }),
      () => {}
    )
    if (get().planSelection?.planId === input.planId) {
      await Promise.all([loadExecution(), loadWork()])
    }
    return ok
  }
  async function loadReviewMessages(roomId: ConversationId, more = false) {
    const previous = get().reviewMessages
    const page =
      more && previous.kind === 'ready' && previous.value.roomId === roomId ? previous.value : null
    await read(
      'reviewMessages',
      async () => {
        const base = {
          conversationId: roomId,
          limit: 50,
          cursor: page?.nextCursor ?? undefined
        }
        let result = await bridge.listMessages({ ...base, direction: 'latest' })
        if (result.kind === 'error' && result.error.code === 'invalid-input') {
          result = await bridge.listMessages(base)
        }
        if (result.kind === 'error') {
          return result
        }
        return {
          kind: 'ok' as const,
          value: {
            ...result.value,
            roomId,
            items: page ? [...result.value.items, ...page.items] : result.value.items
          }
        }
      },
      (reviewMessages) => set({ reviewMessages })
    )
  }
  async function shareRoom(target: MemberTarget) {
    const { projectId, conversationId } = get()
    if (!projectId || !conversationId) {
      return false
    }
    const ok = await mutate(
      'share-room',
      () =>
        bridge.shareProjectRoom({
          projectId,
          conversationId,
          ...target,
          requestId: createBrowserUuid()
        }),
      () => {},
      'conversation'
    )
    if (ok && get().projectId === projectId) {
      await loadReviews()
      onRoomShared?.()
    }
    return ok
  }
  async function loadWorkEvidence(planId: PlanId, revision: number) {
    await read(
      'workEvidence',
      async () => {
        const result = await getPlanWorkWithDelivery(bridge, { planId, before: revision + 1 })
        if (result.kind === 'error') {
          return result
        }
        return {
          kind: 'ok' as const,
          value: {
            planId,
            revision,
            event: result.value.events.find((item) => item.revision === revision) ?? null
          }
        }
      },
      (workEvidence) => set({ workEvidence })
    )
  }
  return {
    loadWorkEvidence,
    loadReviewMessages,
    shareRoom,
    loadReviews,
    mutatePlan,
    loadContributionHistory,
    loadExecutionHosts,
    loadExecution,
    pairExecutionHost,
    revokeExecutionHost,
    async setPlanCheckout(input: Omit<OperationInput<'setPlanCheckout'>, 'requestId'>) {
      const ok = await mutate(
        'plan-checkout',
        () => bridge.setPlanCheckout({ ...input, requestId: createBrowserUuid() }),
        () => {}
      )
      if (get().planSelection?.planId === input.planId) {
        await loadExecution()
      }
      return ok
    },
    dispatchPlanExecution
  }
}
