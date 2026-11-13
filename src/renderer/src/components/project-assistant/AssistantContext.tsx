import { useId, useState } from 'react'
import type {
  ContextEntry,
  ContextPatch,
  ContextSource,
  ContextVersion
} from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { translate } from '@/i18n/i18n'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'
import { AssistantMemoryStatus } from './AssistantMemoryStatus'

const categories = ['goal', 'background', 'constraint', 'decision', 'open-question'] as const
export function contextCategory(category: ContextEntry['category']): string {
  switch (category) {
    case 'goal':
      return translate('projectAssistant.goal', 'Goal')
    case 'background':
      return translate('projectAssistant.background', 'Background')
    case 'constraint':
      return translate('projectAssistant.constraint', 'Constraint')
    case 'decision':
      return translate('projectAssistant.decision', 'Decision')
    case 'open-question':
      return translate('projectAssistant.openQuestion', 'Open question')
  }
}
export function AssistantSourceButton({
  source,
  store
}: {
  source: ContextSource
  store: ProjectAssistantStore
}) {
  if (source.kind === 'manual') {
    return (
      <span className="text-xs text-muted-foreground">
        {translate('projectAssistant.manual', 'Manually entered')}
      </span>
    )
  }
  return (
    <Button
      variant="link"
      size="sm"
      onClick={() => {
        void store.showSource(source)
      }}
    >
      {source.kind === 'message'
        ? translate('projectAssistant.viewMessageSource', 'View source message')
        : translate('projectAssistant.viewPlanSource', 'View source plan')}
    </Button>
  )
}
type Editor = {
  baseVersion: number
  text: string
  category: ContextEntry['category']
  entry: ContextEntry | null
}
export function AssistantContext({
  store,
  state,
  readOnly
}: {
  store: ProjectAssistantStore
  state: AssistantState
  readOnly: boolean
}) {
  const id = useId()
  const [editor, setEditor] = useState<Editor | null>(null)
  const [savedVersion, setSavedVersion] = useState<number | null>(null)
  const [historyVersion, setHistoryVersion] = useState('0')
  const busy = state.pending !== null
  const save = async () => {
    if (!editor) {
      return
    }
    const patch: ContextPatch = editor.entry
      ? [
          {
            kind: 'replace',
            entryId: editor.entry.id,
            text: editor.text,
            source: { kind: 'manual' }
          }
        ]
      : [{ kind: 'add', category: editor.category, text: editor.text, source: { kind: 'manual' } }]
    if (await store.patchContext(editor.baseVersion, patch)) {
      const context = store.getState().context
      if (context.kind === 'ready') {
        setSavedVersion(context.value.version)
      }
      setEditor(null)
    }
  }
  return (
    <section className="space-y-4" aria-label={translate('projectAssistant.context', 'Context')}>
      <p className="text-sm text-muted-foreground">
        {translate(
          'projectAssistant.contextExplanation',
          'Saved workspace context is used in new conversations. Suggestions stay separate until you accept them.'
        )}
      </p>
      <AssistantMemoryStatus store={store} state={state} />
      {savedVersion !== null && (
        <p role="status" className="text-sm">
          {translate('projectAssistant.contextSaved', 'Context saved as version {{version}}.', {
            version: savedVersion
          })}
        </p>
      )}
      <AssistantResource
        resource={state.context}
        retry={() => {
          void store.loadContext()
        }}
      >
        {(context) => (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-auto text-xs text-muted-foreground">
                {translate('projectAssistant.contextVersion', 'Context version {{version}}', {
                  version: context.version
                })}
              </p>
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  void store.loadContext()
                }}
              >
                {translate('projectAssistant.reload', 'Reload')}
              </Button>
              <Button
                size="sm"
                disabled={readOnly || busy}
                onClick={() => {
                  setSavedVersion(null)
                  setEditor({
                    baseVersion: context.version,
                    text: '',
                    category: 'background',
                    entry: null
                  })
                }}
              >
                {translate('projectAssistant.addContext', 'Add context')}
              </Button>
            </div>
            <ContextEntries
              context={context}
              store={store}
              edit={
                readOnly
                  ? undefined
                  : (entry) => {
                      setSavedVersion(null)
                      setEditor({
                        baseVersion: context.version,
                        text: entry.text,
                        category: entry.category,
                        entry
                      })
                    }
              }
              remove={
                readOnly
                  ? undefined
                  : (entry) => {
                      void store.patchContext(context.version, [
                        { kind: 'remove', entryId: entry.id, source: { kind: 'manual' } }
                      ])
                    }
              }
              busy={busy}
            />
            {context.version > 0 && (
              <div className="space-y-3 border-t border-border pt-4">
                <div className="flex flex-wrap items-end gap-2">
                  <div className="space-y-2">
                    <Label htmlFor={`${id}-version`}>
                      {translate('projectAssistant.historyVersion', 'Historical version')}
                    </Label>
                    <Input
                      id={`${id}-version`}
                      type="number"
                      min={0}
                      max={context.version}
                      step={1}
                      value={historyVersion}
                      onChange={(event) => setHistoryVersion(event.target.value)}
                    />
                  </div>
                  <Button
                    variant="outline"
                    disabled={
                      !/^\d+$/.test(historyVersion) || Number(historyVersion) > context.version
                    }
                    onClick={() => {
                      void store.loadContextVersion(Number(historyVersion))
                    }}
                  >
                    {translate('projectAssistant.viewVersion', 'View version')}
                  </Button>
                </div>
                <AssistantResource resource={state.contextHistory}>
                  {(history) => (
                    <>
                      <ContextEntries context={history} store={store} busy={busy} />
                      <Button
                        variant="outline"
                        disabled={readOnly || busy || history.version === context.version}
                        onClick={() => {
                          void store.restoreContext(context.version, history.version)
                        }}
                      >
                        {translate(
                          'projectAssistant.restoreContext',
                          'Restore version {{version}} as a new version',
                          { version: history.version }
                        )}
                      </Button>
                    </>
                  )}
                </AssistantResource>
              </div>
            )}
          </>
        )}
      </AssistantResource>
      {editor && (
        <form
          className="space-y-3 border-t border-border pt-4"
          onSubmit={(event) => {
            event.preventDefault()
            void save()
          }}
        >
          <p className="text-xs text-muted-foreground">
            {translate(
              'projectAssistant.editingVersion',
              'Editing from context version {{version}}. Reloading will keep this draft.',
              { version: editor.baseVersion }
            )}
          </p>
          {!editor.entry && (
            <div className="space-y-2">
              <Label htmlFor={`${id}-category`}>
                {translate('projectAssistant.category', 'Category')}
              </Label>
              <Select
                disabled={busy}
                value={editor.category}
                onValueChange={(value) => {
                  const category = categories.find((item) => item === value)
                  if (category) {
                    setEditor({ ...editor, category })
                  }
                }}
              >
                <SelectTrigger id={`${id}-category`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {categories.map((category) => (
                    <SelectItem key={category} value={category}>
                      {contextCategory(category)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-2">
            <Label htmlFor={`${id}-text`}>
              {translate('projectAssistant.contextText', 'Context text')}
            </Label>
            <Textarea
              id={`${id}-text`}
              rows={5}
              maxLength={48000}
              required
              disabled={busy}
              value={editor.text}
              onChange={(event) => setEditor({ ...editor, text: event.target.value })}
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy || readOnly || !editor.text.trim()}>
              {translate('projectAssistant.saveContext', 'Save context')}
            </Button>
            <Button type="button" variant="ghost" onClick={() => setEditor(null)}>
              {translate('projectAssistant.cancel', 'Cancel')}
            </Button>
            {state.context.kind === 'ready' &&
              state.context.value.version !== editor.baseVersion && (
                <Button
                  type="button"
                  variant="outline"
                  disabled={busy}
                  onClick={() => {
                    const current = store.getState().context
                    if (current.kind === 'ready') {
                      setEditor({ ...editor, baseVersion: current.value.version })
                    }
                  }}
                >
                  {translate(
                    'projectAssistant.useLatestVersion',
                    'I reviewed the latest version; use it as the base'
                  )}
                </Button>
              )}
          </div>
        </form>
      )}
    </section>
  )
}
function ContextEntries({
  context,
  store,
  edit,
  remove,
  busy
}: {
  context: ContextVersion
  store: ProjectAssistantStore
  edit?: (entry: ContextEntry) => void
  remove?: (entry: ContextEntry) => void
  busy: boolean
}) {
  if (context.entries.length === 0) {
    return (
      <AssistantEmpty>
        {translate('projectAssistant.noContext', 'No saved context in this version.')}
      </AssistantEmpty>
    )
  }
  return (
    <ul className="divide-y divide-border">
      {context.entries.map((entry) => (
        <li key={entry.id} className="space-y-2 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="mr-auto text-xs font-medium">{contextCategory(entry.category)}</span>
            <AssistantSourceButton source={entry.source} store={store} />
            {edit && (
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => edit(entry)}>
                {translate('projectAssistant.edit', 'Edit')}
              </Button>
            )}
            {remove && (
              <Button variant="destructive" size="sm" disabled={busy} onClick={() => remove(entry)}>
                {translate('projectAssistant.delete', 'Delete')}
              </Button>
            )}
          </div>
          <p className="whitespace-pre-wrap text-sm">{entry.text}</p>
        </li>
      ))}
    </ul>
  )
}
