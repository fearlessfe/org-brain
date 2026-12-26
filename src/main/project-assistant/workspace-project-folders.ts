import type { ProjectAssistantBridge } from '@orca-cloud/project-assistant-contract'
import type { SessionOwner } from './session-owner'

type Catalog = Pick<ProjectAssistantBridge, 'listProjects' | 'createProject' | 'updateProject'>

export function projectCatalogWithFolders(
  catalog: Catalog,
  owner: Pick<SessionOwner, 'getSession'>,
  prepareFolder?: (subject: string, projectId: string, projectName: string) => Promise<void>
): Catalog {
  async function prepareFolders(projects: { id: string; name: string; status: string }[]) {
    const session = owner.getSession()
    if (!prepareFolder || session.kind !== 'signed-in') {
      return
    }
    for (const project of projects) {
      if (project.status === 'active') {
        await prepareFolder(session.subject, project.id, project.name)
      }
    }
  }
  return {
    async listProjects(raw) {
      const result = await catalog.listProjects(raw)
      if (result.kind === 'ok') {
        await prepareFolders(result.value.items)
      }
      return result
    },
    async updateProject(raw) {
      const result = await catalog.updateProject(raw)
      if (result.kind === 'ok') {
        await prepareFolders([result.value])
      }
      return result
    },
    async createProject(raw) {
      const result = await catalog.createProject(raw)
      if (result.kind === 'ok') {
        await prepareFolders([result.value])
      }
      return result
    }
  }
}
