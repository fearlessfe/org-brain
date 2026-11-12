import { useAppStore } from '@/store'
import { ProjectAssistantView } from './ProjectAssistantView'

export default function ProjectAssistantPage() {
  const closeProjectAssistantPage = useAppStore((state) => state.closeProjectAssistantPage)
  return <ProjectAssistantView onClose={closeProjectAssistantPage} />
}
