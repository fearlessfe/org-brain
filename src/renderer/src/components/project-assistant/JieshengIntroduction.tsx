import { AssistantEmpty } from './AssistantFeedback'
import { useTranslate } from '@/i18n/use-translate'

export function JieshengIntroduction() {
  const t = useTranslate()
  return (
    <div className="space-y-1">
      <p className="text-sm text-foreground">
        {t('projectAssistant.brandSlogan', 'Agents remember the story behind your team’s work.')}
      </p>
      <p className="text-xs text-muted-foreground">
        {t(
          'projectAssistant.nameOrigin',
          'Jiesheng means “knotting cords.” The name comes from the Book of Changes (Xici II): “上古结绳而治，后世圣人易之以书契”.'
        )}
      </p>
    </div>
  )
}

export function JieshengWelcome() {
  const t = useTranslate()
  return (
    <div className="mx-auto w-full max-w-md p-4">
      <h2 className="mb-2 text-lg font-semibold">{t('projectAssistant.title', 'Jiesheng')}</h2>
      <JieshengIntroduction />
      <AssistantEmpty>
        {t('projectAssistant.chooseWorkspace', 'Choose a workspace or create one to get started.')}
      </AssistantEmpty>
    </div>
  )
}
