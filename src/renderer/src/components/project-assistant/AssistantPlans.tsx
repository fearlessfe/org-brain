import { useId, useState } from 'react'
import type { PlanVersion, TurnMode } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { Badge } from '@/components/ui/badge'
import { translate } from '@/i18n/i18n'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantEmpty, AssistantResource } from './AssistantFeedback'
import { AssistantPlanWork } from './AssistantPlanWork'
import { AssistantMarkdown } from './AssistantMarkdown'

export function AssistantPlans({
  store,
  state,
  readOnly,
  compose,
  active = true
}: {
  store: ProjectAssistantStore
  state: AssistantState
  readOnly: boolean
  active?: boolean
  compose: (mode: TurnMode) => void
}) {
  const [adopting, setAdopting] = useState(false)
  const busy = state.pending !== null
  const selectedVersion = state.planVersion.kind === 'ready' ? state.planVersion.value : null
  const currentPlan =
    state.plans.kind === 'ready'
      ? state.plans.value.items.find((plan) => plan.id === selectedVersion?.planId)
      : null
  const newerVersion =
    currentPlan && selectedVersion && currentPlan.currentVersion > selectedVersion.version
      ? currentPlan.currentVersion
      : null
  const contextVersion = state.context.kind === 'ready' ? state.context.value.version : null
  return (
    <section className="space-y-4" aria-label={translate('projectAssistant.plans', 'Plans')}>
      <div className="flex flex-wrap items-center gap-2">
        <p className="mr-auto text-sm text-muted-foreground">
          {translate(
            'projectAssistant.plansExplanation',
            'Plans keep every completed version. Suggestions are not workspace facts until you accept them.'
          )}
        </p>
        <Button
          size="sm"
          disabled={readOnly || busy}
          onClick={() => compose({ kind: 'new-plan', title: '' })}
        >
          {translate('projectAssistant.newPlan', 'New plan')}
        </Button>
      </div>
      <AssistantResource
        resource={state.plans}
        retry={() => {
          void store.loadPlans()
        }}
      >
        {(page) => (
          <>
            {page.items.length === 0 && (
              <AssistantEmpty>
                {translate(
                  'projectAssistant.noPlans',
                  'No plans yet. Generate one from a conversation.'
                )}
              </AssistantEmpty>
            )}
            <ul className="space-y-2">
              {page.items.map((plan) => (
                <li key={plan.id} className="flex flex-wrap items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setAdopting(false)
                      void store.loadPlanVersions(plan.id)
                      void store.loadPlanVersion(plan.id, plan.currentVersion, true)
                    }}
                  >
                    {plan.title}
                  </Button>
                  <span className="text-xs text-muted-foreground">v{plan.currentVersion}</span>
                  {contextVersion !== null && plan.contextVersion !== contextVersion && (
                    <Badge variant="outline">
                      {translate('projectAssistant.outdated', 'Context changed')}
                    </Badge>
                  )}
                </li>
              ))}
            </ul>
            {page.nextCursor && (
              <Button
                variant="ghost"
                onClick={() => {
                  void store.loadPlans(true)
                }}
              >
                {translate('projectAssistant.loadMore', 'Load more')}
              </Button>
            )}
          </>
        )}
      </AssistantResource>
      <AssistantResource resource={state.planVersions}>
        {(page) => (
          <div className="flex flex-wrap gap-2">
            {page.items.map((version) => (
              <Button
                key={version.version}
                variant={
                  state.planVersion.kind === 'ready' &&
                  state.planVersion.value.version === version.version
                    ? 'secondary'
                    : 'ghost'
                }
                size="sm"
                onClick={() => {
                  setAdopting(false)
                  void store.loadPlanVersion(version.planId, version.version)
                }}
              >
                v{version.version}
              </Button>
            ))}
            {page.nextCursor && page.items[0] && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  const first = page.items[0]
                  if (first) {
                    void store.loadPlanVersions(first.planId, true)
                  }
                }}
              >
                {translate('projectAssistant.moreVersions', 'More versions')}
              </Button>
            )}
          </div>
        )}
      </AssistantResource>
      <AssistantResource resource={state.planVersion}>
        {(version) => (
          <article className="space-y-4 border-t border-border pt-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="mr-auto text-xs text-muted-foreground">
                {translate(
                  'projectAssistant.planVersionContext',
                  'Plan v{{version}} · context v{{context}}',
                  { version: version.version, context: version.contextVersion }
                )}
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={readOnly || busy || newerVersion !== null}
                onClick={() =>
                  compose({
                    kind: 'revise-plan',
                    planId: version.planId,
                    expectedPlanVersion: version.version
                  })
                }
              >
                {translate('projectAssistant.revisePlan', 'Revise this version')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={readOnly || busy || contextVersion === null}
                onClick={() => setAdopting(!adopting)}
              >
                {translate('projectAssistant.adoptSuggestion', 'Save a suggestion as context')}
              </Button>
            </div>
            {newerVersion !== null && (
              <div className="space-y-2">
                <p role="status" className="text-sm text-muted-foreground">
                  {translate(
                    'projectAssistant.historicalPlan',
                    'You are viewing a saved version. Open the latest version before revising this plan.'
                  )}
                </p>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void store.loadPlanVersion(version.planId, newerVersion, true)
                  }}
                >
                  {translate(
                    'projectAssistant.openLatestPlan',
                    'Open latest version (v{{version}})',
                    { version: newerVersion }
                  )}
                </Button>
              </div>
            )}
            {contextVersion !== null && contextVersion !== version.contextVersion && (
              <p role="status" className="text-sm text-muted-foreground">
                {translate(
                  'projectAssistant.planStale',
                  'Workspace context has changed since this plan was generated. Review the plan before using it.'
                )}
              </p>
            )}
            <AssistantMarkdown text={version.markdown} />
            <AssistantPlanWork
              key={`${version.planId}:${version.version}`}
              version={version}
              historical={newerVersion !== null}
              active={active}
              state={state}
              store={store}
              readOnly={readOnly}
            />
            {adopting && contextVersion !== null && (
              <AdoptPlanContext
                key={`${version.planId}:${version.version}`}
                version={version}
                baseVersion={contextVersion}
                store={store}
                busy={busy}
                done={() => setAdopting(false)}
              />
            )}
          </article>
        )}
      </AssistantResource>
    </section>
  )
}
function AdoptPlanContext({
  version,
  baseVersion,
  store,
  busy,
  done
}: {
  version: PlanVersion
  baseVersion: number
  store: ProjectAssistantStore
  busy: boolean
  done: () => void
}) {
  const id = useId()
  const [expectedVersion] = useState(baseVersion)
  const [text, setText] = useState('')
  const [section, setSection] = useState('')
  return (
    <form
      className="space-y-3 border-t border-border pt-4"
      onSubmit={async (event) => {
        event.preventDefault()
        if (
          await store.patchContext(expectedVersion, [
            {
              kind: 'add',
              category: 'decision',
              text,
              source: { kind: 'plan', planId: version.planId, version: version.version, section }
            }
          ])
        ) {
          done()
        }
      }}
    >
      <div className="space-y-2">
        <Label htmlFor={`${id}-section`}>
          {translate('projectAssistant.planSection', 'Source section')}
        </Label>
        <Input
          id={`${id}-section`}
          required
          maxLength={512}
          value={section}
          onChange={(event) => setSection(event.target.value)}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${id}-text`}>
          {translate('projectAssistant.acceptedDecision', 'Decision you are accepting')}
        </Label>
        <Textarea
          id={`${id}-text`}
          rows={4}
          required
          maxLength={48000}
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </div>
      <div className="flex gap-2">
        <Button type="submit" disabled={busy || !text.trim() || !section.trim()}>
          {translate('projectAssistant.saveContext', 'Save context')}
        </Button>
        <Button type="button" variant="ghost" onClick={done}>
          {translate('projectAssistant.cancel', 'Cancel')}
        </Button>
      </div>
    </form>
  )
}
