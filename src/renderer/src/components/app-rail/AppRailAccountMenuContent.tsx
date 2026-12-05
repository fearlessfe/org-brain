import React from 'react'
import { LogIn, LogOut, Settings } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut
} from '@/components/ui/dropdown-menu'
import {
  MilestonesMenuItem,
  type HelpMenuController,
  type SetupMilestones
} from '@/components/sidebar/chrome/help-menu-controller'
import { refocusTriggerIfFocusLost } from './app-rail-menu-focus'

export type AppRailAccountMenuContentProps = {
  email?: string
  canSignIn: boolean
  help: HelpMenuController
  milestones: SetupMilestones | null
  settingsActive: boolean
  settingsLabel: string
  onOpenSettings: () => void
  onRequestSignOut: () => void
  triggerRef: React.RefObject<HTMLButtonElement | null>
  viewAtOpenRef: React.RefObject<string | null>
}

export function AppRailAccountMenuContent({
  email,
  canSignIn,
  help,
  milestones,
  settingsActive,
  settingsLabel,
  onOpenSettings,
  onRequestSignOut,
  triggerRef,
  viewAtOpenRef
}: AppRailAccountMenuContentProps): React.JSX.Element {
  const t = useTranslate()
  const openAccountSettings = () => {
    useAppStore.getState().openSettingsTarget({ pane: 'orca-account', repoId: null })
    onOpenSettings()
  }
  const settingsShortcut = useOptionalShortcutLabel('app.settings')

  return (
    <DropdownMenuContent
      side="right"
      align="end"
      sideOffset={8}
      className="w-52"
      onCloseAutoFocus={(event) => {
        // Why: Settings and Keyboard Shortcuts open the settings page, which focuses its search (or the deep-linked
        // pane). Radix refocuses the trigger in a timeout after closing, which could land after the page's own
        // focus; yielding lets the page keep it.
        if (
          useAppStore.getState().activeView === 'settings' &&
          viewAtOpenRef.current !== 'settings'
        ) {
          event.preventDefault()
        }
        // If nothing took focus a frame later, hand it back to the button: a deep link (Keyboard Shortcuts) turns
        // off the page's search autofocus and its pane takes none, and a click on blank space leaves the body.
        refocusTriggerIfFocusLost(triggerRef.current)
      }}
    >
      {email ? (
        <DropdownMenuItem onSelect={openAccountSettings}>
          <span className="truncate" title={email}>
            {email}
          </span>
        </DropdownMenuItem>
      ) : canSignIn ? (
        <DropdownMenuItem onSelect={openAccountSettings}>
          <LogIn className="size-3.5" />
          {t('appRail.signIn', 'Sign in')}
        </DropdownMenuItem>
      ) : null}
      {email || canSignIn ? <DropdownMenuSeparator /> : null}
      {milestones ? <MilestonesMenuItem milestones={milestones} progress="badge" /> : null}
      <DropdownMenuItem
        onSelect={onOpenSettings}
        aria-current={settingsActive ? 'page' : undefined}
      >
        <Settings className="size-3.5" />
        {settingsLabel}
        {settingsShortcut ? <DropdownMenuShortcut>{settingsShortcut}</DropdownMenuShortcut> : null}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      {help.items}
      {email ? (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={onRequestSignOut}>
            <LogOut className="size-3.5" />
            {t('auto.components.settings.orcaAccount.signOut', 'Sign out')}
          </DropdownMenuItem>
        </>
      ) : null}
    </DropdownMenuContent>
  )
}
