import { useEffect, useId, useRef, useState } from 'react'
import { AuthOperationSchemas } from '@orca-cloud/project-assistant-contract'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { translate } from '@/i18n/i18n'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { AssistantError } from './AssistantFeedback'
import { AssistantAuthEmail } from './AssistantAuthEmail'

type AuthScreen =
  | { kind: 'form'; mode: 'sign-in' | 'sign-up' | 'reset' }
  | { kind: 'check-email'; mode: 'sign-up' | 'reset'; email: string }

export function AssistantAuth({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const id = useId()
  const emailInput = useRef<HTMLInputElement>(null)
  const passwordInput = useRef<HTMLInputElement>(null)
  const [screen, setScreen] = useState<AuthScreen>({ kind: 'form', mode: 'sign-in' })
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [touched, setTouched] = useState({ email: false, password: false })
  const [showBusy, setShowBusy] = useState(false)
  const busy = state.pending !== null
  const { mode } = screen
  const validEmail = AuthOperationSchemas.requestPasswordReset.input.shape.email.safeParse(
    email.trim()
  ).success
  const validPassword = AuthOperationSchemas.signIn.input.shape.password.safeParse(password).success
  useEffect(() => {
    if (!busy) {
      return
    }
    const timer = setTimeout(() => setShowBusy(true), 200)
    return () => {
      clearTimeout(timer)
      setShowBusy(false)
    }
  }, [busy])
  useEffect(() => {
    if (screen.kind === 'form') {
      emailInput.current?.focus()
    }
  }, [screen])
  const changeMode = (mode: Extract<AuthScreen, { kind: 'form' }>['mode']) => {
    setScreen({ kind: 'form', mode })
    setPassword('')
    setShowPassword(false)
    setTouched({ email: false, password: false })
    store.clearError()
  }
  if (screen.kind === 'check-email') {
    return <AssistantAuthEmail screen={screen} onBack={changeMode} />
  }
  const copy = {
    'sign-in': {
      title: translate('projectAssistant.signInTitle', 'Sign in to Workspaces'),
      description: translate(
        'projectAssistant.accountDescription',
        'Discuss ideas, keep workspace context, and develop plans. Sign in with your workspace account.'
      ),
      action: translate('projectAssistant.signIn', 'Sign in'),
      pending: translate('projectAssistant.signingIn', 'Signing in…')
    },
    'sign-up': {
      title: translate('projectAssistant.signUp', 'Create account'),
      description: translate(
        'projectAssistant.signUpDescription',
        'Create your workspace account with an email and password. Then confirm your email to get started.'
      ),
      action: translate('projectAssistant.signUp', 'Create account'),
      pending: translate('projectAssistant.signingUp', 'Creating account…')
    },
    reset: {
      title: translate('projectAssistant.resetTitle', 'Reset password'),
      description: translate(
        'projectAssistant.resetDescription',
        'Enter your account email to request a password reset link.'
      ),
      action: translate('projectAssistant.resetPassword', 'Send reset email'),
      pending: translate('projectAssistant.sendingEmail', 'Sending email…')
    }
  }[mode]
  return (
    <section
      className="mx-auto w-full min-w-0 max-w-md space-y-6 p-4 sm:p-6"
      aria-label={translate('projectAssistant.accountScreen', 'Workspace account')}
    >
      <div className="space-y-2">
        <h1 className="text-lg font-semibold">{copy.title}</h1>
        <p className="text-sm text-muted-foreground">{copy.description}</p>
      </div>
      <form
        className="space-y-4"
        noValidate
        aria-busy={busy}
        onSubmit={async (event) => {
          event.preventDefault()
          if (busy) {
            return
          }
          setTouched({ email: true, password: true })
          if (!validEmail || (mode !== 'reset' && !validPassword)) {
            if (!validEmail) {
              emailInput.current?.focus()
            } else {
              passwordInput.current?.focus()
            }
            return
          }
          const address = email.trim()
          setEmail(address)
          const success =
            mode === 'reset'
              ? await store.auth.requestPasswordReset(address)
              : mode === 'sign-up'
                ? await store.auth.signUp({ email: address, password })
                : await store.auth.signIn({ email: address, password })
          if (success) {
            setPassword('')
            setShowPassword(false)
            if (mode !== 'sign-in') {
              setScreen({ kind: 'check-email', mode, email: address })
            }
          }
        }}
      >
        <div className="space-y-2">
          <Label htmlFor={`${id}-email`}>{translate('projectAssistant.email', 'Email')}</Label>
          <Input
            ref={emailInput}
            id={`${id}-email`}
            name="email"
            type="email"
            autoComplete="email"
            autoCapitalize="none"
            spellCheck={false}
            required
            maxLength={320}
            value={email}
            aria-invalid={touched.email && !validEmail}
            aria-describedby={touched.email && !validEmail ? `${id}-email-error` : undefined}
            onBlur={() => setTouched((value) => ({ ...value, email: true }))}
            onChange={(event) => {
              setEmail(event.target.value)
              if (state.actionError) {
                store.clearError()
              }
            }}
            disabled={busy}
          />
          <div className="min-h-4">
            {touched.email && !validEmail && (
              <p id={`${id}-email-error`} role="alert" className="text-xs text-destructive">
                {translate('projectAssistant.emailInvalid', 'Enter a valid email address.')}
              </p>
            )}
          </div>
        </div>
        {mode !== 'reset' && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label htmlFor={`${id}-password`}>
                {translate('projectAssistant.password', 'Password')}
              </Label>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={busy}
                aria-controls={`${id}-password`}
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword
                  ? translate('projectAssistant.hidePassword', 'Hide password')
                  : translate('projectAssistant.showPassword', 'Show password')}
              </Button>
            </div>
            <Input
              ref={passwordInput}
              id={`${id}-password`}
              name="password"
              type={showPassword ? 'text' : 'password'}
              autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
              required
              maxLength={1024}
              value={password}
              aria-invalid={touched.password && !validPassword}
              aria-describedby={`${id}-password-hint`}
              onBlur={() => setTouched((value) => ({ ...value, password: true }))}
              onChange={(event) => {
                setPassword(event.target.value)
                if (state.actionError) {
                  store.clearError()
                }
              }}
              disabled={busy}
            />
            <div id={`${id}-password-hint`} className="min-h-4">
              {touched.password && !validPassword ? (
                <p role="alert" className="text-xs text-destructive">
                  {translate('projectAssistant.passwordRequired', 'Enter your password.')}
                </p>
              ) : mode === 'sign-up' ? (
                <p className="text-xs text-muted-foreground">
                  {translate('projectAssistant.passwordHint', 'Use a long, unique password.')}
                </p>
              ) : null}
            </div>
          </div>
        )}
        {state.actionError && <AssistantError error={state.actionError} />}
        <Button type="submit" className="w-full" disabled={busy}>
          {busy && showBusy ? (
            <>
              <LoadingSpinner className="size-4" />
              {copy.pending}
            </>
          ) : (
            copy.action
          )}
        </Button>
      </form>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => changeMode(mode === 'sign-in' ? 'sign-up' : 'sign-in')}
        >
          {mode === 'sign-in'
            ? translate('projectAssistant.signUp', 'Create account')
            : translate('projectAssistant.backToSignIn', 'Back to sign in')}
        </Button>
        {mode === 'sign-in' && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={() => changeMode('reset')}
          >
            {translate('projectAssistant.forgotPassword', 'Forgot password?')}
          </Button>
        )}
      </div>
    </section>
  )
}
