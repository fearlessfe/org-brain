import { ScrollView, Text, View } from 'react-native'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, useWorkspaceStyles } from './WorkspaceControls'
import { workspaceWorkerLabel } from './use-device-execution-hosts'
import type { useRoomCliIntent } from './use-room-cli-intent'

export function RoomCliOptions({
  intent,
  busy,
  hasImages
}: {
  intent: ReturnType<typeof useRoomCliIntent>
  busy: boolean
  hasImages: boolean
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const {
    request,
    matches,
    target,
    selectWorker,
    candidates,
    repository,
    selectRepository,
    recheck,
    checking,
    cliProblem
  } = intent
  return (
    <>
      {request && !hasImages && matches && matches.length > 1 && (
        <View style={styles.row}>
          {matches.map((host) => (
            <Action
              key={host.id}
              disabled={busy}
              selected={target?.id === host.id}
              label={workspaceWorkerLabel(host, matches)}
              onPress={() => selectWorker(host.id)}
            />
          ))}
        </View>
      )}
      {cliProblem && (
        <Text accessibilityRole="alert" style={candidates.length ? styles.body : styles.error}>
          {cliProblem}
        </Text>
      )}
      {recheck && (
        <Action
          disabled={checking}
          label={t('home.workspaceRecheck', 'Check again')}
          onPress={recheck}
        />
      )}
      {candidates.length > 0 && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.row}
          style={{ flexGrow: 0 }}
        >
          {candidates.map((item) => (
            <Action
              key={item.repositoryId}
              selected={repository?.repositoryId === item.repositoryId}
              label={
                candidates.some(
                  (other) => other.repositoryId !== item.repositoryId && other.name === item.name
                )
                  ? item.repositoryUrl
                  : item.name
              }
              disabled={busy}
              onPress={() => selectRepository(item.repositoryId)}
            />
          ))}
        </ScrollView>
      )}
    </>
  )
}
