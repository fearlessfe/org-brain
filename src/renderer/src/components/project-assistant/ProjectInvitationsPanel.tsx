import { useId, useState } from 'react'
import {
  isWorkspaceAgentConversation,
  MemberEmailSchema,
  type ProjectInvitationKind,
  type ProjectInvitationRole,
  type ProjectMemberRole
} from '@orca-cloud/project-assistant-contract'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SecuritySurface } from '@/components/ui/security-surface'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantResource } from './AssistantFeedback'
import { WorkChoice } from './PlanWorkFields'
import {
  invitableProjectRoles,
  invitationStatus,
  projectRoleLabel,
  resolveProjectRole
} from './project-member-roles'

export function ProjectInvitationsPanel({
  state,
  store,
  readOnly,
  viewerRole
}: {
  state: AssistantState
  store: ProjectAssistantStore
  readOnly: boolean
  viewerRole?: ProjectMemberRole | null
}) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const emailId = useId()
  const maxUsesId = useId()
  const tokenOutputId = useId()
  const [kind, setKind] = useState<ProjectInvitationKind>('email')
  const [email, setEmail] = useState('')
  const [selectedRole, setSelectedRole] = useState<ProjectInvitationRole>('member')
  const [expiresInSeconds, setExpiresInSeconds] = useState('604800')
  const [maxUsesText, setMaxUsesText] = useState('1')
  const [selectedRoomIds, setSelectedRoomIds] = useState<string[]>([])
  const [createdToken, setCreatedToken] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)

  const shareableRooms =
    state.conversations.kind === 'ready'
      ? state.conversations.value.items.filter(
          (room) => room.title !== 'General' && !isWorkspaceAgentConversation(room)
        )
      : []
  const validSelectedRoomIds = selectedRoomIds.filter((id) =>
    shareableRooms.some((room) => room.id === id)
  )

  const busy = state.pending !== null
  const parsedEmail = MemberEmailSchema.safeParse(email)
  const parsedMaxUses = Number(maxUsesText)
  const validMaxUses = Number.isInteger(parsedMaxUses) && parsedMaxUses >= 1 && parsedMaxUses <= 100
  const effectiveViewerRole = viewerRole ?? resolveProjectRole(state.selectedProject, state)
  const allowedRoles = invitableProjectRoles(effectiveViewerRole)
  const role: ProjectInvitationRole = allowedRoles.includes(selectedRole) ? selectedRole : 'member'
  const roleOptions = allowedRoles.map((item) => ({
    value: item,
    label: projectRoleLabel(t, item)
  }))
  const expiryOptions = [
    { value: '3600', label: t('projectAssistant.expiry1Hour', '1 hour') },
    { value: '86400', label: t('projectAssistant.expiry24Hours', '24 hours') },
    { value: '604800', label: t('projectAssistant.expiry7Days', '7 days') },
    { value: '2592000', label: t('projectAssistant.expiry30Days', '30 days') }
  ]

  const submitInvitation = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy || readOnly) {
      return
    }
    const target =
      kind === 'email'
        ? parsedEmail.success
          ? ({ kind: 'email', email: parsedEmail.data } as const)
          : null
        : validMaxUses
          ? ({ kind: 'token', maxUses: parsedMaxUses } as const)
          : null
    if (!target) {
      return
    }
    const created = await store.createProjectInvitation({
      target,
      role,
      expiresInSeconds: Number(expiresInSeconds),
      ...(validSelectedRoomIds.length > 0 ? { conversationIds: validSelectedRoomIds } : {})
    })
    if (created) {
      setCreatedToken(created.token)
      setCopied(false)
      setSelectedRoomIds([])
      if (kind === 'email') {
        setEmail('')
      }
    }
  }

  const copyCreatedToken = async () => {
    if (!createdToken || !navigator.clipboard?.writeText) {
      return
    }
    try {
      await navigator.clipboard.writeText(createdToken)
      setCopied(true)
    } catch {
      setCopied(false)
    }
  }

  return (
    <section
      className="space-y-3 border-t border-border pt-3"
      aria-label={t('projectAssistant.projectInvitations', 'Project invitations')}
    >
      <h4 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
        {t('projectAssistant.projectInvitations', 'Project invitations')}
      </h4>
      {!readOnly && (
        <Tabs
          value={kind}
          onValueChange={(next) => {
            if (next === 'email' || next === 'token') {
              setKind(next)
            }
          }}
        >
          <TabsList size="sm">
            <TabsTrigger value="email">
              {t('projectAssistant.emailInvitation', 'Email invitation')}
            </TabsTrigger>
            <TabsTrigger value="token">
              {t('projectAssistant.tokenInvitation', 'Shareable token')}
            </TabsTrigger>
          </TabsList>
          <form className="space-y-2 pt-2" onSubmit={(event) => void submitInvitation(event)}>
            <TabsContent value="email">
              <div className="space-y-1">
                <Label htmlFor={emailId}>
                  {t('projectAssistant.invitationEmail', 'Invitee email')}
                </Label>
                <Input
                  id={emailId}
                  type="email"
                  value={email}
                  maxLength={254}
                  disabled={busy}
                  aria-invalid={Boolean(email.trim()) && !parsedEmail.success}
                  onChange={(event) => setEmail(event.target.value)}
                />
              </div>
            </TabsContent>
            <TabsContent value="token">
              <div className="space-y-1">
                <Label htmlFor={maxUsesId}>
                  {t('projectAssistant.invitationMaxUses', 'Max uses')}
                </Label>
                <Input
                  id={maxUsesId}
                  type="number"
                  min={1}
                  max={100}
                  value={maxUsesText}
                  disabled={busy}
                  aria-invalid={!validMaxUses}
                  onChange={(event) => setMaxUsesText(event.target.value)}
                />
              </div>
            </TabsContent>
            {shareableRooms.length > 0 && (
              <div className="space-y-1">
                <p className="text-xs font-medium text-muted-foreground">
                  {t('projectAssistant.invitationDefaultRooms', 'Default rooms')}
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {shareableRooms.map((room) => {
                    const checked = validSelectedRoomIds.includes(room.id)
                    return (
                      <Button
                        key={room.id}
                        type="button"
                        size="xs"
                        variant={checked ? 'secondary' : 'outline'}
                        disabled={busy}
                        aria-pressed={checked}
                        onClick={() =>
                          setSelectedRoomIds((prev) =>
                            prev.includes(room.id)
                              ? prev.filter((id) => id !== room.id)
                              : [...prev, room.id].slice(0, 20)
                          )
                        }
                      >
                        {room.title}
                      </Button>
                    )
                  })}
                </div>
              </div>
            )}
            <div className="flex flex-wrap items-end gap-2">
              <WorkChoice
                title={t('projectAssistant.invitationRole', 'Role')}
                value={role}
                disabled={busy}
                options={roleOptions}
                change={(value) => {
                  if (
                    (value === 'member' || value === 'maintainer') &&
                    allowedRoles.includes(value)
                  ) {
                    setSelectedRole(value)
                  }
                }}
              />
              <WorkChoice
                title={t('projectAssistant.invitationExpiry', 'Expires in')}
                value={expiresInSeconds}
                disabled={busy}
                options={expiryOptions}
                change={setExpiresInSeconds}
              />
              <Button
                type="submit"
                size="sm"
                variant="outline"
                disabled={busy || (kind === 'email' ? !parsedEmail.success : !validMaxUses)}
              >
                {kind === 'email'
                  ? t('projectAssistant.sendInvitation', 'Create email invitation')
                  : t('projectAssistant.createInvitationToken', 'Create invitation token')}
              </Button>
            </div>
          </form>
        </Tabs>
      )}
      {createdToken && (
        <SecuritySurface>
          <div className="space-y-2">
            <p className="text-xs font-medium">
              {t(
                'projectAssistant.invitationCreatedNotice',
                'Invitation created. Copy this token now—it will not be shown again.'
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                id={tokenOutputId}
                readOnly
                value={createdToken}
                className="min-w-0 flex-1"
                aria-label={t('projectAssistant.invitationToken', 'Invitation token')}
                onFocus={(event) => event.currentTarget.select()}
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void copyCreatedToken()}
              >
                {t('projectAssistant.copyToken', 'Copy token')}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setCreatedToken(null)
                  setCopied(false)
                }}
              >
                {t('projectAssistant.dismiss', 'Dismiss')}
              </Button>
            </div>
            {copied && (
              <p role="status" className="text-xs text-muted-foreground">
                {t('projectAssistant.tokenCopied', 'Invitation token copied.')}
              </p>
            )}
          </div>
        </SecuritySurface>
      )}
      <AssistantResource
        resource={state.projectInvitations}
        retry={() => void store.loadProjectInvitations()}
      >
        {(page) =>
          page.items.length === 0 ? (
            <p className="text-xs text-muted-foreground">
              {t('projectAssistant.noInvitations', 'No invitations yet.')}
            </p>
          ) : (
            <ul className="space-y-2">
              {page.items.map((invitation) => {
                const status = invitationStatus(invitation)
                return (
                  <li
                    key={invitation.id}
                    className="flex flex-wrap items-center gap-2 rounded-md border border-border p-2 text-xs"
                  >
                    <span className="min-w-0 flex-1 break-all font-medium">
                      {invitation.email ?? t('projectAssistant.tokenInvitation', 'Shareable token')}
                    </span>
                    <Badge variant="compactOutline">{projectRoleLabel(t, invitation.role)}</Badge>
                    {invitation.conversationIds.length > 0 && (
                      <Badge variant="compactSubtle">
                        {t('projectAssistant.invitationRoomsCount', '{{count}} rooms', {
                          count: invitation.conversationIds.length
                        })}
                      </Badge>
                    )}
                    <Badge
                      variant={
                        status === 'active'
                          ? 'secondary'
                          : status === 'revoked'
                            ? 'warning'
                            : 'compactMuted'
                      }
                    >
                      {status === 'active'
                        ? t('projectAssistant.invitationActive', 'Active')
                        : status === 'revoked'
                          ? t('projectAssistant.invitationRevoked', 'Revoked')
                          : status === 'expired'
                            ? t('projectAssistant.invitationExpired', 'Expired')
                            : t('projectAssistant.invitationExhausted', 'Limit reached')}
                    </Badge>
                    <span className="text-muted-foreground">
                      {t('projectAssistant.invitationUses', '{{used}} / {{max}} uses', {
                        used: invitation.usedCount,
                        max: invitation.maxUses
                      })}
                    </span>
                    <span className="text-muted-foreground">
                      {t('projectAssistant.invitationExpiresAt', 'Expires {{date}}', {
                        date: new Date(invitation.expiresAt).toLocaleString(intlLocale)
                      })}
                    </span>
                    {status === 'active' && !readOnly && (
                      <Button
                        type="button"
                        size="xs"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => void store.revokeProjectInvitation(invitation.id)}
                      >
                        {t('projectAssistant.revokeInvitation', 'Revoke')}
                      </Button>
                    )}
                  </li>
                )
              })}
            </ul>
          )
        }
      </AssistantResource>
    </section>
  )
}
