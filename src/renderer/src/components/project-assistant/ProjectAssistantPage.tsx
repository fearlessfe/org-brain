import { useAppStore } from '@/store'
import { ProjectAssistantView } from './ProjectAssistantView'

export default function ProjectAssistantPage() {
  const closeProjectAssistantPage = useAppStore((state) => state.closeProjectAssistantPage)
  const sidebarOpen = useAppStore((state) => state.sidebarOpen)
  return <ProjectAssistantView onClose={closeProjectAssistantPage} navigation={!sidebarOpen} />
}
