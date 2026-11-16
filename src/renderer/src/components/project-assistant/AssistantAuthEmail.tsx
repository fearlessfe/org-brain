import { useRef, useEffect } from 'react'
import { MailCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

export function AssistantAuthEmail({
  screen,
  onBack
}: {
  screen: { mode: 'sign-up' | 'reset'; email: string }
  onBack: (mode: 'sign-in' | 'sign-up' | 'reset') => void
}) {
  const heading = useRef<HTMLHeadingElement>(null)
  useEffect(() => {
    heading.current?.focus()
  }, [])
  return (
    <section
      className="mx-auto w-full min-w-0 max-w-md space-y-6 p-4 sm:p-6"
      aria-label={translate('projectAssistant.accountScreen', 'Workspace account')}
    >
      <div role="status" className="space-y-3">
        <MailCheck className="size-7 text-muted-foreground" aria-hidden="true" />
        <h1 ref={heading} tabIndex={-1} className="text-lg font-semibold">
          {translate('projectAssistant.checkEmailTitle', 'Check your email')}
        </h1>
        <p className="text-sm text-muted-foreground">
          {screen.mode === 'sign-up'
            ? translate(
                'projectAssistant.confirmEmailDescription',
                'Open the confirmation link in the email to finish creating your account. Return to this app when prompted.'
              )
            : translate(
                'projectAssistant.resetEmailDescription',
                'If an account exists for this email, you will receive a reset link. Open it and return to this app to change your password.'
              )}
        </p>
        <p className="break-all text-sm font-medium">{screen.email}</p>
        <p className="text-xs text-muted-foreground">
          {translate(
            'projectAssistant.emailDeliveryHint',
            'No email yet? Check your spam folder and make sure the address is correct.'
          )}
        </p>
      </div>
      <div className="space-y-2">
        <Button type="button" className="w-full" onClick={() => onBack('sign-in')}>
          {translate('projectAssistant.backToSignIn', 'Back to sign in')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="w-full"
          onClick={() => onBack(screen.mode)}
        >
          {translate('projectAssistant.editEmail', 'Edit email address')}
        </Button>
      </div>
    </section>
  )
}
