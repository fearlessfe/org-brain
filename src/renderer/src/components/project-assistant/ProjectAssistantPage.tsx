import { JieshengIntroduction } from './JieshengIntroduction'
import { ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { ProjectAssistantView } from './ProjectAssistantView'
import { useWorkspaceAccountSession } from './ProjectAssistantProvider'

export default function ProjectAssistantPage() {
  const t = useTranslate()
  const session = useWorkspaceAccountSession()
  const closeProjectAssistantPage = useAppStore((state) => state.closeProjectAssistantPage)
  const sidebarOpen = useAppStore((state) => state.sidebarOpen)
  if (session?.kind === 'ready' && session.value.kind === 'signed-out') {
    return (
      <main className="h-full overflow-y-auto scrollbar-sleek p-4">
        <Button variant="ghost" size="sm" onClick={closeProjectAssistantPage}>
          <ArrowLeft />
          {t('projectAssistant.back', 'Back')}
        </Button>
        <section className="mx-auto w-full max-w-md space-y-4 p-6">
          <h1 className="text-lg font-semibold">
            {t('projectAssistant.signInTitle', 'Sign in to Jiesheng')}
          </h1>
          <JieshengIntroduction />
          <Button
            onClick={() => {
              const app = useAppStore.getState()
              app.openSettingsTarget({ pane: 'orca-account', repoId: null })
              app.openSettingsPage()
            }}
          >
            {t('projectAssistant.openAccountSettings', 'Open account settings')}
          </Button>
        </section>
      </main>
    )
  }
  return <ProjectAssistantView onClose={closeProjectAssistantPage} navigation={!sidebarOpen} />
}
