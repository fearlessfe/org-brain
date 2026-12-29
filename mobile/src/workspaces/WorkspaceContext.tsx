import { useState } from 'react'
import { Text, View } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import type {
  ContextEntry,
  Project,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { MessageBox } from '../components/composer-input/MessageBox'
import { ListGroup, SectionHeader } from '../components/list/ListGroup'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
import { useWorkspaceAction } from './workspace-queries'
import { valueOf } from './workspace-service'

export function WorkspaceContext({
  bridge,
  project
}: {
  bridge: ProjectAssistantBridge
  project: Project
}) {
  const styles = useWorkspaceStyles()
  const t = useMobileTranslation()
  const projectId = project.id
  const query = useQuery({
    queryKey: ['context', projectId],
    queryFn: () => valueOf(bridge.getContext({ projectId })),
    refetchInterval: 15000
  })
  const [text, setText] = useState('')
  const action = useWorkspaceAction()
  return (
    <>
      <QueryFeedback query={query} />
      {!query.error && query.data && (
        <>
          <View>
            <SectionHeader
              first
              title={t('projectAssistant.context', 'Context')}
              count={query.data.entries.length}
              trailing={t('task.version', 'v{{version}}', { version: query.data.version })}
            />
            {query.data.entries.length > 0 && <ContextEntries entries={query.data.entries} />}
          </View>
          {project.status === 'active' && (
            <>
              <MessageBox
                value={text}
                onChangeText={setText}
                placeholder={t('projectAssistant.background', 'Background')}
                accessibilityLabel={t('projectAssistant.background', 'Background')}
              />
              <SheetPrimaryButton
                busy={action.busy}
                label={t('projectAssistant.save', 'Save')}
                disabled={action.busy || !text.trim()}
                onPress={async () => {
                  if (!query.data) {
                    return
                  }
                  const change = {
                    projectId,
                    expectedVersion: query.data.version,
                    patch: [
                      {
                        kind: 'add',
                        category: 'background',
                        text: text.trim(),
                        source: { kind: 'manual' }
                      }
                    ]
                  } as const
                  if (
                    await action.run(change, (requestId) =>
                      valueOf(
                        bridge.patchContext({ ...change, patch: [...change.patch], requestId })
                      )
                    )
                  ) {
                    setText('')
                  }
                }}
              />
            </>
          )}
        </>
      )}
      {action.error && <Text style={styles.error}>{action.error.message}</Text>}
    </>
  )
}

export function ContextEntries({ entries }: { entries: ContextEntry[] }) {
  const styles = useWorkspaceStyles()
  return (
    <ListGroup>
      {entries.map((entry) => (
        <View key={entry.id} style={styles.entry}>
          <Text selectable style={styles.body}>
            {entry.text}
          </Text>
        </View>
      ))}
    </ListGroup>
  )
}
