import { translate } from '@/i18n/i18n'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import type {
  OperationInput,
  OperationOutput,
  ProjectId,
  Result
} from '@orca-cloud/project-assistant-contract'
import type { AssistantRuntime } from './assistant-runtime'
import { safely } from './assistant-state'

export type UpdateProjectRepositoryItemsInput = Omit<
  OperationInput<'updateProjectRepositoryItems'>,
  'requestId'
> & {
  requestId?: OperationInput<'updateProjectRepositoryItems'>['requestId']
}

export function createAssistantRepositories(
  runtime: AssistantRuntime,
  loadProjects: () => Promise<void>
) {
  const { bridge, get, set, mutate } = runtime
  return {
    listProjectRepositories: (projectId: ProjectId) =>
      safely(() => bridge.listProjectRepositories({ projectId })),
    updateProjectRepositoryItems: async (
      input: UpdateProjectRepositoryItemsInput
    ): Promise<Result<OperationOutput<'updateProjectRepositoryItems'>>> => {
      const outcome: {
        result: Result<OperationOutput<'updateProjectRepositoryItems'>> | null
      } = { result: null }
      const committed = await mutate(
        'update-project-repositories',
        async () => {
          const result = await safely(() =>
            bridge.updateProjectRepositoryItems({
              projectId: input.projectId,
              expectedRevision: input.expectedRevision,
              requestId: input.requestId ?? createBrowserUuid(),
              items: input.items
            })
          )
          outcome.result = result
          return result
        },
        (updated) => {
          const selected = get().selectedProject
          if (selected && selected.id === updated.projectId) {
            set({
              selectedProject: {
                ...selected,
                revision: updated.revision,
                repositories: updated.items.map((item) => item.repositoryUrl)
              }
            })
          }
          void loadProjects()
        }
      )
      if (committed && outcome.result?.kind === 'ok') {
        return outcome.result
      }
      if (outcome.result?.kind === 'error') {
        return outcome.result
      }
      return {
        kind: 'error',
        error: get().actionError ?? {
          code: 'cancelled',
          message: translate(
            'projectAssistant.operationInProgress',
            'Another operation is already in progress.'
          ),
          retryable: true
        }
      }
    }
  }
}
