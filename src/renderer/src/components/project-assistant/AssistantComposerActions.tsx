import { ImagePlus, Plus } from 'lucide-react'
import type { Dispatch, SetStateAction } from 'react'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem
} from '@/components/ui/dropdown-menu'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  startsWithRoomCliDirective,
  type RoomCliAgent
} from '../../../../shared/project-assistant-agent-mention'

export function AssistantComposerActions({
  disabled,
  attachDisabled,
  sendBusy,
  attach,
  plan,
  agents,
  setText
}: {
  disabled: boolean
  attachDisabled: boolean
  sendBusy: boolean
  attach: () => void
  plan: () => void
  agents: RoomCliAgent[]
  setText: Dispatch<SetStateAction<string>>
}) {
  const t = useTranslate()
  return (
    <>
      <DropdownMenu>
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-round"
                aria-label={t('projectAssistant.messageActions', 'Message actions')}
                disabled={disabled}
              >
                <Plus />
              </Button>
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={4}>
            {t('projectAssistant.messageActions', 'Message actions')}
          </TooltipContent>
        </Tooltip>
        <DropdownMenuContent align="start" side="top">
          <DropdownMenuItem disabled={attachDisabled} onSelect={attach}>
            {t('projectAssistant.attachImage', 'Attach image')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={plan}>
            {t('projectAssistant.generatePlan', 'Generate a plan')}
          </DropdownMenuItem>
          {agents.map((agent) => (
            <DropdownMenuItem
              key={agent}
              onSelect={() =>
                setText((current) =>
                  startsWithRoomCliDirective(current.trimStart())
                    ? `${current}\n@${agent} `
                    : `@${agent} ${current}`
                )
              }
            >
              @{agent}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon-round"
            aria-label={t('projectAssistant.attachImage', 'Attach image')}
            disabled={sendBusy || attachDisabled}
            onClick={attach}
          >
            <ImagePlus />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {t('projectAssistant.attachImage', 'Attach image')}
        </TooltipContent>
      </Tooltip>
    </>
  )
}
