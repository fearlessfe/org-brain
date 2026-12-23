import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { randomUUID } from 'expo-crypto'
import { useRef } from 'react'
import type { OperationOutput, Result } from '@orca-cloud/project-assistant-contract'
import { valueOf } from './workspace-service'

type Cursor = NonNullable<OperationOutput<'listProjects'>['nextCursor']>
export function useWorkspacePage<Page extends { items: unknown[]; nextCursor: Cursor | null }>(
  key: readonly string[],
  load: (cursor?: Cursor) => Promise<Result<Page>>,
  interval?: number,
  enabled = true
) {
  return useInfiniteQuery({
    queryKey: key,
    enabled,
    initialPageParam: undefined,
    queryFn: ({ pageParam }: { pageParam?: Cursor }) => valueOf(load(pageParam)),
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    refetchInterval: interval
  })
}

export function useWorkspaceAction() {
  const cache = useQueryClient()
  const pending = useRef(false)
  const receipt = useRef<{ input: string; id: string } | null>(null)
  const mutation = useMutation({ mutationFn: (run: () => Promise<unknown>) => run() })
  const run = async (input: unknown, send: (id: string) => Promise<unknown>) => {
    if (pending.current) {
      return false
    }
    pending.current = true
    const fingerprint = JSON.stringify(input)
    if (receipt.current?.input !== fingerprint) {
      receipt.current = { input: fingerprint, id: randomUUID() }
    }
    const { id } = receipt.current
    try {
      await mutation.mutateAsync(async () => {
        await send(id)
        receipt.current = null
        await cache.invalidateQueries()
      })
      return true
    } catch {
      return false
    } finally {
      pending.current = false
    }
  }
  return { run, busy: mutation.isPending, error: mutation.error, reset: mutation.reset }
}
