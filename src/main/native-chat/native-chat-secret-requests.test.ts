import { expect, it } from 'vitest'
import {
  approveNativeChatSecretUse,
  cancelNativeChatSecretRequest,
  readNativeChatSecretRequest,
  revealNativeChatSecretRequest,
  requestNativeChatSecret,
  submitNativeChatSecretRequest
} from './native-chat-secret-requests'

const details = {
  sessionId: 'codex:test',
  credentialName: 'deploy-token',
  reason: 'Authenticate deployment'
}

it('rejects submissions for another chat or credential and settles exactly once', async () => {
  const pending = requestNativeChatSecret(details, () => true)
  const request = readNativeChatSecretRequest(details.sessionId)
  if (!request) {
    throw new Error('Request was not opened')
  }
  const save = async () => ({ kind: 'saved' as const, path: '/server/chat-secrets/deploy-token' })
  await expect(
    submitNativeChatSecretRequest(
      { ...request, sessionId: 'codex:other' },
      details.credentialName,
      save
    )
  ).resolves.toEqual({ kind: 'request-ended' })
  await expect(submitNativeChatSecretRequest(request, 'other-token', save)).resolves.toEqual({
    kind: 'request-ended'
  })
  await expect(
    submitNativeChatSecretRequest(request, details.credentialName, save)
  ).resolves.toMatchObject({
    kind: 'saved'
  })
  await expect(pending).resolves.toEqual({
    status: 'submitted',
    credentialName: details.credentialName
  })
  await expect(
    submitNativeChatSecretRequest(request, details.credentialName, save)
  ).resolves.toEqual({
    kind: 'request-ended'
  })
})

it('waits for an in-flight write to settle when the agent disconnects', async () => {
  const controller = new AbortController()
  const pending = requestNativeChatSecret(details, () => true, controller.signal)
  const request = readNativeChatSecretRequest(details.sessionId)
  if (!request) {
    throw new Error('Request was not opened')
  }
  let canPublish = false
  const upload = submitNativeChatSecretRequest(
    request,
    details.credentialName,
    async (isCurrent) => {
      controller.abort()
      canPublish = isCurrent()
      await expect(requestNativeChatSecret(details, () => true)).resolves.toMatchObject({
        status: 'busy'
      })
      return { kind: 'request-ended' }
    }
  )
  await expect(upload).resolves.toEqual({ kind: 'request-ended' })
  expect(canPublish).toBe(false)
  await expect(pending).resolves.toEqual({
    status: 'cancelled',
    credentialName: details.credentialName
  })

  const next = requestNativeChatSecret(details, () => true)
  const active = readNativeChatSecretRequest(details.sessionId)
  if (!active) {
    throw new Error('Replacement request was not opened')
  }
  cancelNativeChatSecretRequest(active)
  await expect(next).resolves.toEqual({
    status: 'cancelled',
    credentialName: details.credentialName
  })
})

it('allows one approval for the exact chat request and aborts on disconnect', async () => {
  const controller = new AbortController()
  const pending = requestNativeChatSecret(
    {
      ...details,
      kind: 'use',
      cwd: '/workspace',
      program: '/bin/echo',
      argv: [],
      delivery: { kind: 'stdin' }
    },
    () => true,
    controller.signal
  )
  const request = readNativeChatSecretRequest(details.sessionId)
  if (request?.kind !== 'use') {
    throw new Error('Use request was not opened')
  }
  const wrongChat = { id: request.id, sessionId: 'codex:other' }
  const unexpectedRun = async () => {
    throw new Error('The duplicate approval must not run')
  }
  await expect(approveNativeChatSecretUse(wrongChat, unexpectedRun)).resolves.toBe('request-ended')
  let finish: (() => void) | undefined
  const approval = approveNativeChatSecretUse(request, async (approved, signal, isCurrent) => {
    expect(approved).toEqual(request)
    await new Promise<void>((resolve) => {
      finish = resolve
    })
    expect(signal.aborted).toBe(true)
    expect(isCurrent()).toBe(false)
    return 'failed'
  })
  await expect(approveNativeChatSecretUse(request, unexpectedRun)).resolves.toBe('request-ended')
  controller.abort()
  expect(readNativeChatSecretRequest(details.sessionId)).toBeNull()
  finish?.()
  await expect(approval).resolves.toBe('failed')
  await expect(pending).resolves.toEqual({ status: 'cancelled', credentialName: 'deploy-token' })
  await expect(approveNativeChatSecretUse(request, unexpectedRun)).resolves.toBe('request-ended')
})

it('discards a view if the session ends during the read and refuses replay', async () => {
  const controller = new AbortController()
  const pending = requestNativeChatSecret(
    { ...details, kind: 'view' },
    () => true,
    controller.signal
  )
  const request = readNativeChatSecretRequest(details.sessionId)
  if (!request) {
    throw new Error('View request missing')
  }
  const bytes = Buffer.from('test-only')
  const result = await revealNativeChatSecretRequest(request, async () => {
    controller.abort()
    return bytes
  })
  expect(result).toEqual({ kind: 'request-ended' })
  expect(bytes.every((byte) => byte === 0)).toBe(true)
  await expect(pending).resolves.toEqual({
    status: 'cancelled',
    credentialName: details.credentialName
  })
  await expect(revealNativeChatSecretRequest(request, async () => bytes)).resolves.toEqual(result)
})
