import type { ResponsePart } from '@orca-cloud/project-assistant-contract'
import {
  Brain,
  Check,
  ChevronRight,
  CircleAlert,
  Loader2,
  Package,
  Users,
  Wrench
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate } from '@/i18n/use-translate'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import { AssistantMarkdown } from './AssistantMarkdown'
import { AssistantQuestionHistory } from './AssistantQuestionHistory'
import { LocalDispatchCard } from './LocalDispatchCard'

type ToolPart = Extract<ResponsePart, { kind: 'tool' }>

function groupCompletedTools(parts: ResponsePart[]) {
  const rows: (ResponsePart | ToolPart[])[] = []
  for (const part of parts) {
    if (
      part.kind === 'tool' &&
      part.state === 'completed' &&
      !part.question &&
      !part.localDispatch &&
      !part.repositorySuggestions?.length
    ) {
      const previous = rows.at(-1)
      if (Array.isArray(previous)) {
        previous.push(part)
      } else {
        rows.push([part])
      }
    } else {
      rows.push(part)
    }
  }
  return rows
}

function ToolStatus({ part, growing }: { part: ToolPart; growing?: boolean }) {
  const t = useTranslate()
  const Icon = part.category === 'skill' ? Package : part.category === 'subagent' ? Users : Wrench
  const StatusIcon =
    part.state === 'running' && growing
      ? Loader2
      : part.state === 'completed'
        ? Check
        : part.state === 'failed'
          ? CircleAlert
          : null
  const label =
    part.category === 'skill'
      ? t('projectAssistant.responseSkill', 'Skill')
      : part.category === 'subagent'
        ? t('projectAssistant.responseSubagent', 'Subagent call')
        : t('projectAssistant.responseTool', 'Tool')
  const status =
    part.state === 'completed'
      ? t('projectAssistant.responseCompleted', 'Completed')
      : part.state === 'failed'
        ? t('projectAssistant.responseFailed', 'Failed')
        : growing
          ? t('projectAssistant.responseRunning', 'Running')
          : t('projectAssistant.responseUnfinished', 'Unfinished')
  return (
    <div className="flex items-center gap-2 py-1 text-sm">
      <Icon className="size-4 shrink-0" />
      <span className="min-w-0 break-words">
        {label}: {part.name}
      </span>
      {StatusIcon && <StatusIcon className="size-3.5 shrink-0" />}
      <span className="shrink-0 text-xs text-muted-foreground">{status}</span>
    </div>
  )
}

export function AssistantResponse({
  text,
  parts,
  growing = false,
  store,
  state,
  readOnly = false
}: {
  text: string
  parts?: ResponsePart[]
  growing?: boolean
  store?: ProjectAssistantStore
  state?: AssistantState
  readOnly?: boolean
}) {
  const t = useTranslate()
  if (!parts?.length) {
    return <AssistantMarkdown text={text} growing={growing} />
  }
  return (
    <div className="space-y-3">
      {groupCompletedTools(parts).map((part) => {
        if (Array.isArray(part)) {
          const first = part[0]
          if (part.length === 1) {
            return <ToolStatus key={`tool-${first.id}`} part={first} />
          }
          return (
            <Collapsible key={`tools-${first.id}`}>
              <CollapsibleTrigger asChild>
                <Button type="button" variant="ghost-muted" size="sm" className="group max-w-full">
                  <ChevronRight className="transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
                  <span className="truncate">
                    {t('projectAssistant.completedToolCalls', 'Completed tool calls ({{total}})', {
                      total: part.length
                    })}
                  </span>
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent animation="height">
                <div className="max-h-80 overflow-y-auto border-l border-border pl-4 scrollbar-sleek">
                  {part.map((item) => (
                    <ToolStatus key={item.id} part={item} />
                  ))}
                </div>
              </CollapsibleContent>
            </Collapsible>
          )
        }
        if (part.kind === 'text') {
          return <AssistantMarkdown key={`text-${part.id}`} text={part.text} growing={growing} />
        }
        if (part.kind === 'reasoning') {
          return (
            <Collapsible key={`reasoning-${part.id}`}>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="group">
                  <Brain />
                  {t('projectAssistant.responseThinking', 'Thinking')}
                  <ChevronRight className="transition-transform group-data-[state=open]:rotate-90 motion-reduce:transition-none" />
                </Button>
              </CollapsibleTrigger>
              <CollapsibleContent animation="height">
                <div className="max-h-80 overflow-y-auto border-l border-border pl-4 scrollbar-sleek">
                  <AssistantMarkdown text={part.text} growing={growing} />
                </div>
              </CollapsibleContent>
            </Collapsible>
          )
        }
        if (part.question) {
          return <AssistantQuestionHistory key={`question-${part.id}`} part={part} />
        }
        if (part.name === 'suggest_workspace_repositories' && part.repositorySuggestions?.length) {
          return null
        }
        if (part.localDispatch && store && state) {
          const found =
            state.localDispatches.kind === 'ready'
              ? state.localDispatches.value.items.find(
                  (item) => item.id === part.localDispatch?.dispatchId
                )
              : undefined
          if (found) {
            return (
              <LocalDispatchCard
                key={`local-dispatch-${found.id}`}
                dispatch={found}
                store={store}
                state={state}
                readOnly={readOnly}
              />
            )
          }
        }
        return <ToolStatus key={`tool-${part.id}`} part={part} growing={growing} />
      })}
    </div>
  )
}
