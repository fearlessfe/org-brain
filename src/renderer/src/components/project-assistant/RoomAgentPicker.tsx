import { Fragment, useEffect, useRef, useState } from 'react'
import { Bot, Check, ChevronDown, Cloud, Laptop } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { selectEligibleV2Host } from '@/store/project-assistant/assistant-local-dispatches'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import {
  callableRoomCliAgents,
  type RoomCliAgent
} from '../../../../shared/project-assistant-agent-mention'
import { executionAgentNames } from './PlanDispatchDialog'

import type { RoomAgentChoice } from '@/store/project-assistant/assistant-room-drafts'

export function roomHostLabel(
  host: { id: string; label: string },
  hosts: { id: string; label: string }[]
) {
  return hosts.some((item) => item.id !== host.id && item.label === host.label)
    ? [host.label, host.id.slice(-6)].join(' · ')
    : host.label
}

export function roomAgentName(agent: RoomCliAgent) {
  return agent === 'agy' ? agent : executionAgentNames[agent]
}

export function RoomAgentPicker({
  state,
  value,
  disabled,
  onChange,
  refresh,
  finding,
  inputId
}: {
  state: AssistantState
  value: RoomAgentChoice | null
  disabled: boolean
  onChange: (choice: RoomAgentChoice | null) => void
  refresh: () => void | (() => void)
  finding: boolean
  inputId: string
}) {
  const t = useTranslate()
  const [open, setOpen] = useState(false)
  const selected = useRef(false)
  const { v2Hosts } = selectEligibleV2Host(state)
  const groups = v2Hosts
    .map((host) => ({
      host,
      agents: callableRoomCliAgents(host)
    }))
    .filter(({ agents }) => agents.length)
  const cloud = t('projectAssistant.workspaceAgent', 'Cloud agent')
  useEffect(() => {
    if (open) {
      return refresh()
    }
  }, [open, refresh])

  function choose(choice: RoomAgentChoice | null) {
    selected.current = true
    onChange(choice)
  }

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="secondary"
          size="xs"
          disabled={disabled}
          data-room-agent-picker=""
        >
          {value ? <Bot className="size-3.5" /> : <Cloud className="size-3.5" />}
          {value ? roomAgentName(value.agent) : cloud}
          <ChevronDown className="size-3" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        surface="security"
        align="start"
        side="top"
        className="w-72 max-w-[calc(100vw-2rem)]"
        onCloseAutoFocus={(event) => {
          if (selected.current) {
            selected.current = false
            event.preventDefault()
            document.getElementById(inputId)?.focus()
          }
        }}
      >
        <DropdownMenuItem onSelect={() => choose(null)}>
          <Cloud />
          {cloud}
          {!value && <Check className="ml-auto" />}
        </DropdownMenuItem>
        {groups.map(({ host, agents }) => (
          <Fragment key={host.id}>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex items-center">
              <Laptop className="mr-2 size-3.5 shrink-0" />
              <span className="break-words whitespace-normal">
                {t('projectAssistant.runAgentOnHost', 'Run on {{host}}', {
                  host: roomHostLabel(host, v2Hosts)
                })}
              </span>
            </DropdownMenuLabel>
            {agents.map((agent) => (
              <DropdownMenuItem
                key={agent}
                aria-label={[roomAgentName(agent), roomHostLabel(host, v2Hosts)].join(' · ')}
                onSelect={() => choose({ hostId: host.id, agent })}
              >
                <Bot />
                {roomAgentName(agent)}
                {value && value.hostId === host.id && value.agent === agent && (
                  <Check className="ml-auto" />
                )}
              </DropdownMenuItem>
            ))}
          </Fragment>
        ))}
        {!groups.length && (
          <>
            <DropdownMenuSeparator />
            <p role="status" className="px-2 py-1.5 text-xs text-muted-foreground">
              {finding
                ? t('projectAssistant.loading', 'Loading…')
                : t(
                    'projectAssistant.agentMentionNone',
                    'No local agent is available. Open Orca Desktop and enable an agent.'
                  )}
            </p>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
