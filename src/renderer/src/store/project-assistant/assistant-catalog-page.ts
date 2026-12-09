import type {
  OperationInput,
  OperationOutput,
  ProjectAssistantBridge,
  Result
} from '@orca-cloud/project-assistant-contract'
import { listWorkspaceProjects } from '../../../../shared/project-assistant-repositories'

type PageCursor = NonNullable<OperationOutput<'listProjects'>['nextCursor']>
type CatalogPage<T> = { items: T[]; nextCursor: PageCursor | null }

export async function readCatalogPage<T extends { id: string }>({
  page,
  list,
  seek
}: {
  page: CatalogPage<T> | null
  list: (cursor?: PageCursor) => Promise<Result<CatalogPage<T>>>
  seek?: { complete: (items: T[]) => boolean; valid: () => boolean }
}): Promise<Result<CatalogPage<T>>> {
  const items = new Map(page?.items.map((item) => [item.id, item]))
  let result = await list(page?.nextCursor ?? undefined)
  while (result.kind === 'ok') {
    for (const item of result.value.items) {
      items.set(item.id, item)
    }
    const { nextCursor } = result.value
    const loaded = [...items.values()]
    if (page || !nextCursor || !seek || !seek.valid() || seek.complete(loaded)) {
      return { kind: 'ok', value: { items: loaded, nextCursor } }
    }
    result = await list(nextCursor)
  }
  return result
}

export async function listWorkspaceProjectsWithRole(
  bridge: ProjectAssistantBridge,
  input: OperationInput<'listProjects'>
): ReturnType<ProjectAssistantBridge['listProjects']> {
  const result = await listWorkspaceProjects(bridge, { ...input, includeRole: true })
  if (result.kind === 'error' && result.error.code === 'invalid-input') {
    return listWorkspaceProjects(bridge, input)
  }
  return result
}
