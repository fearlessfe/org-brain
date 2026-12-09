// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { useSyncExternalStore } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ProjectInvitationSchema,
  SubjectSchema,
  type ProjectMemberRole
} from '@orca-cloud/project-assistant-contract'
import {
  conversation,
  createAssistantFixture,
  ok,
  otherSubject,
  project,
  subject
} from '@/store/project-assistant/assistant.test-fixture'
import {
  createProjectAssistantStore,
  type ProjectAssistantStore
} from '@/store/project-assistant/project-assistant-store'
import { AssistantError } from './AssistantFeedback'
import { ProjectInvitationsPanel } from './ProjectInvitationsPanel'
import { RoomAccessPanel } from './RoomAccessPanel'
import { canRevokeRoomMemberAccess, invitableProjectRoles } from './project-member-roles'

const ownerSubject = SubjectSchema.parse(subject)
const selfMaintainerSubject = SubjectSchema.parse(otherSubject)
const peerMaintainerSubject = SubjectSchema.parse('10000000-0000-4000-8000-000000000003')
const regularMemberSubject = SubjectSchema.parse('10000000-0000-4000-8000-000000000004')

const stores: ProjectAssistantStore[] = []

afterEach(() => {
  cleanup()
  stores.splice(0).forEach((item) => item.dispose())
  vi.restoreAllMocks()
})

function LiveInvitations({
  store,
  viewerRole
}: {
  store: ProjectAssistantStore
  viewerRole: ProjectMemberRole
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return (
    <ProjectInvitationsPanel state={state} store={store} readOnly={false} viewerRole={viewerRole} />
  )
}

function LiveRoomAccess({
  store,
  viewerRole
}: {
  store: ProjectAssistantStore
  viewerRole: ProjectMemberRole
}) {
  const state = useSyncExternalStore(store.subscribe, store.getState)
  return <RoomAccessPanel state={state} store={store} readOnly={false} viewerRole={viewerRole} />
}

describe('team membership role boundaries and revocation copy', () => {
  it('renders non-overclaiming run-revoked feedback awaiting local stop confirmation', () => {
    render(
      <AssistantError
        error={{
          code: 'run-revoked',
          message: 'Server fallback',
          retryable: false
        }}
      />
    )
    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent(
      'This execution run was revoked and is awaiting local stop confirmation.'
    )
    expect(alert).not.toHaveTextContent('This execution run stopped')
  })

  it('restricts maintainer invitation role options to Member and resets role if viewerRole downgrades', async () => {
    expect(invitableProjectRoles('owner')).toEqual(['member', 'maintainer'])
    expect(invitableProjectRoles('maintainer')).toEqual(['member'])

    const fixture = createAssistantFixture()
    vi.spyOn(fixture.bridge, 'listProjectInvitations').mockResolvedValue(
      ok({ projectId: project.id, items: [] })
    )
    const createInvitation = vi
      .spyOn(fixture.bridge, 'createProjectInvitation')
      .mockImplementation(async ({ role }) =>
        ok({
          token: 'secret-invite-token',
          invitation: ProjectInvitationSchema.parse({
            id: '50000000-0000-4000-8000-000000000099',
            projectId: project.id,
            kind: 'email',
            email: 'teammate@example.test',
            role: role ?? 'member',
            conversationIds: [],
            maxUses: 1,
            usedCount: 0,
            expiresAt: '2026-12-31T00:00:00Z',
            createdBy: ownerSubject,
            createdAt: '2026-12-09T00:00:00Z',
            revokedAt: null
          })
        })
      )
    const store = createProjectAssistantStore(fixture.bridge)
    stores.push(store)
    await store.start()
    await store.selectProject(project.id)
    await store.loadProjectInvitations()

    const { rerender } = render(<LiveInvitations store={store} viewerRole="owner" />)

    const roleTrigger = screen.getByLabelText('Role')
    fireEvent.keyDown(roleTrigger, { key: 'ArrowDown' })
    const maintainerOption = await screen.findByRole('option', { name: 'Maintainer' })
    expect(screen.getByRole('option', { name: 'Member' })).toBeInTheDocument()
    fireEvent.click(maintainerOption)
    expect(roleTrigger).toHaveTextContent('Maintainer')

    // Downgrading viewerRole to maintainer hides Maintainer option and resets selected role to Member.
    rerender(<LiveInvitations store={store} viewerRole="maintainer" />)
    expect(screen.getByLabelText('Role')).toHaveTextContent('Member')

    fireEvent.keyDown(screen.getByLabelText('Role'), { key: 'ArrowDown' })
    expect(await screen.findByRole('option', { name: 'Member' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: 'Maintainer' })).toBeNull()
    fireEvent.keyDown(screen.getByRole('option', { name: 'Member' }), { key: 'Escape' })

    fireEvent.change(screen.getByLabelText('Invitee email'), {
      target: { value: 'teammate@example.test' }
    })
    const submitButton = screen.getByRole('button', { name: 'Create email invitation' })
    fireEvent.submit(submitButton.closest('form')!)

    await waitFor(() => {
      expect(createInvitation).toHaveBeenCalledWith(
        expect.objectContaining({
          projectId: project.id,
          role: 'member',
          target: { kind: 'email', email: 'teammate@example.test' }
        })
      )
    })
  })

  it('prevents maintainers from revoking room access of owners or peer maintainers while allowing members', async () => {
    expect(canRevokeRoomMemberAccess('owner', 'owner', false)).toBe(false)
    expect(canRevokeRoomMemberAccess('owner', 'maintainer', false)).toBe(true)
    expect(canRevokeRoomMemberAccess('owner', 'member', false)).toBe(true)
    expect(canRevokeRoomMemberAccess('maintainer', 'owner', false)).toBe(false)
    expect(canRevokeRoomMemberAccess('maintainer', 'maintainer', false)).toBe(false)
    expect(canRevokeRoomMemberAccess('maintainer', 'member', false)).toBe(true)
    expect(canRevokeRoomMemberAccess('maintainer', 'member', true)).toBe(false)

    const fixture = createAssistantFixture()
    // Signed-in user is selfMaintainerSubject (a maintainer); `ownerSubject` is the workspace owner.
    fixture.emitSession({
      kind: 'signed-in',
      subject: selfMaintainerSubject,
      email: 'maintainer-self@example.test'
    })
    vi.spyOn(fixture.bridge, 'listProjects').mockResolvedValue(
      ok({
        items: [{ ...project, owner: ownerSubject, memberRole: 'maintainer' }],
        nextCursor: null
      })
    )
    vi.spyOn(fixture.bridge, 'listProjectMembers').mockResolvedValue(
      ok({
        projectId: project.id,
        owner: ownerSubject,
        myRole: 'maintainer',
        members: [
          { projectId: project.id, subject: ownerSubject, role: 'owner', status: 'active' },
          {
            projectId: project.id,
            subject: selfMaintainerSubject,
            role: 'maintainer',
            status: 'active'
          },
          {
            projectId: project.id,
            subject: peerMaintainerSubject,
            role: 'maintainer',
            status: 'active'
          },
          {
            projectId: project.id,
            subject: regularMemberSubject,
            role: 'member',
            status: 'active'
          }
        ],
        memberLabels: {
          [ownerSubject]: 'owner@example.test',
          [selfMaintainerSubject]: 'maintainer-self@example.test',
          [peerMaintainerSubject]: 'peer-maintainer@example.test',
          [regularMemberSubject]: 'regular-member@example.test'
        }
      })
    )
    vi.spyOn(fixture.bridge, 'listProjectRoomMembers').mockResolvedValue(
      ok({
        projectId: project.id,
        conversationId: conversation.id,
        members: [ownerSubject, selfMaintainerSubject, peerMaintainerSubject, regularMemberSubject]
      })
    )
    const revokeRoom = vi
      .spyOn(fixture.bridge, 'revokeProjectRoomAccess')
      .mockResolvedValue(ok({ ok: true }))

    const store = createProjectAssistantStore(fixture.bridge)
    stores.push(store)
    await store.start()
    await store.selectProject(project.id)
    await store.selectConversation(conversation.id)

    const { rerender } = render(<LiveRoomAccess store={store} viewerRole="maintainer" />)
    fireEvent.click(screen.getByRole('button', { name: /room/i }))

    await waitFor(() => {
      expect(screen.getByText('peer-maintainer@example.test')).toBeInTheDocument()
      expect(screen.getByText('regular-member@example.test')).toBeInTheDocument()
    })

    // Maintainer only gets a single Revoke button (for regular-member, never owner or peer-maintainer).
    const maintainerRevokeButtons = screen.getAllByRole('button', { name: 'Revoke room access' })
    expect(maintainerRevokeButtons).toHaveLength(1)
    fireEvent.click(maintainerRevokeButtons[0]!)
    await waitFor(() => {
      expect(revokeRoom).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          projectId: project.id,
          conversationId: conversation.id,
          subject: regularMemberSubject
        })
      )
    })

    // Owner viewer can revoke both peer-maintainer and regular-member (not owner or self).
    rerender(<LiveRoomAccess store={store} viewerRole="owner" />)
    expect(screen.getAllByRole('button', { name: 'Revoke room access' })).toHaveLength(2)
  })
})
