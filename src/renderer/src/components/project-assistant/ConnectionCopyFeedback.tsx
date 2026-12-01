// @protected-copy scope=file
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import type { ConnectionCopyResult } from '@/store/project-assistant/connection-clipboard'

export function ConnectionCopyFeedback({
  result,
  message,
  dismiss
}: {
  result: ConnectionCopyResult
  message: string
  dismiss: () => void
}) {
  const t = useTranslate()
  if (result.kind === 'copied') {
    return <p role="status">{message}</p>
  }
  return (
    <div className="space-y-2">
      <label className="block space-y-1">
        <span role="status">
          {t(
            'projectAssistant.manualConnectionCopy',
            'Clipboard unavailable. Copy these connection details manually.'
          )}
        </span>
        <Textarea readOnly value={result.payload} onFocus={(e) => e.currentTarget.select()} />
      </label>
      <Button type="button" size="sm" variant="ghost" onClick={dismiss}>
        {t('projectAssistant.hideConnection', 'Hide connection details')}
      </Button>
    </div>
  )
}
