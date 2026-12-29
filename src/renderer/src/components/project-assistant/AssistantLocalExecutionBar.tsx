import { ChevronDown, Laptop } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { executionAgentNames } from './PlanDispatchDialog'
import { useTranslate } from '@/i18n/use-translate'
import { selectEligibleV2Host } from '@/store/project-assistant/assistant-local-dispatches'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

export function AssistantLocalExecutionBar({
  store,
  state,
  busy
}: {
  store: ProjectAssistantStore
  state: AssistantState
  busy: boolean
}) {
  const t = useTranslate()
  const v2HostSelection = selectEligibleV2Host(state)
  const v2ReadyCount = v2HostSelection.selectedHost?.capabilities?.readyRepositoryIds?.length ?? 0

  return (
    <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 px-1 text-xs break-words text-muted-foreground">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost-muted" size="xs" disabled={busy}>
            <Laptop className="size-3.5 shrink-0" />
            <span>
              {!state.localExecution.enabled
                ? t('projectAssistant.localExecOff', 'Local execution: Off')
                : state.localExecution.mode === 'inspect-only'
                  ? t('projectAssistant.localExecInspectOnly', 'Local: Inspect only')
                  : t('projectAssistant.localExecProposeModify', 'Local: Propose changes')}
            </span>
            <ChevronDown className="size-3 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="top">
          <DropdownMenuItem onSelect={() => store.setLocalExecution({ enabled: false })}>
            {t('projectAssistant.localExecOptionOff', 'Off (cloud chat only)')}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => store.setLocalExecution({ enabled: true, mode: 'inspect-only' })}
          >
            {t(
              'projectAssistant.localExecOptionInspect',
              'Inspect only (read-only detached worktree)'
            )}
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => store.setLocalExecution({ enabled: true, mode: 'propose-modify' })}
          >
            {t(
              'projectAssistant.localExecOptionModify',
              'Propose changes (isolated worktree with approval)'
            )}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {state.localExecution.enabled && (
        <>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="ghost" size="xs" disabled={busy}>
                <span>
                  {t('projectAssistant.localExecAgentLabel', 'Agent: {{agent}}', {
                    agent:
                      state.localExecution.preferredAgent === 'auto'
                        ? t('projectAssistant.localExecAgentAuto', 'Auto')
                        : executionAgentNames[state.localExecution.preferredAgent]
                  })}
                </span>
                <ChevronDown className="size-3 shrink-0" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top">
              {(state.localExecution.mode === 'inspect-only'
                ? (['auto', 'codex', 'claude'] as const)
                : (['auto', 'codex', 'claude', 'kimi', 'pi'] as const)
              ).map((agent) => (
                <DropdownMenuItem
                  key={agent}
                  onSelect={() => store.setLocalExecution({ preferredAgent: agent })}
                >
                  {agent === 'auto'
                    ? t('projectAssistant.localExecAgentAuto', 'Auto')
                    : executionAgentNames[agent]}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {v2HostSelection.legacyCliOnly ? (
            <span>
              {t(
                'projectAssistant.localExecLegacyCliGate',
                'Legacy CLI worker does not support Phase 3a dispatches — open Orca Desktop or run in cloud mode.'
              )}
            </span>
          ) : !v2HostSelection.selectedHost ? (
            <span>
              {t(
                'projectAssistant.localExecNoHostFallback',
                'No active local host — turns will run in cloud-only mode.'
              )}
            </span>
          ) : v2ReadyCount === 0 ? (
            <span>
              {t(
                'projectAssistant.localExecConfirmRepoHint',
                'Confirm a local repository in Repositories to enable local runs.'
              )}
            </span>
          ) : (
            <span>
              {t('projectAssistant.localExecHostReady', '{{host}} ({{count}} ready)', {
                host: v2HostSelection.selectedHost.label,
                count: v2ReadyCount
              })}
            </span>
          )}
        </>
      )}
    </div>
  )
}
