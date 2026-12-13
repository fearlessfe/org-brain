import {
  CapabilitiesSchema,
  supportsLocalDispatch,
  type ConversationId,
  type LocalDispatchRecord,
  type LocalExecutionGrant,
  type ProjectAssistantBridge,
  type ProjectId
} from '@orca-cloud/project-assistant-contract'
import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { useDeviceExecutionHosts } from './use-device-execution-hosts'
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
          selected={mode === 'off'}
          disabled={busy}
          label={t('projectAssistant.localExecOffShort', 'Cloud only')}
          onPress={() => setMode('off')}
        />
        <Action
          selected={mode === 'inspect-only'}
          disabled={busy}
          label={t('projectAssistant.localExecInspectShort', 'Inspect')}
          onPress={() => setMode('inspect-only')}
        />
        <Action
          selected={mode === 'propose-modify'}
          disabled={busy}
          label={t('projectAssistant.localExecModifyShort', 'Propose changes')}
          onPress={() => setMode('propose-modify')}
        />
      </View>
      {mode !== 'off' && problem && <Text style={styles.meta}>{problem}</Text>}
    </View>
  )
}
