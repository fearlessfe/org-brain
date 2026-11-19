import { useRef, useState } from 'react'
import type { AskUserAnswer, QuestionRequest } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

export function AssistantQuestion({
  request,
  availability,
  actions,
  onClose
}: {
  request: QuestionRequest
  availability: 'ready' | 'ended' | 'unavailable'
  actions: ProjectAssistantStore['userRequests']
  onClose: () => void
}) {
  const [answers, setAnswers] = useState<AskUserAnswer[]>(() =>
    request.questions.map((question) => ({
      questionId: question.id,
      selectedOptions: [],
      text: ''
    }))
  )
  const [pending, setPending] = useState(false)
  const working = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [ended, setEnded] = useState(false)
  const disabled = pending || availability === 'ended' || ended
  const cannotSubmit = disabled || availability !== 'ready'
  const complete = answers.every((answer) => answer.text.trim() || answer.selectedOptions.length)
  function update(
    questionId: string,
    patch: Partial<Pick<AskUserAnswer, 'selectedOptions' | 'text'>>
  ) {
    setAnswers((current) =>
      current.map((answer) => (answer.questionId === questionId ? { ...answer, ...patch } : answer))
    )
  }
  async function send(cancel = false) {
    if (cannotSubmit || working.current || (!cancel && !complete)) {
      return
    }
    working.current = true
    setPending(true)
    setError(null)
    try {
      const result = await actions.answer(
        request,
        cancel ? { kind: 'cancel' } : { kind: 'answer', answers }
      )
      if (result.kind === 'ok') {
        if (result.value.status === 'answered' || result.value.status === 'cancelled') {
          onClose()
        } else {
          setEnded(true)
        }
      } else if (
        result.error.code === 'cancelled' ||
        result.error.code === 'attempt-conflict' ||
        result.error.code === 'not-found'
      ) {
        setEnded(true)
      } else {
        setError(
          translate(
            'projectAssistant.questionSubmitFailed',
            'Your answer could not be confirmed. Try again.'
          )
        )
      }
    } finally {
      working.current = false
      setPending(false)
    }
  }
  return (
    <section
      className="mx-auto w-full max-w-4xl shrink-0 px-2 pb-4 sm:px-6"
      aria-label={translate('projectAssistant.agentQuestion', 'Agent question')}
    >
      <form
        className="max-h-80 space-y-4 overflow-y-auto rounded-xl border border-border bg-card p-4 text-card-foreground scrollbar-sleek"
        onSubmit={(event) => {
          event.preventDefault()
          void send()
        }}
      >
        {request.questions.map((question, index) => {
          const answer = answers.find((answer) => answer.questionId === question.id)
          const fieldId = `${request.id}-${index}`
          return (
            <fieldset key={question.id} disabled={disabled} className="space-y-3">
              <legend className="text-sm font-medium">{question.prompt}</legend>
              {question.multiple ? (
                <div className="space-y-2">
                  {question.options.map((option, optionIndex) => (
                    <div key={option.label} className="flex items-start gap-2">
                      <Checkbox
                        id={`${fieldId}-option-${optionIndex}`}
                        checked={answer?.selectedOptions.includes(option.label) ?? false}
                        onCheckedChange={(checked) => {
                          const selected = answer?.selectedOptions ?? []
                          update(question.id, {
                            selectedOptions:
                              checked === true
                                ? [...selected, option.label]
                                : selected.filter((label) => label !== option.label)
                          })
                        }}
                      />
                      <div className="min-w-0 space-y-1">
                        <Label htmlFor={`${fieldId}-option-${optionIndex}`} className="break-words">
                          {option.label}
                        </Label>
                        {option.description && (
                          <p className="text-xs text-muted-foreground">{option.description}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div role="radiogroup" aria-label={question.prompt} className="space-y-2">
                  {question.options.map((option, optionIndex) => (
                    <div key={option.label} className="flex items-start gap-2">
                      <input
                        type="radio"
                        className="size-4 shrink-0 accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        name={fieldId}
                        value={option.label}
                        id={`${fieldId}-option-${optionIndex}`}
                        checked={answer?.selectedOptions.includes(option.label) ?? false}
                        onChange={() => update(question.id, { selectedOptions: [option.label] })}
                      />
                      <div className="min-w-0 space-y-1">
                        <Label htmlFor={`${fieldId}-option-${optionIndex}`} className="break-words">
                          {option.label}
                        </Label>
                        {option.description && (
                          <p className="text-xs text-muted-foreground">{option.description}</p>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
              <div className="space-y-2">
                <Label htmlFor={fieldId}>
                  {translate('projectAssistant.yourAnswer', 'Your answer')}
                </Label>
                <Textarea
                  id={fieldId}
                  rows={2}
                  value={answer?.text ?? ''}
                  onChange={(event) => update(question.id, { text: event.target.value })}
                  placeholder={
                    question.options.length
                      ? translate('projectAssistant.customAnswer', 'Or type your own answer…')
                      : undefined
                  }
                />
              </div>
            </fieldset>
          )
        })}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {(ended || availability !== 'ready') && (
          <p role="status" className="text-sm text-muted-foreground">
            {availability === 'unavailable'
              ? translate(
                  'projectAssistant.questionUnavailable',
                  'This question could not be checked. Your answer has been kept.'
                )
              : translate('projectAssistant.questionEnded', 'This question has ended.')}
          </p>
        )}
        <div className="flex justify-end gap-2">
          {ended || availability === 'ended' ? (
            <Button type="button" variant="ghost" onClick={onClose}>
              {translate('projectAssistant.closeQuestion', 'Close')}
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                disabled={cannotSubmit}
                onClick={() => void send(true)}
              >
                {translate('projectAssistant.skipQuestion', 'Skip question')}
              </Button>
              <Button type="submit" disabled={cannotSubmit || !complete}>
                {pending
                  ? translate('projectAssistant.sendingAnswer', 'Sending…')
                  : translate('projectAssistant.sendAnswer', 'Send answer')}
              </Button>
            </>
          )}
        </div>
      </form>
    </section>
  )
}
