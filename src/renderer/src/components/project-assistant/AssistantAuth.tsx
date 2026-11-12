import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'
import type { AssistantState } from '@/store/project-assistant/assistant-state'
import { AssistantError } from './AssistantFeedback'

export function AssistantAuth({
  store,
  state
}: {
  store: ProjectAssistantStore
  state: AssistantState
}) {
  const id = useId()
  const [mode, setMode] = useState<'sign-in' | 'sign-up' | 'reset'>('sign-in')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [notice, setNotice] = useState('')
  const busy = state.pending !== null
  const label =
    mode === 'sign-in'
      ? translate('projectAssistant.signIn', 'Sign in')
      : mode === 'sign-up'
        ? translate('projectAssistant.signUp', 'Create account')
        : translate('projectAssistant.resetPassword', 'Send reset email')
  return (
    <section
      className="mx-auto w-full max-w-md space-y-6 p-6"
      aria-label={translate('projectAssistant.account', 'Project assistant account')}
    >
      <div className="space-y-2">
        <h1 className="text-lg font-semibold">
          {translate('projectAssistant.title', 'Project assistant')}
        </h1>
        <p className="text-sm text-muted-foreground">
          {translate(
            'projectAssistant.accountDescription',
            'Discuss ideas, keep project context, and develop plans. Sign in with your project assistant account.'
          )}
        </p>
      </div>
      <form
        className="space-y-3"
        onSubmit={async (event) => {
          event.preventDefault()
          setNotice('')
          const success =
            mode === 'reset'
              ? await store.auth.requestPasswordReset(email)
              : mode === 'sign-up'
                ? await store.auth.signUp({ email, password })
                : await store.auth.signIn({ email, password })
          if (success) {
            setPassword('')
            if (mode !== 'sign-in') {
              setNotice(
                translate(
                  'projectAssistant.checkEmail',
                  'Check your email for the confirmation link.'
                )
              )
            }
          }
        }}
      >
        <div className="space-y-2">
          <Label htmlFor={`${id}-email`}>{translate('projectAssistant.email', 'Email')}</Label>
          <Input
            id={`${id}-email`}
            type="email"
            autoComplete="email"
            required
            maxLength={320}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            disabled={busy}
          />
        </div>
        {mode !== 'reset' && (
          <div className="space-y-2">
            <Label htmlFor={`${id}-password`}>
              {translate('projectAssistant.password', 'Password')}
            </Label>
            <Input
              id={`${id}-password`}
              type="password"
              autoComplete={mode === 'sign-in' ? 'current-password' : 'new-password'}
              required
              maxLength={1024}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              disabled={busy}
            />
          </div>
        )}
        {state.actionError && <AssistantError error={state.actionError} />}
        {notice && (
          <p role="status" className="text-sm">
            {notice}
          </p>
        )}
        <Button type="submit" disabled={busy}>
          {label}
        </Button>
      </form>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setMode(mode === 'sign-up' ? 'sign-in' : 'sign-up')
            setNotice('')
            store.clearError()
          }}
        >
          {mode === 'sign-up'
            ? translate('projectAssistant.backToSignIn', 'Back to sign in')
            : translate('projectAssistant.signUp', 'Create account')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={() => {
            setMode(mode === 'reset' ? 'sign-in' : 'reset')
            setNotice('')
            store.clearError()
          }}
        >
          {mode === 'reset'
            ? translate('projectAssistant.backToSignIn', 'Back to sign in')
            : translate('projectAssistant.forgotPassword', 'Forgot password?')}
        </Button>
      </div>
    </section>
  )
}
export function AssistantAccount({
  store,
  busy,
  email
}: {
  store: ProjectAssistantStore
  busy: boolean
  email: string
}) {
  const id = useId()
  const [editing, setEditing] = useState(false)
  const [password, setPassword] = useState('')
  const [updated, setUpdated] = useState(false)
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{email}</span>
        <Button variant="ghost" size="sm" disabled={busy} onClick={() => setEditing(!editing)}>
          {translate('projectAssistant.changePassword', 'Change password')}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            void store.auth.signOut()
          }}
        >
          {translate('projectAssistant.signOut', 'Sign out')}
        </Button>
      </div>
      {editing && (
        <form
          className="flex flex-wrap items-end gap-2"
          onSubmit={async (event) => {
            event.preventDefault()
            setUpdated(false)
            if (await store.auth.updatePassword(password)) {
              setPassword('')
              setEditing(false)
              setUpdated(true)
            }
          }}
        >
          <div className="space-y-2">
            <Label htmlFor={id}>{translate('projectAssistant.newPassword', 'New password')}</Label>
            <Input
              id={id}
              type="password"
              autoComplete="new-password"
              required
              value={password}
              maxLength={1024}
              onChange={(event) => setPassword(event.target.value)}
            />
          </div>
          <Button type="submit" disabled={busy}>
            {translate('projectAssistant.save', 'Save')}
          </Button>
        </form>
      )}
      {updated && (
        <p role="status" className="text-xs text-muted-foreground">
          {translate('projectAssistant.passwordUpdated', 'Password updated.')}
        </p>
      )}
    </div>
  )
}
