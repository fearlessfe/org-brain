import { useId, useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { translate } from '@/i18n/i18n'
import type { ProjectAssistantStore } from '@/store/project-assistant/project-assistant-store'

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
