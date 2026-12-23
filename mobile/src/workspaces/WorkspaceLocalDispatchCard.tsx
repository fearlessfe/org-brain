import type {
  LocalDispatchRecord,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  localDispatchActionAvailability,
  localDispatchStatusText
} from '../../../src/shared/project-assistant-dispatch-presentation'
import { useState } from 'react'
import { Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useOpenMobileSession } from '../session/use-open-mobile-session'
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
  const openMobileSession = useOpenMobileSession()
  const { computer } = useWorkspaceComputer()
  const pairedHostId = computer?.id
  const { client, state: hostConnectionState } = useHostClient(pairedHostId)
  const [confirmingAbandonRetry, setConfirmingAbandonRetry] = useState(false)
  const isRequester = dispatch.requestedBy === viewerSubject
  const apiOrigin = explicitApiOrigin ?? resolveWorkspaceApiOrigin() ?? undefined

  const targetQuery = useQuery({
    queryKey: [
      'workspace-dispatch-target',
      pairedHostId,
      dispatch.projectId,
      dispatch.id,
      dispatch.status
    ],
    enabled:
      isRequester &&
      dispatch.status !== 'awaiting-confirmation' &&
      client !== null &&
      hostConnectionState === 'connected' &&
      Boolean(apiOrigin),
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

  const repoName =
    dispatch.repositories[0]?.repositoryName ?? t('projectAssistant.repositories', 'Repositories')
  const agentName = dispatch.resolvedAgent ?? dispatch.preferredAgent
  const actionLabel =
    dispatch.action === 'inspect'
      ? t('projectAssistant.dispatchActionInspect', 'Inspect · read-only')
      : t('projectAssistant.dispatchActionModify', 'Modify · local worktree')

  const statusLabel = localDispatchStatusText(dispatch, t)
  const actions = localDispatchActionAvailability(dispatch, isRequester, writable)

  const canRun = actions.confirm || actions.retry || actions.abandonRetry || actions.proposeFollowUp
  const hosts = useDeviceExecutionHosts(bridge, dispatch.projectId, canRun, {
    expectedSubject: viewerSubject,
    apiOrigin
  })
  const matched = hosts.data?.some((host) => host.id === dispatch.hostId)
  const resolvedTarget = hostConnectionState === 'connected' ? targetQuery.data : null

  return (
    <View style={cardStyles.card}>
      <Text style={styles.meta}>
        {[actionLabel, repoName, agentName, dispatch.hostLabel, statusLabel]
          .filter(Boolean)
          .join(' · ')}
      </Text>
      <Text style={styles.title}>{dispatch.taskTitle}</Text>

      {dispatch.status === 'awaiting-confirmation' && dispatch.taskPrompt && (
        <View style={cardStyles.securityBox}>
          <Text style={styles.meta}>{dispatch.taskPrompt}</Text>
          <Text style={styles.meta}>
            {t(
              'projectAssistant.dispatchDeliveryLocalOnly',
              'Delivery: local Git worktree only (no auto-commit, push, or PR)'
            )}
          </Text>
          <Text style={styles.meta}>
            {dispatch.resultVisibility === 'requester-only'
              ? t('projectAssistant.dispatchVisibilityPrivate', 'Visibility: only you')
              : t('projectAssistant.dispatchVisibilityRoom', 'Visibility: shared room')}
          </Text>
          <Text style={styles.meta}>
            {t(
              'projectAssistant.dispatchTrustBoundaryWarning',
              'Confirming runs this agent on your computer with your local user permissions inside an isolated Git worktree. A Git worktree isolates branches, not your operating system.'
            )}
          </Text>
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

        {pairedHostId && resolvedTarget && dispatch.status !== 'awaiting-confirmation' && (
          <Action
            label={t('projectAssistant.dispatchOpenLocalSession', 'Open local session')}
            onPress={() => {
              openMobileSession({
                hostId: pairedHostId,
                worktreeId: resolvedTarget.worktreeId,
                name: resolvedTarget.worktreeName,
                standalone: true
              })
            }}
          />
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
