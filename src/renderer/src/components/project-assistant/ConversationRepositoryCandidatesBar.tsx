import { useEffect, useMemo, useState } from 'react'
import { FolderGit2 } from 'lucide-react'
import type { Message } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import {
  collectExistingCloneKeys,
  extractRepositoryCandidates
} from './conversation-repository-candidates'
import { RepositoryCandidatesDialog } from './RepositoryCandidatesDialog'
import { useEligibleRepositoryCatalogs } from './use-repository-row-actions'

const EMPTY_MESSAGES: readonly Message[] = []
const DISMISSED_STORAGE_PREFIX = 'orca:project-assistant:dismissed-repo-candidates:'

function readDismissedKeys(projectId: string | undefined): Set<string> {
  if (!projectId) {
    return new Set()
  }
  try {
    const raw = window.localStorage.getItem(`${DISMISSED_STORAGE_PREFIX}${projectId}`)
    if (!raw) {
      return new Set()
    }
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? new Set(parsed.filter((entry): entry is string => typeof entry === 'string'))
      : new Set()
  } catch {
    return new Set()
  }
}

function writeDismissedKeys(projectId: string, keys: ReadonlySet<string>): void {
  try {
    window.localStorage.setItem(
      `${DISMISSED_STORAGE_PREFIX}${projectId}`,
      JSON.stringify([...keys])
    )
  } catch {
    /* Ignore storage quota or private mode errors. */
  }
}

export function ConversationRepositoryCandidatesBar({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const t = useTranslate()
  const project = state.selectedProject
  const { localCatalog } = useEligibleRepositoryCatalogs()
  const [dialogOpen, setDialogOpen] = useState(false)
  const [dismissedState, setDismissedState] = useState<{
    projectId: string | undefined
    keys: Set<string>
  }>(() => ({ projectId: project?.id, keys: readDismissedKeys(project?.id) }))
  const dismissedKeys =
    dismissedState.projectId === project?.id ? dismissedState.keys : readDismissedKeys(project?.id)
  const [loadedKeys, setLoadedKeys] = useState<{
    projectId: string
    revision: number
    keys: ReadonlySet<string>
  } | null>(null)

  const messages = state.messages.kind === 'ready' ? state.messages.value.items : EMPTY_MESSAGES
  const activeTurnText = state.turn?.text ?? ''
  const activeTurnParts = state.turn?.parts

  const baseExistingKeys = useMemo(() => {
    const merged = collectExistingCloneKeys(project?.repositories)
    if (loadedKeys && project && loadedKeys.projectId === project.id) {
      for (const key of loadedKeys.keys) {
        merged.add(key)
      }
    }
    return merged
  }, [project, loadedKeys])

  const allCandidates = useMemo(
    () =>
      extractRepositoryCandidates({
        messages,
        activeTurnText,
        activeTurnParts,
        localCatalog,
        existingCloneKeys: baseExistingKeys
      }),
    [messages, activeTurnText, activeTurnParts, localCatalog, baseExistingKeys]
  )

  const hasConversationMatch = allCandidates.some(
    (item) => item.source !== 'local' && !item.assistantOnly
  )

  useEffect(() => {
    if (!project || !hasConversationMatch) {
      return
    }
    if (
      loadedKeys &&
      loadedKeys.projectId === project.id &&
      loadedKeys.revision === project.revision
    ) {
      return
    }
    let active = true
    void store.listProjectRepositories(project.id).then((result) => {
      if (!active || result.kind !== 'ok') {
        return
      }
      setLoadedKeys({
        projectId: project.id,
        revision: project.revision,
        keys: new Set(result.value.items.map((item) => item.canonicalCloneKey))
      })
    })
    return () => {
      active = false
    }
  }, [project, hasConversationMatch, loadedKeys, store])

  if (!project) {
    return null
  }

  const visibleConversationCandidates = allCandidates.filter(
    (item) => item.source !== 'local' && !item.assistantOnly && !dismissedKeys.has(item.cloneKey)
  )

  if (visibleConversationCandidates.length === 0 && !dialogOpen) {
    return null
  }

  const previewNames = visibleConversationCandidates
    .slice(0, 3)
    .map((item) => item.name)
    .join(', ')

  return (
    <div className="mx-auto w-full max-w-4xl shrink-0 px-2 pt-2 sm:px-6">
      {visibleConversationCandidates.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-card px-3 py-2 text-xs">
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <FolderGit2 className="size-4 shrink-0 text-muted-foreground" />
            <span className="truncate text-foreground">
              {t(
                'projectAssistant.detectedRepositoriesBanner',
                'Detected {{count}} unlinked repositories in chat: {{names}}',
                {
                  count: visibleConversationCandidates.length,
                  names: previewNames
                }
              )}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button type="button" size="xs" variant="outline" onClick={() => setDialogOpen(true)}>
              {t('projectAssistant.selectAndAddRepositories', 'Select & add…')}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => {
                const next = new Set(dismissedKeys)
                for (const item of visibleConversationCandidates) {
                  next.add(item.cloneKey)
                }
                writeDismissedKeys(project.id, next)
                setDismissedState({ projectId: project.id, keys: next })
              }}
            >
              {t('projectAssistant.dismiss', 'Dismiss')}
            </Button>
          </div>
        </div>
      )}

      <RepositoryCandidatesDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        candidates={allCandidates}
        defaultSelectConversation
        project={project}
        store={store}
        onSaved={({ structured }) => {
          if (structured) {
            setLoadedKeys({
              projectId: project.id,
              revision: structured.revision,
              keys: new Set(structured.items.map((item) => item.canonicalCloneKey))
            })
          }
        }}
      />
    </div>
  )
}
