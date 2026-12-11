import React from 'react'
import { MessageSquareText } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  AppRailButton,
  RailItem
} from './AppRailButton'

export function ProjectAssistantRailButton({
  active,
  expanded,
  controls,
  tabStop,
  onClick
}: {
  active: boolean
  expanded: boolean | undefined
  controls: string | undefined
  tabStop: boolean
  onClick: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const label = t('projectAssistant.title', 'Jiesheng')
  return (
    <RailItem tooltip={label}>
      <AppRailButton
        itemId="projectAssistant"
        icon={
          <MessageSquareText
            size={APP_RAIL_ICON_SIZE}
            strokeWidth={APP_RAIL_ICON_STROKE_WIDTH}
            aria-hidden
          />
        }
        label={label}
        active={active}
        aria-expanded={expanded}
        aria-controls={controls}
        tabStop={tabStop}
        onClick={onClick}
      />
    </RailItem>
  )
}
