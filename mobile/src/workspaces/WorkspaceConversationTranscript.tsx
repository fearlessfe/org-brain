import type {
  LocalDispatchRecord,
  Message,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { Fragment } from 'react'
import { Text, View } from 'react-native'
import { useMobileMessageTime } from '../session/native-chat/transcript/messages/use-mobile-message-time'
import { useWorkspaceStyles } from './WorkspaceControls'
import { WorkspaceLocalDispatchCard } from './WorkspaceLocalDispatchCard'
import { WorkspaceMessageImages } from './WorkspaceMessageImages'

export function WorkspaceConversationTranscript({
  bridge,
  messages,
  dispatches,
  subject,
  apiOrigin,
  writable
}: {
  bridge: ProjectAssistantBridge
  messages: readonly Message[]
  dispatches: readonly LocalDispatchRecord[]
  subject: string
  apiOrigin?: string
  writable: boolean
}) {
  const styles = useWorkspaceStyles()
  const time = useMobileMessageTime(messages.length > 0)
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
      {messages.map((m, index) => {
        const at = Date.parse(m.createdAt)
        const previous = messages[index - 1]
        const lastAt = previous ? Date.parse(previous.createdAt) : null
        const showTime =
          lastAt === null ||
          at - lastAt >= 30 * 60_000 ||
          new Date(at).toDateString() !== new Date(lastAt).toDateString()
        const mine = m.author.kind === 'user' && m.author.subject === subject
        const inlineDispatches = (m.parts ?? [])
          .map((part) =>
            part.kind === 'tool' && part.localDispatch
              ? dispatches.find((d) => d.id === part.localDispatch?.dispatchId)
              : undefined
          )
          .filter((d): d is LocalDispatchRecord => d !== undefined)
        return (
          <Fragment key={m.id}>
            {showTime && <Text style={styles.timestamp}>{time.dayLabel(at)}</Text>}
            <View style={mine ? styles.user : styles.group}>
              {m.author.kind === 'user' && m.author.subject !== subject && (
                <Text style={styles.meta}>{m.author.subject}</Text>
              )}
              {m.images && m.images.length > 0 && (
                <WorkspaceMessageImages bridge={bridge} images={m.images} />
              )}
              {m.text.length > 0 && (
                <Text selectable style={mine ? styles.ownChat : styles.chat}>
                  {m.text}
                </Text>
              )}
              {inlineDispatches.map((d) => (
                <WorkspaceLocalDispatchCard
                  key={d.id}
                  bridge={bridge}
                  dispatch={d}
                  viewerSubject={subject}
                  apiOrigin={apiOrigin}
                  writable={writable}
                />
              ))}
            </View>
          </Fragment>
        )
      })}
      {standalone.map((d) => (
        <WorkspaceLocalDispatchCard
          key={d.id}
          bridge={bridge}
          dispatch={d}
          viewerSubject={subject}
          apiOrigin={apiOrigin}
          writable={writable}
        />
      ))}
    </>
  )
}
