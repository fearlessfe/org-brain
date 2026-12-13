import { useRef, useState, type ClipboardEvent, type KeyboardEvent } from 'react'
import type { RoomCliIntent } from '@orca-cloud/project-assistant-contract'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import {
  applyAgentMention,
  findAgentMention,
  matchingRoomCliAgents,
  type AgentMention
} from './assistant-agent-mention'

type RoomCliAgent = RoomCliIntent['stages'][number]['agent']
// Keys the agent list answers itself; any other key may move the caret or change the `@query`.
const LIST_KEYS = ['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape']

/** The composer's message field. Typing `@` lists the local agents the host can run, and
 *  picking one writes an `@agent` directive. The list is positioned by the composer box. */
export function AssistantComposerTextarea({
  id,
  value,
  onChange,
  disabled,
  required,
  placeholder,
  onPaste,
  onEnter,
  mentionEnabled,
  agents,
  hostLabel
}: {
  id: string
  value: string
  onChange: (value: string) => void
  disabled: boolean
  required: boolean
  placeholder: string
  onPaste: (event: ClipboardEvent<HTMLTextAreaElement>) => void
  onEnter: () => void
  mentionEnabled: boolean
  agents: readonly RoomCliAgent[]
  hostLabel: string | null
}) {
  const t = useTranslate()
  const listId = `${id}-agents`
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [mention, setMention] = useState<AgentMention | null>(null)
  const [activeIndex, setActiveIndex] = useState(0)
  const matches = mention ? matchingRoomCliAgents(agents, mention.query) : []
  // With nothing to call the list still opens, to say why.
  const open = mentionEnabled && mention !== null && (matches.length > 0 || agents.length === 0)

  const syncMention = (textarea: HTMLTextAreaElement) => {
    setMention(mentionEnabled ? findAgentMention(textarea.value, textarea.selectionStart) : null)
    setActiveIndex(0)
  }
  const choose = (agent: RoomCliAgent) => {
    if (!mention) {
      return
    }
    const next = applyAgentMention(value, mention, agent)
    onChange(next.value)
    setMention(null)
    requestAnimationFrame(() => {
      textareaRef.current?.focus()
      textareaRef.current?.setSelectionRange(next.caret, next.caret)
    })
  }
  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) {
      return
    }
    const step = event.key === 'ArrowDown' ? 1 : matches.length - 1
    if (open && matches.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault()
      setActiveIndex((current) => (current + step) % matches.length)
    } else if (open && matches.length > 0 && (event.key === 'Enter' || event.key === 'Tab')) {
      event.preventDefault()
      choose(matches[activeIndex] ?? matches[0])
    } else if (open && event.key === 'Escape') {
      event.preventDefault()
      setMention(null)
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      onEnter()
    }
  }

  return (
    <>
      {open && (
        <div
          id={listId}
          role="listbox"
          aria-label={t('projectAssistant.agentMentionHeadingNoHost', 'Local agents')}
          className="absolute inset-x-0 bottom-[calc(100%+6px)] z-50 overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-floating"
        >
          <div className="px-2 pt-1 pb-0.5 text-2xs text-muted-foreground">
            {hostLabel
              ? t('projectAssistant.agentMentionHeading', 'Local agents on {{host}}', {
                  host: hostLabel
                })
              : t('projectAssistant.agentMentionHeadingNoHost', 'Local agents')}
          </div>
          {matches.length === 0 ? (
            <div className="px-2 py-1.5 text-xs text-muted-foreground">
              {t(
                'projectAssistant.agentMentionNone',
                'No local agent is available. Open Orca Desktop with a repository of this project ready.'
              )}
            </div>
          ) : (
            matches.map((agent, index) => (
              <button
                key={agent}
                id={`${listId}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                data-selected={index === activeIndex || undefined}
                type="button"
                // Why `jump-palette-item`: selection chrome lives in main.css — flat accent is invisible on light popovers.
                className="jump-palette-item flex w-full cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs outline-none"
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setActiveIndex(index)}
                onClick={() => choose(agent)}
              >
                <span className="font-medium">@{agent}</span>
              </button>
            ))
          )}
        </div>
      )}
      <Textarea
        ref={textareaRef}
        variant="composer"
        id={id}
        role="combobox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open && matches.length > 0 ? `${listId}-${activeIndex}` : undefined}
        rows={1}
        placeholder={placeholder}
        required={required}
        maxLength={48000}
        value={value}
        onChange={(event) => {
          onChange(event.target.value)
          syncMention(event.currentTarget)
        }}
        onClick={(event) => syncMention(event.currentTarget)}
        onKeyUp={(event) => {
          if (!LIST_KEYS.includes(event.key)) {
            syncMention(event.currentTarget)
          }
        }}
        onBlur={() => setMention(null)}
        disabled={disabled}
        onPaste={onPaste}
        onKeyDown={handleKeyDown}
      />
    </>
  )
}
