import React from 'react'
import { EyeOff } from 'lucide-react'
import { ContextMenuContent, ContextMenuItem } from '@/components/ui/context-menu'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'

// Why opacity, not an alpha color: per-stroke alpha brightens where strokes overlap; forced colors keep opacity.
export const SIDEBAR_NAV_DIMMED_ICON_CLASS_NAME =
  'text-worktree-sidebar-foreground opacity-30 forced-colors:opacity-100'

export function sidebarPageButtonClassName(active: boolean): string {
  return cn(
    'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[13px] font-medium tracking-tight transition-colors',
    active
      ? 'bg-worktree-sidebar-accent text-worktree-sidebar-accent-foreground'
      : 'text-worktree-sidebar-foreground/60 hover:bg-worktree-sidebar-foreground/8 group-hover:bg-worktree-sidebar-foreground/8'
  )
}

export function HideSidebarMenu({ onHide }: { onHide: () => void }): React.JSX.Element {
  const t = useTranslate()
  return (
    <ContextMenuContent>
      <ContextMenuItem onSelect={onHide}>
        <EyeOff className="size-3.5" />
        {t('auto.components.sidebar.SidebarNav.d599269755', 'Hide from sidebar')}
      </ContextMenuItem>
    </ContextMenuContent>
  )
}
