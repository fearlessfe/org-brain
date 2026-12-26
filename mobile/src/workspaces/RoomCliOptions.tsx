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
    mention,
    suggestions,
    findingAgents,
    chooseAgent,
    canSelectFolder,
    projectWorkspace,
    temporaryWorkspace,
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
      {findingAgents && (
        <Text style={styles.meta}>
          {t('home.workspaceFindingAgents', 'Checking available agents…')}
        </Text>
      )}
      {mention && suggestions.length > 0 && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.row}
          style={{ flexGrow: 0 }}
        >
          {suggestions.map((agent) => (
            <Action
              key={agent}
              disabled={busy}
              label={`@${agent}`}
              onPress={() => chooseAgent(agent)}
            />
          ))}
        </ScrollView>
      )}
      {projectWorkspace && !mention && (
        <Text style={styles.meta}>
          {t('home.workspaceProjectFolder', 'Files stay in the project folder on this computer')}
        </Text>
      )}
      {temporaryWorkspace && !mention && (
        <Text style={styles.meta}>
          {t('home.workspaceTemporary', 'No repository · Runs in a temporary folder')}
        </Text>
      )}
      {(request || mention) && !hasImages && matches && matches.length > 1 && (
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
      {(canSelectFolder || candidates.length > 0) && (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.row}
          style={{ flexGrow: 0 }}
        >
          {canSelectFolder && (
            <Action
              disabled={busy}
              label={t('projectAssistant.folderTitle', 'Project folder')}
              selected={Boolean(projectWorkspace)}
              onPress={() => selectRepository('folder')}
            />
          )}
          {candidates.map((item) => (
            <Action
              key={item.repositoryId}
              selected={repository?.repositoryId === item.repositoryId}
              label={
                candidates.some(
                  (other) => other.repositoryId !== item.repositoryId && other.name === item.name
                )
                  ? item.repositoryUrl.startsWith('local-git://')
                    ? [item.name, item.repositoryId.slice(0, 6)].join(' · ')
                    : item.repositoryUrl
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
