import { join } from 'node:path'
import {
  createLocalDispatchHostController,
  createLocalDispatchLedgerStore,
  createLocalDispatchProtocolClient,
  type LocalDispatchHostController,
  type LocalDispatchNativeExecutor,
  type ReadyLocalDispatchRepository
} from '../shared/project-assistant-host'
import {
  createCliLocalDispatchExecutor,
  type CliDispatchExecutorOptions
} from './project-worker-dispatch-executor'
import {
  resolveCliWorkerRepositories,
  type CliWorkerRepositoryMappingInput
} from './project-worker-repo-map'

export type CliV2DispatchOptions = {
  repoFlag?: string
  repoMapFile?: string
  repositories?: readonly CliWorkerRepositoryMappingInput[]
  dispatchExecutor?: LocalDispatchNativeExecutor
  dispatchExecutorOptions?: Omit<CliDispatchExecutorOptions, 'root'>
}

export type CliV2DispatchSession = {
  readyRepositories: ReadyLocalDispatchRepository[]
  readyRepositoryIds: string[]
  controller: LocalDispatchHostController
}

export async function createCliV2DispatchSession(input: {
  root: string
  cwd: string
  hostId: string
  projectId?: string
  endpoint: string
  token: string
  workerId: string
  fetchImpl: typeof fetch
  terminationGraceMs?: number
  options?: CliV2DispatchOptions
}): Promise<CliV2DispatchSession> {
  const readyRepositories = await resolveCliWorkerRepositories({
    root: input.root,
    cwd: input.cwd,
    explicitMappings: input.options?.repositories,
    repoFlag: input.options?.repoFlag,
    repoMapFile: input.options?.repoMapFile
  })
  const ledger = createLocalDispatchLedgerStore(
    join(input.root, input.hostId, 'local-dispatch-ledger.json')
  )
  const protocol = createLocalDispatchProtocolClient(
    () => ({
      endpoint: input.endpoint,
      token: input.token,
      workerId: input.workerId
    }),
    input.fetchImpl
  )
  const contextMcpEndpoint = input.endpoint.replace(/execution-host$/, 'room-cli/mcp')
  const executor =
    input.options?.dispatchExecutor ??
    createCliLocalDispatchExecutor({
      root: join(input.root, input.hostId),
      contextMcpEndpoint,
      terminationGraceMs: input.terminationGraceMs,
      ...input.options?.dispatchExecutorOptions
    })
  const controller = createLocalDispatchHostController({
    projectId: input.projectId ?? input.hostId,
    hostId: input.hostId,
    hostKind: 'cli',
    ledger,
    protocol,
    executor
  })
  return {
    readyRepositories,
    readyRepositoryIds: readyRepositories.map((r) => r.cloudRepositoryId),
    controller
  }
}
