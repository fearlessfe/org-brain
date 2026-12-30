import type { OperationInput, PersonalWorkItem } from '@orca-cloud/project-assistant-contract'
import { ArrowRight, Clock3, TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import {
  workLabels,
  tomorrowMorning,
  customSnooze
} from '../../../../shared/project-assistant-work'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'

type Props = {
  item: PersonalWorkItem
  disabled: boolean
  onOpen: () => void
  update: (action: OperationInput<'updateMyWork'>['action']) => void
}

export function PersonalWorkRow({ item, disabled, onOpen, update }: Props) {
  const t = useTranslate()
  const [show, setShow] = useState(false)
  const [custom, setCustom] = useState('')
  const until = customSnooze(custom)
  const { title, status, details, risk } = workLabels(item, t, useIntlLocale())
  const action =
    item.kind === 'inspect-submission'
      ? t('projectAssistant.workInspect', 'Review submission')
      : item.kind === 'rework'
        ? t('projectAssistant.workRework', 'View feedback')
        : 'dispatchId' in item.target
          ? t('projectAssistant.workOpenDispatch', 'View dispatch')
          : 'turnId' in item.target
            ? t('projectAssistant.workOpenChat', 'Return to chat')
            : item.kind === 'review-plan'
              ? status
              : t('projectAssistant.workOpenPlan', 'View plan')
  function snooze(time: string) {
    setShow(false)
    update({ kind: 'snooze', until: time })
  }
  return (
    <li className="flex flex-wrap items-center gap-x-3 gap-y-2 py-4">
      <div className="min-w-0 flex-auto basis-64 space-y-1.5">
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          {item.stateRevision !== undefined && !item.seenAt && (
            <span className="size-1.5 rounded-full bg-foreground">
              <span className="sr-only">{t('projectAssistant.workUnread', 'Unread')}</span>
            </span>
          )}
          {status !== title && (
            <Badge variant={risk || item.kind === 'rework' ? 'warning' : 'secondary'}>
              {status}
            </Badge>
          )}
          <span className="wrap-anywhere">{item.project.name}</span>
        </div>
        <h3 className="text-sm font-medium wrap-anywhere">{title}</h3>
        <p className="text-xs text-muted-foreground">{details}</p>
        {risk && (
          <p className="flex items-start gap-1.5 text-xs">
            <TriangleAlert className="size-3.5 shrink-0" />
            {risk}
          </p>
        )}
      </div>
      <div className="ml-auto flex items-center gap-2">
        {item.stateRevision !== undefined &&
          !('expiresAt' in item) &&
          (item.group === 'later' ? (
            <Button
              variant="ghost"
              size="sm"
              disabled={disabled}
              onClick={() => update({ kind: 'restore' })}
            >
              {t('projectAssistant.workRestore', 'Restore')}
            </Button>
          ) : (
            <Popover open={show} onOpenChange={setShow}>
              <PopoverTrigger asChild>
                <Button size="sm" variant="ghost" disabled={disabled}>
                  <Clock3 />
                  {t('projectAssistant.workLater', 'Later')}
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end">
                <div className="flex flex-col gap-2">
                  <Button
                    variant="ghost"
                    className="justify-start"
                    size="sm"
                    disabled={disabled}
                    onClick={() => snooze(new Date(Date.now() + 3600000).toISOString())}
                  >
                    {t('projectAssistant.workHour', 'In one hour')}
                  </Button>
                  <Button
                    variant="ghost"
                    className="justify-start"
                    size="sm"
                    disabled={disabled}
                    onClick={() => snooze(tomorrowMorning())}
                  >
                    {t('projectAssistant.workMorning', 'Tomorrow at 9 AM')}
                  </Button>
                  <Input
                    type="datetime-local"
                    value={custom}
                    onChange={(event) => setCustom(event.target.value)}
                    aria-label={t('projectAssistant.workCustom', 'Custom time')}
                  />
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={disabled || !until}
                    onClick={() => until && snooze(until)}
                  >
                    {t('projectAssistant.workSnooze', 'Snooze')}
                  </Button>
                </div>
              </PopoverContent>
            </Popover>
          ))}
        <Button variant="outline" size="sm" disabled={disabled} onClick={onOpen}>
          {action}
          <span className="sr-only">{title}</span>
          <ArrowRight />
        </Button>
      </div>
    </li>
  )
}
