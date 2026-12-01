import React, { useId, useRef, useState } from 'react'
import { LogIn, LogOut, Settings } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { cn } from '@/lib/class-names'
import {
  useProjectAssistantContext,
  useWorkspaceAccountSession
} from '../project-assistant/ProjectAssistantProvider'
import { useTranslate } from '@/i18n/use-translate'
import { useOptionalShortcutLabel } from '@/lib/keyboard/useShortcutLabel'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { SettingsTooltipLabel } from '@/components/sidebar/chrome/SidebarSettingsHelpMenu'
import {
  MilestonesMenuItem,
  type HelpMenuController,
  type SetupMilestones
} from '@/components/sidebar/chrome/help-menu-controller'
import { OrcaProfileSignOutConfirmDialog } from '@/components/orca-profiles/OrcaProfileSignOutConfirmDialog'
import { getTitlebarSidebarToggle } from '@/app-shell/chrome/titlebar-sidebar-toggle-ref'
import { refocusTriggerIfFocusLost } from './AppRailCustomizeMenu'
import { APP_RAIL_ICON_SIZE, APP_RAIL_ICON_STROKE_WIDTH, AppRailButton } from './AppRailButton'

function AccountInitial({
  initial,
  className
}: {
  initial: string
  className: string
}): React.JSX.Element {
  return (
    <span
      aria-hidden
      className={cn(
        'flex shrink-0 items-center justify-center rounded-full bg-foreground/15 font-semibold text-foreground',
        className
      )}
    >
      {initial}
    </span>
  )
}

/**
 * The rail's one bottom button: the account avatar (signed in) or the Settings gear (signed out), opening one flat
 * menu with the account, Milestones, Settings, every Help row and Sign in/out. It never folds into More. The signed-out
 * gear is the same icon the rail's Settings button used.
 */
export function AppRailAccountMenu({
  help,
  milestones,
  settingsActive,
  onOpenSettings,
  tabStop
}: {
  /** The rail's one Help owner; its dialog is rendered by the rail, not here. */
  help: HelpMenuController
  /** Unfinished core setup (done/total), or null once it's done or unknown. */
  milestones: SetupMilestones | null
  settingsActive: boolean
  onOpenSettings: () => void
  tabStop: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const store = useProjectAssistantContext()
  const session = useWorkspaceAccountSession()
  const account =
    session?.kind === 'ready' && session.value.kind === 'signed-in' ? session.value : null
  const canSignIn = session?.kind === 'ready' && session.value.kind === 'signed-out'
  const openAccountSettings = () => {
    useAppStore.getState().openSettingsTarget({ pane: 'orca-account', repoId: null })
    onOpenSettings()
  }
  const settingsShortcut = useOptionalShortcutLabel('app.settings')
  const setupDescriptionId = useId()
  // The sign-out dialog opens from a menu row, so it has no trigger of its own to hand focus back to.
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const viewAtOpenRef = useRef<string | null>(null)
  // The account button, or, if the rail went away while the dialog was open, the titlebar's sidebar toggle (the same
  // fallback the rail uses when it unmounts with focus).
  const signOutReturnTarget = (): HTMLElement | null =>
    triggerRef.current?.isConnected ? triggerRef.current : getTitlebarSidebarToggle()
  const [signOutOpen, setSignOutOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  const settingsLabel = t('auto.components.sidebar.SidebarSettingsHelpMenu.a428c25998', 'Settings')
  const label = account ? t('appRail.account', 'Account') : settingsLabel

  const confirmSignOut = async (): Promise<void> => {
    if (signingOut) {
      return
    }
    setSigningOut(true)
    await store?.auth.signOut()
    setSigningOut(false)
    setSignOutOpen(false)
  }

  const face = account ? (
    <AccountInitial
      initial={Array.from(account.email)[0]?.toLocaleUpperCase() ?? '?'}
      className="size-5 text-[10px]"
    />
  ) : (
    <Settings size={APP_RAIL_ICON_SIZE} strokeWidth={APP_RAIL_ICON_STROKE_WIDTH} aria-hidden />
  )

  return (
    <>
      <DropdownMenu
        modal={false}
        onOpenChange={(open) => {
          if (open) {
            viewAtOpenRef.current = useAppStore.getState().activeView
          }
          help.handleMenuOpenChange(open)
        }}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <DropdownMenuTrigger asChild>
              <AppRailButton
                ref={triggerRef}
                itemId="account"
                label={label}
                // Setup progress shows as the menu's Milestones row; screen readers also hear it on the button.
                aria-describedby={milestones ? setupDescriptionId : undefined}
                active={settingsActive}
                tabStop={tabStop}
                icon={face}
              />
            </DropdownMenuTrigger>
          </TooltipTrigger>
          <TooltipContent side="right" sideOffset={6}>
            <span className="flex max-w-60 items-center gap-1.5">
              {account ? (
                <span className="truncate">{account.email}</span>
              ) : (
                <SettingsTooltipLabel />
              )}
            </span>
          </TooltipContent>
        </Tooltip>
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
          {account ? (
            <DropdownMenuItem onSelect={openAccountSettings}>
              <span className="truncate" title={account.email}>
                {account.email}
              </span>
            </DropdownMenuItem>
          ) : canSignIn ? (
            <DropdownMenuItem onSelect={openAccountSettings}>
              <LogIn className="size-3.5" />
              {t('appRail.signIn', 'Sign in')}
            </DropdownMenuItem>
          ) : null}
          {account || canSignIn ? <DropdownMenuSeparator /> : null}
          {milestones ? <MilestonesMenuItem milestones={milestones} progress="badge" /> : null}
          <DropdownMenuItem
            onSelect={onOpenSettings}
            aria-current={settingsActive ? 'page' : undefined}
          >
            <Settings className="size-3.5" />
            {settingsLabel}
            {settingsShortcut ? (
              <DropdownMenuShortcut>{settingsShortcut}</DropdownMenuShortcut>
            ) : null}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {help.items}
          {account ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={() => setSignOutOpen(true)}>
                <LogOut className="size-3.5" />
                {t('auto.components.settings.orcaAccount.signOut', 'Sign out')}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {milestones ? (
        <span id={setupDescriptionId} className="sr-only">
          {t(
            'auto.components.setup.guide.SetupGuideProgressRing.dac3a4724a',
            '{{value0}} of {{value1}} setup steps complete',
            { value0: milestones.done, value1: milestones.total }
          )}
        </span>
      ) : null}
      <OrcaProfileSignOutConfirmDialog
        open={signOutOpen}
        onOpenChange={setSignOutOpen}
        onConfirm={() => void confirmSignOut()}
        email={account?.email}
        signingOut={signingOut}
        returnFocusTo={signOutReturnTarget}
      />
    </>
  )
}
