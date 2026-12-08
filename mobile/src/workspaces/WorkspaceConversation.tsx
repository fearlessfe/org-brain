import { useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  isWorkspaceAgentConversation,
  parseRoomCliRequest,
  suggestRoomCliRequest,
  RoomCliIntentSchema,
  supportsRoomCli,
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
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { useWorkspaceAction, useWorkspacePage } from './workspace-queries'
import { useDeviceExecutionHosts, workspaceWorkerLabel } from './use-device-execution-hosts'
import { valueOf } from './workspace-service'

export function WorkspaceConversation({
  bridge,
  room,
  subject,
  owner,
  writable,
  pairedHostId
}: {
  bridge: ProjectAssistantBridge
  room: Conversation
  subject: string
  owner: boolean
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
    }
  }, [cache, conversationId, turn.data, room.projectId])
  const [text, setText] = useState('')
  const [plan, setPlan] = useState(false)
  const [title, setTitle] = useState('')
  const canQueue = !plan && turn.data?.mode.kind === 'chat' && queueEnabled
  const action = useWorkspaceAction()
  const scroll = useRef<ScrollViewInstance>(null)
  const atBottom = useRef(true)
  const mode: TurnMode = plan ? { kind: 'new-plan', title: title.trim() } : { kind: 'chat' }
  const request = plan ? null : parseRoomCliRequest(text)
  const suggested = plan ? null : suggestRoomCliRequest(text)
  const roomCliSupported = Boolean(capabilities.data && supportsRoomCli(capabilities.data))
  const hosts = useDeviceExecutionHosts(
    bridge,
    room.projectId,
    pairedHostId,
    Boolean(request && owner && roomCliSupported)
  )
  const labelMatches = hosts.data?.filter((host) => !request?.host || host.label === request.host)
  const matches = labelMatches?.filter(
    (host) =>
      host.roomStageAgents === undefined ||
      (host.roomStageAgents !== null &&
        (request?.stages.every((stage) => host.roomStageAgents?.includes(stage.agent)) ?? true))
  )
  const [workerId, selectWorker] = useState<string>()
  const target = matches?.length === 1 ? matches[0] : matches?.find((host) => host.id === workerId)
  const cli =
    request && target
      ? RoomCliIntentSchema.safeParse({ ...request, version: 2, hostId: target.id })
      : null
  const legacyMayExecute =
    Boolean(suggested) &&
    capabilities.data?.model.kind === 'supported' &&
    capabilities.data.model.revision.endsWith(':room-cli-v1')
  const unsupported = t(
    'home.workspaceDeviceCliUnavailable',
    'This workspace service cannot run a local agent on the selected computer.'
  )
  function executionProblem() {
    if (!request) {
      if (!suggested) {
        return null
      }
      if (capabilities.error) {
        return capabilities.error.message
      }
      return legacyMayExecute ? unsupported : null
    }
    if (capabilities.isPending) {
      return null
    }
    if (capabilities.error) {
      return capabilities.error.message
    }
    if (!roomCliSupported) {
      return unsupported
    }
    if (!owner) {
      return t(
        'home.workspaceOwnerOnlyCli',
        'Only the workspace owner can run a local agent in a conversation.'
      )
    }
    if (hosts.problem) {
      return hosts.problem
    }
    if (labelMatches?.length === 0) {
      return t(
        'home.workspaceNoHosts',
        'Pair a computer in this workspace’s execution host settings and start orca project worker on that computer.'
      )
    }
    if (labelMatches && labelMatches.length > 0 && matches?.length === 0) {
      return t('home.workspaceNoAgent', 'This computer reports no available agents.')
    }
    if (matches && matches.length > 1 && !target) {
      return t('home.workspaceWorkerAmbiguous', 'Choose a worker on this computer.')
    }
    return cli && !cli.success
      ? t('home.workspaceInvalidStages', 'Include an instruction for each requested agent.')
      : null
  }
  const cliProblem = executionProblem()
  const executionBlocked = Boolean(
    cliProblem || (request && !cli?.success) || (!request && suggested && capabilities.isPending)
  )
  const send = async () => {
    if (executionBlocked) {
      return
    }
    const input = {
      text: text.trim(),
      conversationId,
      mode,
      ...(cli?.success && { roomCli: cli.data })
    }
    if (
      await action.run(input, async (requestId) => {
        const next = await valueOf(bridge.submitTurn({ ...input, requestId }))
        cache.setQueryData(['turn', next.id], next)
        setSent({ id: next.id, previous: latest })
      })
    ) {
      setText('')
      setTitle('')
      setPlan(false)
      atBottom.current = true
    }
  }
  return (
    <View style={styles.screen}>
      <ScrollView
        ref={scroll}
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
        {!page.error &&
          messages.map((m) => (
            <View key={m.id} style={m.author.kind === 'user' ? styles.user : undefined}>
              {m.author.kind === 'user' && m.author.subject !== subject && (
                <Text style={styles.meta}>{m.author.subject}</Text>
              )}
              <Text selectable style={styles.body}>
                {m.text}
              </Text>
            </View>
          ))}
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
          <TextField
            multiline
            label={t('projectAssistant.message', 'Message')}
            value={text}
            editable={!action.busy}
            onChangeText={setText}
            maxLength={48000}
          />
          <View style={styles.row}>
            <Action
              label={
                plan
                  ? t('projectAssistant.cancel', 'Cancel')
                  : t('projectAssistant.generatePlan', 'Generate a plan')
              }
              disabled={action.busy || running}
              onPress={() => setPlan(!plan)}
            />
            {running && turn.data && (!canQueue || !text.trim()) ? (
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
                  executionBlocked || !text.trim() || action.busy || (plan && !title.trim())
                }
                onPress={() => void send()}
              />
            )}
          </View>
          {request && matches && matches.length > 1 && (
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
          {action.error && <Text style={styles.error}>{action.error.message}</Text>}
        </View>
      )}
    </View>
  )
}
