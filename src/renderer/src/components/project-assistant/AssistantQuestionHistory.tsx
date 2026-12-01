import type { ResponsePart } from '@orca-cloud/project-assistant-contract'
import { useTranslate } from '@/i18n/use-translate'

export function AssistantQuestionHistory({
  part
}: {
  part: Extract<ResponsePart, { kind: 'tool' }>
}) {
  const t = useTranslate()
  const result = part.answer
  return (
    <div className="space-y-3 border-l border-border pl-4 text-sm">
      {part.question?.questions.map((question) => {
        const answer =
          result?.status === 'answered'
            ? result.answers.find((answer) => answer.questionId === question.id)
            : undefined
        return (
          <div key={question.id} className="space-y-1">
            <p className="font-medium">{question.prompt}</p>
            {answer && (
              <p className="whitespace-pre-wrap">
                {[...answer.selectedOptions, answer.text].filter(Boolean).join('\n')}
              </p>
            )}
          </div>
        )
      })}
      {result && result.status !== 'answered' && (
        <p className="text-xs text-muted-foreground">
          {t('projectAssistant.questionNoAnswer', 'No confirmed answer is available.')}
        </p>
      )}
    </div>
  )
}
