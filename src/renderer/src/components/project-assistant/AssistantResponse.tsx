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
import { translate } from '@/i18n/i18n'
import { AssistantMarkdown } from './AssistantMarkdown'
import { AssistantQuestionHistory } from './AssistantQuestionHistory'

export function AssistantResponse({
  text,
  parts,
  growing = false
}: {
  text: string
  parts?: ResponsePart[]
  growing?: boolean
}) {
  if (!parts?.length) {
    return <AssistantMarkdown text={text} growing={growing} />
  }
  return (
    <div className="space-y-3">
      {parts.map((part) => {
        if (part.kind === 'text') {
          return <AssistantMarkdown key={`text-${part.id}`} text={part.text} growing={growing} />
        }
        if (part.kind === 'reasoning') {
          return (
            <Collapsible key={`reasoning-${part.id}`}>
              <CollapsibleTrigger asChild>
                <Button variant="ghost" size="sm" className="group">
                  <Brain />
                  {translate('projectAssistant.responseThinking', 'Thinking')}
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
        const Icon =
          part.category === 'skill' ? Package : part.category === 'subagent' ? Users : Wrench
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
            ? translate('projectAssistant.responseSkill', 'Skill')
            : part.category === 'subagent'
              ? translate('projectAssistant.responseSubagent', 'Subagent call')
              : translate('projectAssistant.responseTool', 'Tool')
        const status =
          part.state === 'completed'
            ? translate('projectAssistant.responseCompleted', 'Completed')
            : part.state === 'failed'
              ? translate('projectAssistant.responseFailed', 'Failed')
              : growing
                ? translate('projectAssistant.responseRunning', 'Running')
                : translate('projectAssistant.responseUnfinished', 'Unfinished')
        return (
          <div key={`tool-${part.id}`} className="flex items-center gap-2 py-1 text-sm">
            <Icon className="size-4 shrink-0" />
            <span className="min-w-0 break-words">
              {label}: {part.name}
            </span>
            {StatusIcon && <StatusIcon className="size-3.5 shrink-0" />}
            <span className="shrink-0 text-xs text-muted-foreground">{status}</span>
          </div>
        )
      })}
    </div>
  )
}
