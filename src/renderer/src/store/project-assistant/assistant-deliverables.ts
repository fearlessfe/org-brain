import type {
  ApiError,
  PlanId,
  ProjectDeliverable,
  Result
} from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid as createBrowserUuid } from '../../../../shared/identifiers/non-secure-context-uuid'
import { assistantErrorMessages } from './assistant-error-messages'
import type { AssistantRuntime } from './assistant-runtime'
import { deliverableMediaType } from './deliverable-media-type'
import { hashFileSha256 } from './file-sha256'

export function createAssistantDeliverables(runtime: AssistantRuntime) {
  const { bridge, get, set } = runtime
  const loadDeliverables = (planId: PlanId) => {
    const projectId = get().projectId
    if (!projectId) {
      return Promise.resolve()
    }
    return runtime.read(
      'deliverables',
      async () => {
        const result = await bridge.listProjectDeliverables({ projectId, planId })
        return result.kind === 'ok'
          ? { kind: 'ok' as const, value: { ...result.value, planId } }
          : result
      },
      (deliverables) => set({ deliverables })
    )
  }
  const uploadDeliverable = async (input: {
    planId: PlanId
    file: File
    title?: string
    deliverableId?: string
  }): Promise<ProjectDeliverable | null> => {
    const projectId = get().projectId
    if (!projectId) {
      return null
    }
    let uploaded: ProjectDeliverable | null = null
    const ok = await runtime.mutate(
      'upload-deliverable',
      async (): Promise<Result<ProjectDeliverable>> => {
        const file = {
          fileName: input.file.name,
          mediaType: deliverableMediaType(input.file),
          byteSize: input.file.size,
          sha256: await hashFileSha256(input.file)
        }
        const created = input.deliverableId
          ? await bridge.createProjectDeliverableRevision({
              deliverableId: input.deliverableId,
              requestId: createBrowserUuid(),
              ...file
            })
          : await bridge.createProjectDeliverable({
              projectId,
              planId: input.planId,
              title: input.title?.trim() || input.file.name,
              requestId: createBrowserUuid(),
              ...file
            })
        if (created.kind === 'error') {
          return created
        }
        const { revision, upload } = created.value
        let response: Response
        try {
          response = await fetch(upload.url, {
            method: upload.method,
            headers: upload.headers,
            body: input.file,
            credentials: 'omit',
            cache: 'no-store'
          })
        } catch {
          return uploadError(assistantErrorMessages.deliverableUploadUnreachable)
        }
        if (!response.ok) {
          return uploadError(assistantErrorMessages.deliverableUploadRejected)
        }
        const completed = await bridge.completeProjectDeliverableUpload({
          revisionId: revision.id,
          requestId: createBrowserUuid()
        })
        return completed.kind === 'ok'
          ? { kind: 'ok', value: completed.value.deliverable }
          : completed
      },
      (deliverable) => {
        uploaded = deliverable
      },
      'evidence'
    )
    if (ok) {
      await loadDeliverables(input.planId)
    }
    return uploaded
  }
  return {
    loadDeliverables,
    uploadDeliverable,
    getDeliverablePreview: (revisionId: string) =>
      bridge.getProjectDeliverablePreview({ revisionId })
  }
}

function uploadError(message: string): { kind: 'error'; error: ApiError } {
  return { kind: 'error', error: { code: 'service-unavailable', message, retryable: true } }
}
