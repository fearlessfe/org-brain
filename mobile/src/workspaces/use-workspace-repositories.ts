import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useRef, useState } from 'react'
import {
  PAIRING_WORKSPACE_REPOSITORIES_METHOD,
  PairedRepositoriesResultSchema,
  type PairedRepoPreview,
  type PairedRepositoriesParams,
  type PairedRepositoriesResult
} from '../../../src/shared/remote-runtime/pairing/workspace-repositories-contract'
import { repositoryMessages } from '../../../src/shared/project-assistant-repository-errors'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useHostClient } from '../transport/connection/host-client-hooks'
import { isMobileMethodUnavailableError } from '../transport/rpc/mobile-method-unavailable'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
const operation = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'pairing.workspace-repositories',
    method: PAIRING_WORKSPACE_REPOSITORIES_METHOD,
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('workspace-repositories', PairedRepositoriesResultSchema)
  })
)

export type RepositoryRequest = Omit<PairedRepositoriesParams, 'action'>
type Command = PairedRepositoriesParams['action']
type Row = Extract<PairedRepositoriesResult, { kind: 'list' }>['items'][number]
type Page =
  | Extract<PairedRepositoriesResult, { kind: 'choices' }>
  | { kind: 'remote' }
  | { kind: 'preview'; selection: PairedRepoPreview; revision: number }
  | { kind: 'unlink' | 'remove'; row: Row; revision: number }

export function useWorkspaceRepositories(
  request: RepositoryRequest,
  computer: { id: string; name: string }
) {
  const { client, state } = useHostClient(computer.id)
  const connected = !!client && state === 'connected'
  const cache = useQueryClient()
  const t = useMobileTranslation()
  const [page, setPage] = useState<Page>()
  const [url, setUrl] = useState('')
  const [offset, setOffset] = useState(0)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const problems = repositoryMessages(t)
  async function call(action: Command) {
    if (!connected || !client) {
      throw new Error(problems.unavailable)
    }
    const reply = await operation.request(
      client,
      { ...request, action },
      { failWhenDisconnected: true, timeoutMs: action.kind === 'link' ? 600000 : 60000 }
    )
    if (!reply.ok && isMobileMethodUnavailableError(reply.error.code, reply.error.message)) {
      throw new Error(problems.unavailable)
    }
    const result = operation.interpret(reply)
    if (result.kind === 'error') {
      throw new Error(problems[result.code])
    }
    return result
  }
  const catalog = useQuery({
    queryKey: ['workspace-repositories', computer.id, request],
    enabled: connected,
    retry: false,
    gcTime: 0,
    queryFn: async () => {
      const result = await call({ kind: 'list' })
      if (result.kind !== 'list') {
        throw new Error(problems.sync)
      }
      return result
    }
  })
  const data = catalog.data
  function open(next?: Page) {
    setError('')
    setPage(next)
    if (!next) {
      setUrl('')
    }
  }
  async function run(action: Command) {
    if (pending.current || !data) {
      return
    }
    pending.current = true
    setBusy(true)
    setError('')
    try {
      const result = await call(action)
      if (result.kind === 'saved') {
        open()
        await cache.invalidateQueries()
      } else if (result.kind === 'preview') {
        open({ ...result, revision: data.revision })
      } else if (result.kind === 'choices') {
        setOffset(action.kind === 'browse' || action.kind === 'local' ? action.offset : 0)
        open(result)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : problems.access)
      if (action.kind === 'link' || action.kind === 'unlink' || action.kind === 'remove') {
        void catalog.refetch()
      }
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return { connected, catalog, data, open, page, url, setUrl, offset, error, busy, run, problems }
}
