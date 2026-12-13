import { useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  MAX_MESSAGE_IMAGES,
  isWorkspaceAgentConversation,
  supportsMessageImages,
  supportsRoomChatQueue
} from '@orca-cloud/project-assistant-contract'
import type {
  Conversation,
  ProjectAssistantBridge,
  TurnEvent,
  TurnId,
  TurnMode
} from '@orca-cloud/project-assistant-contract'
import { isActiveTurn, listRoomMessages } from '../../../src/shared/project-assistant-room-turn'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useKeyboardOcclusion } from '../platform/keyboard/keyboard-occlusion'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { WorkspaceConversationTranscript } from './WorkspaceConversationTranscript'
import { WorkspaceDraftImageGrid } from './WorkspaceDraftImageGrid'
import {
  WorkspaceLocalExecutionBar,
  useWorkspaceLocalDispatches
} from './WorkspaceLocalExecutionBar'
import {
  WorkspaceImagePermissionError,
  WorkspaceImageTooLargeError,
  pickWorkspaceImages,
  type PickedWorkspaceImage
} from './workspace-image-picker'
import { useWorkspaceAction, useWorkspacePage } from './workspace-queries'
import { workspaceWorkerLabel } from './use-device-execution-hosts'
import { useRoomCliIntent } from './use-room-cli-intent'
import { valueOf } from './workspace-service'

export function WorkspaceConversation({
  bridge,
  room,
  subject,
  apiOrigin,
  writable,
  pairedHostId
}: {
  bridge: ProjectAssistantBridge
  room: Conversation
  subject: string
  apiOrigin?: string
  pairedHostId: string
  writable: boolean
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const cache = useQueryClient()
  const conversationId = room.id
  const capabilities = useQuery({
    queryKey: ['workspace-capabilities'],
    queryFn: () => valueOf(bridge.getCapabilities({})),
    staleTime: 60_000
  })
  const queueEnabled =
    !isWorkspaceAgentConversation(room) && supportsRoomChatQueue(capabilities.data)
  const page = useWorkspacePage(
    ['messages', conversationId, queueEnabled ? 'queue' : 'latest'],
    (cursor) =>
      listRoomMessages(bridge, {
        conversationId,
        cursor,
        direction: 'latest',
        limit: 30,
        ...(queueEnabled && { includeActiveTurn: true })
      }),
    10000
  )
  const messages = page.data?.pages.toReversed().flatMap((p) => p.items) ?? []
  const latest = messages.at(-1)?.turnId
  const [sent, setSent] = useState<{ id: TurnId; previous?: TurnId } | null>(null)
  const turnId =
    page.data?.pages[0]?.activeTurnId ??
    (sent && (!latest || latest === sent.previous) ? sent.id : latest)
  const turn = useQuery({
    queryKey: ['turn', turnId],
    enabled: !!turnId,
    queryFn: () => valueOf(bridge.getTurn({ turnId: turnId! })),
    refetchInterval: (q) => (q.state.data && isActiveTurn(q.state.data) ? 2500 : false)
  })
  const running = turn.data && isActiveTurn(turn.data)
  const [event, setEvent] = useState<TurnEvent | null>(null)
  const attempt = turn.data?.attempt.id
  useEffect(() => {
    if (!running || !turnId) {
      return
    }
    let closed = false
    let off: (() => void) | undefined
    void bridge
      .watchTurn({ turnId }, (result) => {
        if (!closed && result.kind === 'ok') {
          setEvent(result.value)
        }
      })
      .then((result) => {
        if (result.kind === 'ok') {
          off = result.value.unsubscribe
          if (closed) {
            off()
          }
        }
      })
    return () => {
      closed = true
      off?.()
    }
  }, [bridge, running, turnId, attempt])
  useEffect(() => {
    if (turn.data && !isActiveTurn(turn.data)) {
      void cache.invalidateQueries({ queryKey: ['messages', conversationId] })
      void cache.invalidateQueries({ queryKey: ['plans', room.projectId] })
      void cache.invalidateQueries({ queryKey: ['local-dispatches', conversationId] })
    }
  }, [cache, conversationId, turn.data, room.projectId])
  const [text, setText] = useState('')
  const [images, setImages] = useState<PickedWorkspaceImage[]>([])
  const [pickingImages, setPickingImages] = useState(false)
  const [imageError, setImageError] = useState<string | null>(null)
  const [plan, setPlan] = useState(false)
  const [title, setTitle] = useState('')
  const localDispatches = useWorkspaceLocalDispatches({
    bridge,
    projectId: room.projectId,
    conversationId,
    pairedHostId,
    subject,
    apiOrigin,
    plan,
    capabilitiesData: capabilities.data
  })
  const { dispatches } = localDispatches
  const keyboardHeight = useKeyboardOcclusion()
  const canQueue = !plan && turn.data?.mode.kind === 'chat' && queueEnabled
  const action = useWorkspaceAction()
  const scroll = useRef<ScrollViewInstance>(null)
  const atBottom = useRef(true)
  useEffect(() => {
    if (keyboardHeight > 0 && atBottom.current) {
      scroll.current?.scrollToEnd({ animated: false })
    }
  }, [keyboardHeight])
  const mode: TurnMode = plan ? { kind: 'new-plan', title: title.trim() } : { kind: 'chat' }
  const attachImages = async () => {
    if (pickingImages || action.busy) {
      return
    }
    if (MAX_MESSAGE_IMAGES - images.length <= 0) {
      setImageError(
        t('projectAssistant.imageLimitReached', 'Up to {{max}} images per message.', {
          max: MAX_MESSAGE_IMAGES
        })
      )
      return
    }
    setPickingImages(true)
    setImageError(null)
    try {
      const picked = await pickWorkspaceImages(MAX_MESSAGE_IMAGES - images.length)
      if (picked.length > 0) {
        setImages((current) => [...current, ...picked].slice(0, MAX_MESSAGE_IMAGES))
      }
    } catch (error) {
      const message =
        error instanceof WorkspaceImagePermissionError
          ? t('projectAssistant.imagePermissionDenied', 'Photo permission denied.')
          : error instanceof WorkspaceImageTooLargeError
            ? t('projectAssistant.imageTooLarge', 'Image is too large to send.')
            : t(
                'projectAssistant.imageAttachFailed',
                'Could not attach image. Choose a smaller PNG, JPEG, GIF or WebP image.'
              )
      setImageError(message)
    } finally {
      setPickingImages(false)
    }
  }
  const hasDraft = text.trim().length > 0 || images.length > 0
  const { request, matches, target, selectWorker, roomCli, cliProblem, executionBlocked } =
    useRoomCliIntent({
      bridge,
      projectId: room.projectId,
      pairedHostId,
      subject,
      apiOrigin,
      plan,
      text,
      hasImages: images.length > 0,
      capabilities
    })
  const localExecBlocked = !roomCli && localDispatches.localExecutionBlocked
  const send = async () => {
    if (executionBlocked || localExecBlocked) {
      return
    }
    if (images.length > 0 && capabilities.data && !supportsMessageImages(capabilities.data)) {
      setImageError(
        t('projectAssistant.imagesUnavailable', 'Update the workspace service to send images.')
      )
      return
    }
    const attached = images.map(({ mediaType, data }) => ({ mediaType, data }))
    const localExecutionGrant = !roomCli ? localDispatches.localExecutionGrant : undefined
    const input = {
      text: text.trim(),
      ...(attached.length ? { images: attached } : {}),
      conversationId,
      mode,
      ...(roomCli && { roomCli }),
      ...(localExecutionGrant && { localExecutionGrant })
    }
    if (
      await action.run(input, async (requestId) => {
        const next = await valueOf(bridge.submitTurn({ ...input, requestId }))
        cache.setQueryData(['turn', next.id], next)
        setSent({ id: next.id, previous: latest })
      })
    ) {
      setText('')
      setImages([])
      setImageError(null)
      setTitle('')
      setPlan(false)
      atBottom.current = true
    }
  }
  return (
    <View style={styles.screen}>
      <ScrollView
        ref={scroll}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode="interactive"
        contentContainerStyle={styles.stack}
        onContentSizeChange={() => {
          if (atBottom.current) {
            scroll.current?.scrollToEnd({ animated: false })
          }
        }}
        onScroll={({ nativeEvent: e }) => {
          atBottom.current =
            e.contentSize.height - e.layoutMeasurement.height - e.contentOffset.y < 80
        }}
        scrollEventThrottle={100}
      >
        <QueryFeedback query={page} />
        {page.hasNextPage && (
          <Action
            label={t('projectAssistant.olderMessages', 'Older messages')}
            onPress={() => {
              atBottom.current = false
              void page.fetchNextPage()
            }}
          />
        )}
        {!page.error && (
          <WorkspaceConversationTranscript
            bridge={bridge}
            messages={messages}
            dispatches={dispatches}
            subject={subject}
            pairedHostId={pairedHostId}
            apiOrigin={apiOrigin}
            writable={writable}
          />
        )}
        {running && (
          <Text style={styles.body}>
            {event?.attemptId === attempt && event?.event.kind === 'checkpoint'
              ? event.event.text
              : turn.data?.attempt.state.kind === 'queued'
                ? t('projectAssistant.queued', 'Waiting to generate…')
                : t('projectAssistant.generating', 'Generating…')}
          </Text>
        )}
        {turn.data?.attempt.state.kind === 'failed' && (
          <Text style={styles.error}>{turn.data.attempt.state.error.message}</Text>
        )}
        {turn.error && <QueryFeedback query={turn} />}
      </ScrollView>
      {writable && (
        <View style={styles.composer}>
          {plan && (
            <TextField
              label={t('projectAssistant.planTitle', 'Plan title')}
              value={title}
              editable={!action.busy}
              onChangeText={setTitle}
              maxLength={200}
            />
          )}
          <WorkspaceDraftImageGrid
            images={images}
            busy={action.busy}
            onRemove={(imageId) => {
              setImages((current) => current.filter((item) => item.id !== imageId))
              setImageError(null)
            }}
          />
          {!plan && localDispatches.supported && (
            <WorkspaceLocalExecutionBar
              mode={localDispatches.localExecMode}
              setMode={localDispatches.setLocalExecMode}
              busy={action.busy}
              problem={localDispatches.localExecutionProblem}
            />
          )}
          <TextField
            multiline
            style={styles.messageField}
            label={t('projectAssistant.message', 'Message')}
            value={text}
            editable={!action.busy}
            onChangeText={setText}
            maxLength={48000}
          />
          <View style={styles.row}>
            <Action
              label={t('projectAssistant.attachImage', 'Attach image')}
              disabled={action.busy || pickingImages || images.length >= MAX_MESSAGE_IMAGES}
              onPress={() => void attachImages()}
            />
            <Action
              label={
                plan
                  ? t('projectAssistant.cancel', 'Cancel')
                  : t('projectAssistant.generatePlan', 'Generate a plan')
              }
              disabled={action.busy || running}
              onPress={() => setPlan(!plan)}
            />
            {running && turn.data && (!canQueue || !hasDraft) ? (
              <Action
                label={t('projectAssistant.stop', 'Stop')}
                disabled={action.busy}
                onPress={() => {
                  const current = turn.data
                  if (current) {
                    void action.run(['stop', current.attempt.id], (requestId) =>
                      valueOf(
                        bridge.cancelTurn({
                          turnId: current.id,
                          expectedAttemptId: current.attempt.id,
                          requestId
                        })
                      )
                    )
                  }
                }}
              />
            ) : (
              <Action
                primary
                label={t('projectAssistant.send', 'Send')}
                disabled={
                  executionBlocked ||
                  localExecBlocked ||
                  !hasDraft ||
                  action.busy ||
                  pickingImages ||
                  (plan && !title.trim())
                }
                onPress={() => void send()}
              />
            )}
          </View>
          {request && !images.length && matches && matches.length > 1 && (
            <View style={styles.row}>
              {matches.map((host) => (
                <Action
                  key={host.id}
                  primary={target?.id === host.id}
                  label={workspaceWorkerLabel(host, matches)}
                  onPress={() => selectWorker(host.id)}
                />
              ))}
            </View>
          )}
          {cliProblem && (
            <Text accessibilityRole="alert" style={styles.error}>
              {cliProblem}
            </Text>
          )}
          {imageError && <Text style={styles.error}>{imageError}</Text>}
          {action.error && <Text style={styles.error}>{action.error.message}</Text>}
        </View>
      )}
    </View>
  )
}
