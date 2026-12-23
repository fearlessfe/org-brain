import { useState } from 'react'
import { Text } from 'react-native'
import { useQuery } from '@tanstack/react-query'
import type { Project, ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import { TextField } from '../components/composer-input/TextField'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { Action, QueryFeedback, useWorkspaceStyles } from './WorkspaceControls'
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
          <Text style={styles.meta}>v{query.data.version}</Text>
          {query.data.entries.map((entry) => (
            <Text key={entry.id} selectable style={styles.body}>
              {entry.text}
            </Text>
          ))}
          {project.status === 'active' && (
            <>
              <TextField
                multiline
                value={text}
                onChangeText={setText}
                label={t('projectAssistant.background', 'Background')}
              />
              <Action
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
