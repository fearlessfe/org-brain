import type {
  LocalDispatchRecord,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  localDispatchActionAvailability,
  localDispatchStatusText,
  localDispatchWorkspaceText
} from '../../../src/shared/project-assistant-dispatch-presentation'
import { useState } from 'react'
import { useDispatchSession } from './use-dispatch-session'
import { Pressable, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { radii, spacing } from '../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { resolveDeviceWorkspaceDispatchTarget } from './device-execution-host-resolver'
import { useWorkspaceComputer, WorkspaceComputerPicker } from './WorkspaceComputer'
import { useDeviceExecutionHosts } from './use-device-execution-hosts'
import { resolveWorkspaceApiOrigin } from './workspace-api-origin'
import { useWorkspaceAction } from './workspace-queries'
import { valueOf } from './workspace-service'

const cardStylesSheet = themedStyleSheet((colors) => ({
  card: {
    padding: spacing.md,
    gap: spacing.sm,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgRaised
  },
  header: { gap: spacing.sm },
  securityBox: {
    padding: spacing.sm,
    gap: spacing.xs,
    borderRadius: radii.control,
    borderWidth: 1,
    borderColor: colors.borderSubtle,
    backgroundColor: colors.bgBase
  }
}))

export function WorkspaceLocalDispatchCard({
  bridge,
  dispatch,
  viewerSubject,
  apiOrigin: explicitApiOrigin,
  writable
}: {
  bridge: ProjectAssistantBridge
  dispatch: LocalDispatchRecord
  viewerSubject: string
  apiOrigin?: string
  writable: boolean
}) {
  const styles = useWorkspaceStyles()
  const cardStyles = useThemedStyles(cardStylesSheet)
  const t = useMobileTranslation()
  const cache = useQueryClient()
  const action = useWorkspaceAction()
  const { computer } = useWorkspaceComputer()
  const pairedHostId = computer?.id
  const { client, state: hostConnectionState } = useHostClient(pairedHostId)
  const [confirmingAbandonRetry, setConfirmingAbandonRetry] = useState(false)
  const isRequester = dispatch.requestedBy === viewerSubject
  const apiOrigin = explicitApiOrigin ?? resolveWorkspaceApiOrigin() ?? undefined

  const canResolve =
    isRequester &&
    dispatch.gitDelivery === 'local-worktree-only' &&
    dispatch.status !== 'awaiting-confirmation' &&
    client !== null &&
    hostConnectionState === 'connected' &&
    Boolean(apiOrigin)
  const targetQuery = useQuery({
    queryKey: [
      'workspace-dispatch-target',
      viewerSubject,
      apiOrigin,
      pairedHostId,
      dispatch.projectId,
      dispatch.id,
      dispatch.status
    ],
    enabled: canResolve,
    queryFn: async () => {
      if (!client) {
        return null
      }
      return await resolveDeviceWorkspaceDispatchTarget({
        client,
        projectId: dispatch.projectId,
        dispatchId: dispatch.id,
        expectedSubject: viewerSubject,
        apiOrigin
      })
    },
    staleTime: 5_000
  })

  const refreshDispatches = () => {
    void cache.invalidateQueries({ queryKey: ['local-dispatches', dispatch.conversationId] })
  }

  const { repoName, actionLabel, delivery, warning } = localDispatchWorkspaceText(dispatch, t)
  const agentName = dispatch.resolvedAgent ?? dispatch.preferredAgent

  const statusLabel = localDispatchStatusText(dispatch, t)
  const actions = localDispatchActionAvailability(dispatch, isRequester, writable)

  const canRun = actions.confirm || actions.retry || actions.abandonRetry || actions.proposeFollowUp
  const hosts = useDeviceExecutionHosts(bridge, dispatch.projectId, canRun, {
    expectedSubject: viewerSubject,
    apiOrigin
  })
  const matched = hosts.data?.some((host) => host.id === dispatch.hostId)
  const target =
    canResolve && targetQuery.data?.dispatchId === dispatch.id ? targetQuery.data : null
  const { openingSession, openSession, openError } = useDispatchSession({
    client,
    pairedHostId,
    target,
    agentName
  })
  const openLabel = t('projectAssistant.dispatchOpenLocalSession', 'Open local session')
  const header = (
    <>
      <Text style={styles.meta}>
        {[actionLabel, repoName, agentName, dispatch.hostLabel, statusLabel]
          .filter(Boolean)
          .join(' · ')}
      </Text>
      <Text style={styles.title}>{dispatch.taskTitle}</Text>
    </>
  )

  return (
    <View style={cardStyles.card}>
      {target?.sessionId ? (
        <Pressable
          accessibilityRole="button"
          accessibilityHint={openLabel}
          accessibilityState={{ busy: openingSession, disabled: openingSession }}
          disabled={openingSession}
          onPress={() => void openSession()}
          style={({ pressed }) => [
            cardStyles.header,
            (pressed || openingSession) && styles.disabled
          ]}
        >
          {header}
        </Pressable>
      ) : (
        header
      )}

      {dispatch.status === 'awaiting-confirmation' && dispatch.taskPrompt && (
        <View style={cardStyles.securityBox}>
          <Text style={styles.meta}>{dispatch.taskPrompt}</Text>
          <Text style={styles.meta}>{delivery}</Text>
          <Text style={styles.meta}>
            {dispatch.resultVisibility === 'requester-only'
              ? t('projectAssistant.dispatchVisibilityPrivate', 'Visibility: only you')
              : t('projectAssistant.dispatchVisibilityRoom', 'Visibility: shared room')}
          </Text>
          <Text style={styles.meta}>{warning}</Text>
        </View>
      )}

      {(dispatch.branchName || dispatch.worktreeName) && (
        <Text style={styles.meta}>
          {[
            dispatch.branchName,
            dispatch.worktreeName ? `(${dispatch.worktreeName})` : null,
            dispatch.diffStats
              ? `${dispatch.diffStats.filesChanged} ${t('projectAssistant.dispatchFilesChanged', 'files')} · +${dispatch.diffStats.insertions} / -${dispatch.diffStats.deletions}`
              : null
          ]
            .filter(Boolean)
            .join(' ')}
        </Text>
      )}

      {dispatch.summaryRedactedForRoom && (
        <Text style={styles.meta}>
          {t(
            'projectAssistant.dispatchRedactedSummary',
            'Private read-only inspection result — visible only to the requester until shared.'
          )}
        </Text>
      )}

      {dispatch.summaryText && (
        <Text selectable style={styles.body}>
          {dispatch.summaryText}
        </Text>
      )}

      {dispatch.errorMessage && <Text style={styles.error}>{dispatch.errorMessage}</Text>}
      {openError && (
        <Text accessibilityRole="alert" style={styles.error}>
          {openError}
        </Text>
      )}
      {action.error && <Text style={styles.error}>{action.error.message}</Text>}

      {canRun && !matched && (
        <>
          <WorkspaceComputerPicker disabled={action.busy} />
          {computer && !hosts.isPending && (
            <Text style={styles.meta}>
              {hosts.problem ??
                t('projectAssistant.dispatchComputer', 'Choose the computer for this task.')}
            </Text>
          )}
        </>
      )}
      <View style={styles.row}>
        {actions.confirm && (
          <>
            <Action
              primary
              disabled={action.busy || !matched}
              label={t('projectAssistant.dispatchConfirmRun', 'Confirm & run locally')}
              onPress={() => {
                void action.run(['confirm-dispatch', dispatch.id], async (requestId) => {
                  await valueOf(
                    bridge.confirmLocalDispatch({
                      projectId: dispatch.projectId,
                      dispatchId: dispatch.id,
                      expectedProposalHash: dispatch.proposalHash,
                      requestId
                    })
                  )
                  refreshDispatches()
                })
              }}
            />
            <Action
              disabled={action.busy}
              label={t('projectAssistant.cancel', 'Cancel')}
              onPress={() => {
                void action.run(['cancel-dispatch', dispatch.id], async (requestId) => {
                  await valueOf(
                    bridge.cancelLocalDispatch({
                      projectId: dispatch.projectId,
                      dispatchId: dispatch.id,
                      requestId
                    })
                  )
                  refreshDispatches()
                })
              }}
            />
          </>
        )}

        {pairedHostId && target && (
          <Action label={openLabel} disabled={openingSession} onPress={() => void openSession()} />
        )}

        {actions.stop && (
          <Action
            disabled={action.busy}
            label={t('projectAssistant.stop', 'Stop')}
            onPress={() => {
              void action.run(['stop-dispatch', dispatch.id], async (requestId) => {
                await valueOf(
                  bridge.cancelLocalDispatch({
                    projectId: dispatch.projectId,
                    dispatchId: dispatch.id,
                    requestId
                  })
                )
                refreshDispatches()
              })
            }}
          />
        )}

        {(actions.share || actions.proposeFollowUp) && (
          <>
            {actions.share && (
              <Action
                disabled={action.busy}
                label={t('projectAssistant.dispatchShareToRoom', 'Share to room')}
                onPress={() => {
                  const digest = dispatch.resultDigest
                  if (!digest) {
                    return
                  }
                  void action.run(['share-dispatch', dispatch.id], async (requestId) => {
                    await valueOf(
                      bridge.shareLocalDispatchResult({
                        projectId: dispatch.projectId,
                        dispatchId: dispatch.id,
                        expectedResultDigest: digest,
                        requestId
                      })
                    )
                    refreshDispatches()
                  })
                }}
              />
            )}
            {actions.proposeFollowUp && (
              <Action
                disabled={action.busy || !matched}
                label={t('projectAssistant.dispatchProposeFix', 'Propose fix')}
                onPress={() => {
                  void action.run(['propose-fix', dispatch.id], async (requestId) => {
                    await valueOf(
                      bridge.proposeFollowUpModifyDispatch({
                        projectId: dispatch.projectId,
                        inspectDispatchId: dispatch.id,
                        requestId
                      })
                    )
                    refreshDispatches()
                  })
                }}
              />
            )}
          </>
        )}

        {actions.abandonRetry &&
          (confirmingAbandonRetry ? (
            <View style={cardStyles.securityBox}>
              <Text style={styles.meta}>
                {t(
                  'projectAssistant.dispatchAbandonRetryWarning',
                  'Previous local host outcome is unknown. Abandon it and start a new attempt?'
                )}
              </Text>
              <View style={styles.row}>
                <Action
                  primary
                  disabled={action.busy || !matched}
                  label={t(
                    'projectAssistant.dispatchConfirmAbandonRetry',
                    'Confirm abandon & retry'
                  )}
                  onPress={() => {
                    setConfirmingAbandonRetry(false)
                    void action.run(['retry-dispatch', dispatch.id], async (requestId) => {
                      await valueOf(
                        bridge.retryLocalDispatch({
                          projectId: dispatch.projectId,
                          dispatchId: dispatch.id,
                          requestId
                        })
                      )
                      refreshDispatches()
                    })
                  }}
                />
                <Action
                  disabled={action.busy}
                  label={t('projectAssistant.cancel', 'Cancel')}
                  onPress={() => {
                    setConfirmingAbandonRetry(false)
                  }}
                />
              </View>
            </View>
          ) : (
            <Action
              disabled={action.busy || !matched}
              label={t('projectAssistant.dispatchAbandonAndRetry', 'Abandon & retry')}
              onPress={() => {
                setConfirmingAbandonRetry(true)
              }}
            />
          ))}

        {actions.retry && (
          <Action
            disabled={action.busy || !matched}
            label={t('projectAssistant.dispatchRetry', 'Retry')}
            onPress={() => {
              void action.run(['retry-dispatch', dispatch.id], async (requestId) => {
                await valueOf(
                  bridge.retryLocalDispatch({
                    projectId: dispatch.projectId,
                    dispatchId: dispatch.id,
                    requestId
                  })
                )
                refreshDispatches()
              })
            }}
          />
        )}
      </View>
    </View>
  )
}
