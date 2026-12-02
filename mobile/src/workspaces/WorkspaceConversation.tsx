import { useEffect, useRef, useState } from 'react'
import { ScrollView, Text, View, type ScrollViewInstance } from 'react-native'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import type {
  Conversation,
  ProjectAssistantBridge,
  Turn,
  TurnEvent,
  TurnId,
  TurnMode
} from '@orca-cloud/project-assistant-contract'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, QueryFeedback, styles } from './WorkspaceControls'
import { useWorkspaceAction, useWorkspacePage } from './workspace-queries'
import { valueOf } from './workspace-service'

function active(turn?: Turn) {
  return !!turn && ['queued', 'extracting', 'streaming'].includes(turn.attempt.state.kind)
}
export function WorkspaceConversation({
  bridge,
  room,
  writable
}: {
  bridge: ProjectAssistantBridge
  room: Conversation
  writable: boolean
}) {
  const t = useMobileTranslation()
  const cache = useQueryClient()
  const conversationId = room.id
  const page = useWorkspacePage(
    ['messages', conversationId],
    (cursor) => bridge.listMessages({ conversationId, cursor, direction: 'latest', limit: 30 }),
    10000
  )
  const messages = page.data?.pages.toReversed().flatMap((p) => p.items) ?? []
  const latest = messages.at(-1)
  const [sent, setSent] = useState<{ id: TurnId; previous?: TurnId } | null>(null)
  const turnId = sent && (!latest || latest.turnId === sent.previous) ? sent.id : latest?.turnId
  const turn = useQuery({
    queryKey: ['turn', turnId],
    enabled: !!turnId,
    queryFn: () => valueOf(bridge.getTurn({ turnId: turnId! })),
    refetchInterval: (q) => (active(q.state.data) ? 2500 : false)
  })
  const running = active(turn.data)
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
    if (turn.data && !active(turn.data)) {
      void cache.invalidateQueries({ queryKey: ['messages', conversationId] })
      void cache.invalidateQueries({ queryKey: ['plans', room.projectId] })
    }
  }, [cache, conversationId, turn.data, room.projectId])
  const [text, setText] = useState('')
  const [plan, setPlan] = useState(false)
  const [title, setTitle] = useState('')
  const action = useWorkspaceAction()
  const scroll = useRef<ScrollViewInstance>(null)
  const atBottom = useRef(true)
  const mode: TurnMode = plan ? { kind: 'new-plan', title: title.trim() } : { kind: 'chat' }
  const send = async () => {
    const input = { text: text.trim(), conversationId, mode }
    if (
      await action.run(input, async (requestId) => {
        const next = await valueOf(bridge.submitTurn({ ...input, requestId }))
        cache.setQueryData(['turn', next.id], next)
        setSent({ id: next.id, previous: latest?.turnId })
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
              <Text selectable style={styles.body}>
                {m.text}
              </Text>
            </View>
          ))}
        {running && (
          <Text style={styles.body}>
            {event?.attemptId === attempt && event?.event.kind === 'checkpoint'
              ? event.event.text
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
            {running && turn.data ? (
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
                disabled={!text.trim() || action.busy || (plan && !title.trim())}
                onPress={() => void send()}
              />
            )}
          </View>
          {action.error && <Text style={styles.error}>{action.error.message}</Text>}
        </View>
      )}
    </View>
  )
}
