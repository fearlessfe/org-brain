import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import type { AgentLaunchResult } from '../../src/shared/agent-launch/contracts/agent-launch-intent'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import {
  callPairedRuntime,
  waitForPairedClientWorktree
} from './desktop/electron-fixtures/paired-client-host-session'
import {
  createRuntimeDesktopPairingOffer,
  launchPairedElectronClient
} from './remote/paired-runtime/client-hosts/paired-electron-client'
import { waitForActiveWorktree } from './desktop/renderer-probes/store'

test.skip(process.platform === 'win32', 'The fake Codex executable uses a POSIX launcher.')

const fakeCodex = String.raw`
const { execFile } = require('node:child_process')
const { createInterface } = require('node:readline')
const { existsSync, writeFileSync } = require('node:fs')
const { join } = require('node:path')
const threadId = 'e2e-secure-input-thread'
const turnId = 'e2e-secret-turn'
const userData = process.env.ORCA_USER_DATA_PATH
const viaCli = process.env.ORCA_E2E_SECRET_VIA_CLI === '1'
const useRequest = {
  credentialName: 'deploy-token',
  reason: 'Run the credential probe',
  program: process.execPath,
  argv: [join(userData, 'e2e-bin', 'probe.cjs'), join(userData, 'credential-used')],
  delivery: { kind: 'stdin' }
}
const send = (value) => process.stdout.write(JSON.stringify(value) + '\n')
const reply = (id, result) => send({ id, result })
const runOrca = (args, receipt) => execFile(
  process.env.ORCA_CLI_COMMAND, ['agent', ...args, '--json'], { timeout: 30_000 },
  (error, stdout, stderr) => writeFileSync(join(userData, receipt),
    error ? JSON.stringify({ error: error.message, stderr }) : stdout)
)
const waitForUse = () => {
  const wait = setInterval(() => {
    if (!existsSync(join(userData, 'request-credential-use'))) return
    clearInterval(wait)
    if (viaCli) {
      runOrca([
        'use-secret', '--name', useRequest.credentialName, '--reason', useRequest.reason,
        '--program', useRequest.program, '--argv', JSON.stringify(useRequest.argv), '--env', 'DEPLOY_TOKEN'
      ], 'fake-codex-use-receipt.json')
      return
    }
    send({
      id: 'e2e-secret-use',
      method: 'item/tool/call',
      params: {
        threadId, turnId, callId: 'credential-use', namespace: null,
        tool: 'orca_use_secret', arguments: useRequest
      }
    })
  }, 100)
  wait.unref()
}
createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  switch (message.method) {
    case 'initialize':
      reply(message.id, { userAgent: 'test/1.0' })
      break
    case 'thread/start':
      const tools = message.params.dynamicTools?.map(({ name }) => name) || []
      if (!tools.includes('orca_request_secret') || !tools.includes('orca_use_secret')) {
        throw new Error('secure input tool was not registered')
      }
      reply(message.id, { thread: { id: threadId, turns: [] } })
      break
    case 'turn/start': {
      const turn = { id: turnId, status: 'inProgress', items: [] }
      reply(message.id, { turn })
      send({ method: 'turn/started', params: { threadId, turn } })
      waitForUse()
      const waitForView = setInterval(() => {
        if (!existsSync(join(userData, 'request-credential-view'))) return
        clearInterval(waitForView)
        const details = { credentialName: 'deploy-token', reason: 'Inspect the saved token' }
        if (viaCli) {
          runOrca(['view-secret', '--name', details.credentialName, '--reason', details.reason], 'view-receipt.json')
        } else {
          send({ id: 'view', method: 'item/tool/call', params: {
            threadId, turnId, callId: 'credential-view', tool: 'orca_view_secret', arguments: details
          } })
        }
      }, 100)
      waitForView.unref()
      if (!viaCli) {
        const waitForAccount = setInterval(() => {
          if (!existsSync(join(userData, 'request-git-account'))) return
          clearInterval(waitForAccount)
          send({ id: 'save-account', method: 'item/tool/call', params: {
            threadId, turnId, callId: 'save-account', tool: 'orca_request_secret',
            arguments: { gitAccount: {host: 'Git.Example.org', login: 'alice', kind: 'password'}, reason: 'Save Git password' }
          } })
        }, 100)
        waitForAccount.unref()
      }
      if (viaCli) {
        runOrca([
          'request-secret', '--name', 'deploy-token', '--reason', 'Authenticate the deployment test'
        ], 'fake-codex-receipt.json')
        break
      }
      send({
        id: 'e2e-credential-request',
        method: 'item/tool/call',
        params: {
          threadId, turnId: turn.id, callId: 'credential-request', namespace: null,
          tool: 'orca_request_secret',
          arguments: { credentialName: 'deploy-token', reason: 'Authenticate the deployment test' }
        }
      })
      break
    }
    default:
      if (message.id === 'e2e-credential-request') {
        writeFileSync(join(userData, 'fake-codex-receipt.json'), JSON.stringify(message.result))
      } else if (message.id === 'save-account') {
        runOrca(['view-secret', '--host', 'git.example.org', '--account', 'alice', '--kind', 'password', '--reason', 'View Git password'], 'account-view-receipt.json')
      } else if (message.id === 'view') {
        writeFileSync(join(userData, 'view-receipt.json'), JSON.stringify(message.result))
      } else if (message.id === 'e2e-secret-use') {
        writeFileSync(join(userData, 'fake-codex-use-receipt.json'), JSON.stringify(message.result))
      } else if (message.id !== undefined) {
        reply(message.id, {})
      }
  }
})
`

const probe = String.raw`
const { readFileSync, writeFileSync } = require('node:fs')
const credential = process.env.DEPLOY_TOKEN ?? readFileSync(0, 'utf8')
if (credential !== 'fake-key-for-e2e') process.exit(1)
process.stdout.write(credential)
process.stderr.write(credential)
writeFileSync(process.argv[2], 'used')
`

for (const via of ['Codex tool', 'Orca CLI']) {
  test(`opens secure credential forms and returns only receipts through the ${via}`, async ({
    electronApp,
    orcaPage
  }, testInfo) => {
    const userData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
    const bin = join(userData, 'e2e-bin')
    await mkdir(bin)
    const executable = join(bin, 'codex')
    await writeFile(executable, `#!${process.execPath}\n${fakeCodex}`)
    await chmod(executable, 0o700)
    const probePath = join(bin, 'probe.cjs')
    await writeFile(probePath, probe)
    await orcaPage.evaluate((env) => window.api.settings.set({ agentDefaultEnv: { codex: env } }), {
      PATH: [bin, process.env.PATH].join(delimiter),
      ORCA_E2E_SECRET_VIA_CLI: via === 'Orca CLI' ? '1' : '0'
    })

    const worktreeId = await waitForActiveWorktree(orcaPage)
    const offer = await createRuntimeDesktopPairingOffer(orcaPage)
    const client = await launchPairedElectronClient(offer, testInfo, 'credential-request-server')
    const { page } = client
    try {
      await waitForPairedClientWorktree(page, worktreeId)
      await page.evaluate((id) => window.__store?.getState().setActiveWorktree(id), worktreeId)
      const result = await callPairedRuntime<AgentLaunchResult>(
        page,
        client.environmentId,
        'agent.launch',
        {
          agent: 'codex',
          target: { kind: 'existing', worktree: `id:${worktreeId}` },
          nativeChatDefault: true,
          presentation: 'focused',
          prompt: { text: 'Ask for a deployment credential', delivery: 'submit' }
        }
      )
      expect(result.outcome.kind).toBe('structured')
      await page.getByRole('button', { name: /Ask for a deployment credential Close tab/ }).click()
      const dialog = page.getByRole('dialog', { name: 'Agent requested a credential' })
      await expect(dialog).toContainText('credential-request-server')
      await expect(dialog).toContainText('Authenticate the deployment test')
      await expect(dialog.getByLabel('Filename')).toHaveValue('deploy-token')
      await expect(dialog.getByLabel('Filename')).toHaveAttribute('readonly', '')
      await dialog.getByLabel('Secret value').fill('fake-key-for-e2e')
      const readReceipt = async (name: string) => {
        try {
          return JSON.parse(await readFile(join(userData, name), 'utf8'))
        } catch {
          return null
        }
      }
      const secretPath = join(userData, 'chat-secrets', 'deploy-token')
      if (via === 'Orca CLI') {
        await dialog.getByRole('button', { name: 'Decline' }).click()
        await expect(dialog).toHaveCount(0)
        await expect
          .poll(() => readReceipt('fake-codex-receipt.json'))
          .toEqual({ status: 'cancelled', credentialName: 'deploy-token' })
        await expect(readFile(secretPath)).rejects.toMatchObject({ code: 'ENOENT' })
        await mkdir(join(userData, 'chat-secrets'), { mode: 0o700 })
        await writeFile(secretPath, 'fake-key-for-e2e', { mode: 0o600 })
      } else {
        await dialog.getByRole('button', { name: 'Upload secret' }).click()
        await expect(dialog).toContainText('Saved on the server')
        expect(await readFile(secretPath, 'utf8')).toBe('fake-key-for-e2e')
        await expect
          .poll(() => readReceipt('fake-codex-receipt.json'))
          .toEqual({
            success: true,
            contentItems: [
              {
                type: 'inputText',
                text: JSON.stringify({ status: 'submitted', credentialName: 'deploy-token' })
              }
            ]
          })
        await dialog.getByRole('button', { name: 'Done' }).click()
      }
      await writeFile(join(userData, 'request-credential-use'), '')
      const useDialog = page.getByRole('dialog', { name: 'Agent requests to use a credential' })
      await expect(useDialog).toContainText('credential-request-server')
      await expect(useDialog).toContainText('Run the credential probe')
      await expect(useDialog).toContainText('deploy-token')
      await expect(useDialog).toContainText(
        via === 'Orca CLI' ? 'Environment variable DEPLOY_TOKEN' : 'Standard input'
      )
      await expect(useDialog).toContainText(probePath)
      await expect(readFile(join(userData, 'credential-used'))).rejects.toMatchObject({
        code: 'ENOENT'
      })
      await useDialog.getByRole('button', { name: 'Allow once' }).click()
      await expect(useDialog).toContainText('The program completed successfully.')
      expect(await readFile(join(userData, 'credential-used'), 'utf8')).toBe('used')
      const receipt = { status: 'succeeded', credentialName: 'deploy-token' }
      await expect
        .poll(() => readReceipt('fake-codex-use-receipt.json'))
        .toEqual(
          via === 'Orca CLI'
            ? receipt
            : {
                success: true,
                contentItems: [
                  {
                    type: 'inputText',
                    text: JSON.stringify(receipt)
                  }
                ]
              }
        )
      await useDialog.getByRole('button', { name: 'Done' }).click()
      await writeFile(join(userData, 'request-credential-view'), '')
      const view = page.getByRole('dialog', { name: 'View saved credential' })
      await expect(view).toContainText('credential-request-server')
      await expect(view).toContainText('deploy-token')
      await expect(view).not.toContainText('fake-key-for-e2e')
      if (result.outcome.kind !== 'structured') {
        throw new Error('Expected a structured chat')
      }
      const legacy = await callPairedRuntime<{ request: unknown }>(
        page,
        client.environmentId,
        'nativeChatSecret.pending',
        { sessionId: result.outcome.sessionId, acceptsUse: true }
      )
      expect(legacy.request).toBeNull()
      await view.getByRole('button', { name: 'Show credential' }).click()
      await expect(view.locator('pre')).toBeVisible()
      await expect(view).toContainText('fake-key-for-e2e')
      await expect
        .poll(() => readReceipt('view-receipt.json'))
        .toEqual(
          via === 'Orca CLI'
            ? receipt
            : {
                success: true,
                contentItems: [{ type: 'inputText', text: JSON.stringify(receipt) }]
              }
        )
      if (via === 'Codex tool') {
        await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      }
      await expect(view).toContainText('Credential hidden.', { timeout: 40_000 })
      await expect(view).not.toContainText('fake-key-for-e2e')
      await view.getByRole('button', { name: 'Close', exact: true }).click()
      await expect(view).toHaveCount(0)
      await expect(page.locator('body')).not.toContainText('fake-key-for-e2e')
      if (via === 'Codex tool') {
        await writeFile(join(userData, 'request-git-account'), '')
        await expect(dialog).toContainText('git.example.org · alice · Git password')
        await expect(dialog.getByLabel('Filename')).toHaveCount(0)
        await dialog.getByLabel('Secret value').fill('synthetic-account-password')
        await dialog.getByRole('button', { name: 'Upload secret' }).click()
        // The host can publish the viewer before the user closes the upload receipt.
        await expect(view).toContainText('git.example.org · alice · Git password')
        await expect(view).not.toContainText('synthetic-account-password')
        await view.getByRole('button', { name: 'Show credential' }).click()
        await expect(view.locator('pre')).toHaveText('synthetic-account-password')
        await expect
          .poll(() => readReceipt('account-view-receipt.json'))
          .toEqual({
            credentialName: expect.any(String),
            status: 'succeeded'
          })
      }
    } finally {
      await client.dispose()
    }
  })
}
