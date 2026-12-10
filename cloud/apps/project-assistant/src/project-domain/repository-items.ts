import { randomUUID } from 'node:crypto'
import {
  canonicalCloneKey,
  deriveRepositoryName,
  WorkspaceRepositoryItemsSchema,
  type WorkspaceRepositoryItem,
  type WorkspaceRepositoryItemInput
} from '@orca-cloud/project-assistant-contract'
import { fail, parseCommand } from './domain-error.js'

export function normalizeRepositoryItems(
  inputItems: readonly WorkspaceRepositoryItemInput[],
  existingItems: readonly WorkspaceRepositoryItem[]
): WorkspaceRepositoryItem[] {
  if (inputItems.length > 100) fail('invalid-input')

  const existingById = new Map(existingItems.map((item) => [item.repositoryId, item]))
  const existingByKey = new Map(
    existingItems.map((item) => [canonicalCloneKey(item.repositoryUrl), item])
  )

  const seenInputIds = new Set<string>()
  const claimedExistingIds = new Set<string>()
  for (const item of inputItems) {
    if (item.repositoryId !== undefined) {
      if (seenInputIds.has(item.repositoryId)) fail('invalid-input')
      seenInputIds.add(item.repositoryId)
      if (existingById.has(item.repositoryId)) claimedExistingIds.add(item.repositoryId)
    }
  }

  const seenKeys = new Set<string>()
  const assignedIds = new Set<string>()
  const normalized: WorkspaceRepositoryItem[] = []

  for (const item of inputItems) {
    let key: string
    try {
      key = canonicalCloneKey(item.repositoryUrl)
    } catch {
      fail('invalid-input')
    }
    if (seenKeys.has(key)) fail('invalid-input')
    seenKeys.add(key)

    let repositoryId: string
    if (item.repositoryId !== undefined && existingById.has(item.repositoryId)) {
      repositoryId = item.repositoryId
    } else if (item.repositoryId === undefined) {
      const matched = existingByKey.get(key)
      if (matched && !claimedExistingIds.has(matched.repositoryId)) {
        repositoryId = matched.repositoryId
        claimedExistingIds.add(repositoryId)
      } else {
        repositoryId = randomUUID()
      }
    } else {
      repositoryId = randomUUID()
    }

    if (assignedIds.has(repositoryId)) fail('invalid-input')
    assignedIds.add(repositoryId)

    const trimmedName = item.name?.trim()
    normalized.push({
      repositoryId,
      repositoryUrl: item.repositoryUrl,
      canonicalCloneKey: key,
      name: trimmedName && trimmedName.length > 0 ? trimmedName : deriveRepositoryName(item.repositoryUrl),
      description: item.description?.trim() ?? '',
      ...(item.defaultBranch !== undefined ? { defaultBranch: item.defaultBranch.trim() } : {}),
      ...(item.roleHint !== undefined ? { roleHint: item.roleHint } : {})
    })
  }

  return parseCommand(WorkspaceRepositoryItemsSchema, normalized)
}

/** Reconciles a flat URL array into structured repository_items while preserving metadata for unchanged keys. */
export function reconcileRepositoryUrlsIntoItems(
  urls: readonly string[],
  existingItems: readonly WorkspaceRepositoryItem[]
): WorkspaceRepositoryItem[] {
  const existingByKey = new Map(
    existingItems.map((item) => [canonicalCloneKey(item.repositoryUrl), item])
  )
  const seenKeys = new Set<string>()
  const reconciled: WorkspaceRepositoryItem[] = []
  for (const url of urls) {
    let key: string
    try {
      key = canonicalCloneKey(url)
    } catch {
      fail('invalid-input')
    }
    if (seenKeys.has(key)) continue
    seenKeys.add(key)
    const matched = existingByKey.get(key)
    if (matched) {
      reconciled.push({
        ...matched,
        repositoryUrl: url,
        canonicalCloneKey: key
      })
    } else {
      reconciled.push({
        repositoryId: randomUUID(),
        repositoryUrl: url,
        canonicalCloneKey: key,
        name: deriveRepositoryName(url),
        description: ''
      })
    }
  }
  return parseCommand(WorkspaceRepositoryItemsSchema, reconciled)
}
