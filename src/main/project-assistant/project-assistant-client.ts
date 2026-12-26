import { parseClientConfig, type ProjectAssistantClientConfig } from './client-config'
import type { CredentialStore } from './client-protocol'
import { openPrivateProjectChannel } from './realtime-channel'
import { createWorkspaceClient, type ProjectAssistantClient } from './workspace-client'

export type { ProjectAssistantClient } from './workspace-client'

export function createProjectAssistantClient(input: {
  config: ProjectAssistantClientConfig
  credentialStore: CredentialStore
  request?: typeof fetch
  prepareFolder?: (subject: string, projectId: string, projectName: string) => Promise<void>
}): ProjectAssistantClient {
  const config = parseClientConfig(input.config)
  return createWorkspaceClient({
    ...input,
    config,
    openChannel: config.realtimeUrl ? openPrivateProjectChannel : undefined
  })
}
