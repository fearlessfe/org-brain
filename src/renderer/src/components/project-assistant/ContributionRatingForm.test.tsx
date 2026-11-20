// @vitest-environment happy-dom
import { useSyncExternalStore } from 'react'
import { render, cleanup, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { ConversationIdSchema } from '@orca-cloud/project-assistant-contract'
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'
import {
  createAssistantFixture,
  ok,
  project,
  conversation,
  planVersion,
  message
} from '@/store/project-assistant/assistant.test-fixture'
import { RatingForm } from './ContributionRatingForm'

function HistoricalReview({ store }: { store: ProjectAssistantStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return (
    state.contributionReview.kind === 'ready' && (
      <RatingForm
        data={state.contributionReview.value}
        version={planVersion}
        state={state}
        store={store}
      />
    )
  )
}
afterEach(cleanup)

it('offers the selected plan version’s original discussion while another room is open', async () => {
  const fixture = createAssistantFixture()
  const historical = ConversationIdSchema.parse('30000000-0000-4000-8000-000000000002')
  const review = vi.spyOn(fixture.bridge, 'getContributionReview').mockResolvedValue(
    ok({
      owner: project.owner,
      executor: project.owner,
      reviewer: project.owner,
      members: [project.owner],
      roomId: conversation.id,
      evidenceRoomId: historical,
      automatedSubmissions: [],
      reviews: [],
      summary: [],
      nextBefore: null
    })
  )
  vi.spyOn(fixture.bridge, 'listMessages').mockImplementation(async ({ conversationId }) =>
    ok({
      items: [
        {
          ...message,
          conversationId: conversationId === historical ? historical : conversation.id,
          text: conversationId === historical ? 'Historical decision' : 'Current discussion'
        }
      ],
      nextCursor: null
    })
  )
  const store = createProjectAssistantStore(fixture.bridge)
  try {
    await store.start()
    await store.selectProject(project.id)
    await store.selectConversation(conversation.id)
    await store.loadPlanVersion(planVersion.planId, 1)
    await store.loadReviews()
    expect(review).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: project.id, planId: planVersion.planId, version: 1 })
    )
    const { container } = render(<HistoricalReview store={store} />)
    await waitFor(() => {
      const choices = Array.from(
        container.querySelectorAll('option'),
        (item) => item.textContent
      ).join(' ')
      expect(choices).toContain('Historical decision')
      expect(choices).not.toContain('Current discussion')
    })
    expect(store.getState().conversationId).toBe(conversation.id)
  } finally {
    store.dispose()
  }
})
