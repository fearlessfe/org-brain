import type { ProjectId, ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'

import type { AssistantState } from './assistant-state'

export async function readContributionWindow(
  bridge: ProjectAssistantBridge,
  projectId: ProjectId,
  selection: NonNullable<AssistantState['planSelection']>,
  count: number
) {
  const { planId, version: selectedVersion } = selection
  const input = {
    projectId,
    planId,
    ...(selectedVersion === 'latest' ? {} : { version: selectedVersion })
  }
  let includeDrafts = true
  async function page(before?: number) {
    const request = { ...input, before }
    if (includeDrafts) {
      const response = await bridge.getContributionReview({ ...request, includeDrafts: true })
      if (response.kind !== 'error' || response.error.code !== 'invalid-input') {
        return response
      }
      includeDrafts = false
    }
    return bridge.getContributionReview(request)
  }

  const first = await page()
  if (first.kind === 'error') {
    return first
  }
  const reviews = [...first.value.reviews]
  let nextBefore = first.value.nextBefore
  // Evidence can be withdrawn on any page. Revalidate the visible window on every read.
  while (nextBefore !== null && reviews.length < count) {
    const next = await page(nextBefore)
    if (next.kind === 'error') {
      return next
    }
    reviews.push(...next.value.reviews)
    nextBefore = next.value.nextBefore
  }
  return {
    kind: 'ok' as const,
    value: { ...first.value, reviews, nextBefore, planId, selectedVersion }
  }
}
