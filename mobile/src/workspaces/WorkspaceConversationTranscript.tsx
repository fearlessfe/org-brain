import type {
  LocalDispatchRecord,
  Message,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { Text, View } from 'react-native'
import { useWorkspaceStyles } from './WorkspaceControls'
import { WorkspaceLocalDispatchCard } from './WorkspaceLocalDispatchCard'
import { WorkspaceMessageImages } from './WorkspaceMessageImages'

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
