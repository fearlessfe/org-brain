import {
  CapabilitiesSchema,
  supportsLocalDispatch,
  type ConversationId,
  type LocalDispatchRecord,
  type LocalExecutionGrant,
  type Message,
  type ProjectAssistantBridge,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Image, Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { WorkspaceLocalDispatchCard } from './WorkspaceLocalDispatchCard'
import { WorkspaceMessageImages } from './WorkspaceMessageImages'
import { useDeviceExecutionHosts } from './use-device-execution-hosts'
import type { PickedWorkspaceImage } from './workspace-image-picker'
import { valueOf } from './workspace-service'

type Capabilities = ReturnType<typeof CapabilitiesSchema.parse>

export type MobileLocalExecMode = 'off' | 'inspect-only' | 'propose-modify'

export function useWorkspaceLocalDispatches({
  bridge,
  projectId,
  conversationId,
  pairedHostId,
  subject,
  apiOrigin,
  plan,
  capabilitiesData
}: {
  bridge: ProjectAssistantBridge
  projectId: ProjectId
  conversationId: ConversationId
  pairedHostId: string
  subject: string
  apiOrigin?: string
  plan: boolean
  capabilitiesData: Capabilities | undefined
}) {
  const t = useMobileTranslation()
  const [localExecMode, setLocalExecMode] = useState<MobileLocalExecMode>('off')
  const supported = Boolean(capabilitiesData && supportsLocalDispatch(capabilitiesData))

  const dispatchesQuery = useQuery({
    queryKey: ['local-dispatches', conversationId],
    enabled: supported && typeof bridge.listConversationLocalDispatches === 'function',
    queryFn: () =>
      valueOf(
        bridge.listConversationLocalDispatches({
          projectId,
          conversationId
        })
      ),
    refetchInterval: (q) => {
      const items = q.state.data?.items ?? []
      const hasActive = items.some((d) =>
        [
          'queued',
          'claimed',
          'starting',
          'running',
          'awaiting-approval',
          'awaiting-input',
          'recovery-pending',
          'revoking',
          'cancelling'
        ].includes(d.status)
      )
      return hasActive ? 3000 : 10000
    }
  })

  const pairedHosts = useDeviceExecutionHosts(
    bridge,
    projectId,
    pairedHostId,
    Boolean(!plan && supported && localExecMode !== 'off'),
    { expectedSubject: subject, apiOrigin }
  )
  const pairedDeviceHost = pairedHosts.data?.[0] ?? null
  const readyRepoIds = pairedDeviceHost?.capabilities?.readyRepositoryIds ?? []

  const localExecutionGrant: LocalExecutionGrant | undefined =
    !plan &&
    supported &&
    localExecMode !== 'off' &&
    pairedDeviceHost &&
    pairedDeviceHost.capabilities?.dispatchProtocolV2 === true &&
    readyRepoIds.length > 0
      ? {
          mode: localExecMode,
          hostId: pairedDeviceHost.id,
          preferredAgent: 'auto',
          allowedRepositoryIds: readyRepoIds
        }
      : undefined

  // Spec (project-unified-workspace-and-execution-design 4.2/4.3): a local mode
  // must never silently downgrade to a cloud turn — block and explain instead.
  const localExecActive = !plan && supported && localExecMode !== 'off'
  const localExecutionBlocked = localExecActive && !localExecutionGrant
  const localExecutionProblem = !localExecActive
    ? null
    : localExecutionGrant
      ? null
      : pairedHosts.isPending
        ? t(
            'projectAssistant.localExecPreparing',
            'Connecting to your paired computer — local execution is not ready yet.'
          )
        : (pairedHosts.problem ??
          (pairedDeviceHost === null
            ? t('home.workspaceDeviceOffline', 'Reconnect this computer to run a local agent.')
            : pairedDeviceHost.capabilities?.dispatchProtocolV2 === false
              ? t(
                  'projectAssistant.localExecLegacyCliGate',
                  'Legacy CLI worker does not support Phase 3a dispatches — open Orca Desktop or run in cloud mode.'
                )
              : t(
                  'projectAssistant.localExecConfirmRepoHint',
                  'Confirm a local repository on your paired computer to enable local runs.'
                )))

  const dispatches: LocalDispatchRecord[] = dispatchesQuery.data?.items ?? []
  return {
    supported,
    localExecMode,
    setLocalExecMode,
    dispatches,
    pairedProblem: pairedHosts.problem,
    pairedDeviceHost,
    readyRepoCount: readyRepoIds.length,
    localExecutionGrant,
    localExecutionProblem,
    localExecutionBlocked
  }
}

export function WorkspaceDraftImageGrid({
  images,
  busy,
  onRemove
}: {
  images: readonly PickedWorkspaceImage[]
  busy: boolean
  onRemove: (imageId: string) => void
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  if (images.length === 0) {
    return null
  }
  return (
    <View style={styles.imageGrid}>
      {images.map((image) => (
        <View key={image.id} style={styles.draftImageTile}>
          <Image source={{ uri: image.previewUri }} style={styles.draftImage} resizeMode="cover" />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('projectAssistant.removeImage', 'Remove image')}
            disabled={busy}
            onPress={() => onRemove(image.id)}
            style={styles.draftImageRemove}
          >
            <Text style={styles.draftImageRemoveText}>✕</Text>
          </Pressable>
        </View>
      ))}
    </View>
  )
}

export function WorkspaceLocalExecutionBar({
  mode,
  setMode,
  busy,
  problem
}: {
  mode: MobileLocalExecMode
  setMode: (mode: MobileLocalExecMode) => void
  busy: boolean
  problem?: string | null
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  return (
    <View style={styles.group}>
      <View style={styles.row}>
        <Action
          primary={mode === 'off'}
          disabled={busy}
          label={t('projectAssistant.localExecOffShort', 'Cloud only')}
          onPress={() => setMode('off')}
        />
        <Action
          primary={mode === 'inspect-only'}
          disabled={busy}
          label={t('projectAssistant.localExecInspectShort', 'Inspect')}
          onPress={() => setMode('inspect-only')}
        />
        <Action
          primary={mode === 'propose-modify'}
          disabled={busy}
          label={t('projectAssistant.localExecModifyShort', 'Propose changes')}
          onPress={() => setMode('propose-modify')}
        />
      </View>
      {mode !== 'off' && problem && <Text style={styles.meta}>{problem}</Text>}
    </View>
  )
}

export function WorkspaceConversationTranscript({
  bridge,
  messages,
  dispatches,
  subject,
  pairedHostId,
  apiOrigin,
  writable
}: {
  bridge: ProjectAssistantBridge
  messages: readonly Message[]
  dispatches: readonly LocalDispatchRecord[]
  subject: string
  pairedHostId: string
  apiOrigin?: string
  writable: boolean
}) {
  const styles = useWorkspaceStyles()
  const standalone = dispatches.filter(
    (d) =>
      !messages.some((m) =>
        (m.parts ?? []).some(
          (part) => part.kind === 'tool' && part.localDispatch?.dispatchId === d.id
        )
      )
  )
  return (
    <>
      {messages.map((m) => {
        const inlineDispatches = (m.parts ?? [])
          .map((part) =>
            part.kind === 'tool' && part.localDispatch
              ? dispatches.find((d) => d.id === part.localDispatch?.dispatchId)
              : undefined
          )
          .filter((d): d is LocalDispatchRecord => d !== undefined)
        return (
          <View key={m.id} style={m.author.kind === 'user' ? styles.user : styles.group}>
            {m.author.kind === 'user' && m.author.subject !== subject && (
              <Text style={styles.meta}>{m.author.subject}</Text>
            )}
            {m.images && m.images.length > 0 && (
              <WorkspaceMessageImages bridge={bridge} images={m.images} />
            )}
            {m.text.length > 0 && (
              <Text selectable style={styles.body}>
                {m.text}
              </Text>
            )}
            {inlineDispatches.map((d) => (
              <WorkspaceLocalDispatchCard
                key={d.id}
                bridge={bridge}
                dispatch={d}
                viewerSubject={subject}
                pairedHostId={pairedHostId}
                apiOrigin={apiOrigin}
                writable={writable}
              />
            ))}
          </View>
        )
      })}
      {standalone.map((d) => (
        <WorkspaceLocalDispatchCard
          key={d.id}
          bridge={bridge}
          dispatch={d}
          viewerSubject={subject}
          pairedHostId={pairedHostId}
          apiOrigin={apiOrigin}
          writable={writable}
        />
      ))}
    </>
  )
}
