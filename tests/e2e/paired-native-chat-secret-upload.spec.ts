import { z } from 'zod'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { toWebTerminalSurfaceTabId } from '../../src/shared/workspace-layout/terminal-surface-id'
import { showActivePaneAsNativeChat } from './agents/session-fixtures/native-chat-view'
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
import { waitForActivePanePtyId } from './terminal/input/terminal'

test('uploads a pasted secret through a paired chat without adding it to the draft', async ({
  electronApp,
  orcaPage
}, testInfo) => {
  const hostUserData = await electronApp.evaluate(({ app }) => app.getPath('userData'))
  const worktreeId = await waitForActiveWorktree(orcaPage)
  const offer = await createRuntimeDesktopPairingOffer(orcaPage)
  const client = await launchPairedElectronClient(offer, testInfo, 'secret-upload-server')
  const { page } = client
  try {
    await waitForPairedClientWorktree(page, worktreeId)
    const created = await callPairedRuntime(
      page,
      client.environmentId,
      'session.tabs.createTerminal',
      { worktree: `id:${worktreeId}`, activate: false, select: false, navigation: 'caller' }
    )
    await page.evaluate((id) => window.__store?.getState().setActiveWorktree(id), worktreeId)
    const { tab } = z.object({ tab: z.object({ parentTabId: z.string() }) }).parse(created)
    const tabId = toWebTerminalSurfaceTabId(tab.parentTabId)
    await page.locator(`[data-testid="sortable-tab"][data-tab-id="${tabId}"]`).click()
    await waitForActivePanePtyId(page, 30_000)
    await showActivePaneAsNativeChat(page, 'codex', 'Codex')

    const composer = page.getByRole('textbox', {
      name: 'Ask anything, @ to mention files, / for commands'
    })
    await composer.fill('A draft that stays in chat')
    const trigger = page.getByRole('button', { name: 'Upload secret' })
    const dialog = page.getByRole('dialog', { name: 'Upload secret' })
    await trigger.click()
    await expect(dialog).toContainText('secret-upload-server')
    const filename = 'deploy-test.pem'
    const sample = 'test-only-secret\r\nsecond line\r\n'
    await dialog.getByLabel('Filename').fill(filename)
    const input = dialog.getByLabel('Secret value')
    await expect(input).toHaveAttribute('type', 'password')
    await input.evaluate((element, value) => {
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', value)
      element.dispatchEvent(
        new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true })
      )
    }, sample)
    await expect(dialog.getByText('Multi-line secret pasted')).toBeVisible()
    await expect(input).toHaveValue('')
    await page.screenshot({
      animations: 'disabled',
      path: testInfo.outputPath('secret-upload-dialog.png')
    })
    await dialog.getByRole('button', { name: 'Upload secret' }).click()
    await expect(dialog.getByText('Saved on the server')).toBeVisible()
    const directory = join(hostUserData, 'chat-secrets')
    const path = join(directory, filename)
    expect(await readFile(path, 'utf8')).toBe(sample)
    if (process.platform !== 'win32') {
      expect((await stat(path)).mode & 0o777).toBe(0o600)
    }
    expect(await readdir(directory)).toEqual([filename])
    await dialog.getByRole('button', { name: 'Done' }).click()
    await expect(composer).toHaveText('A draft that stays in chat')
    await expect(page.getByText('test-only-secret', { exact: false })).toHaveCount(0)

    await trigger.click()
    await dialog.getByLabel('Filename').fill(filename)
    await input.fill('test-only-replacement')
    await dialog.getByRole('button', { name: 'Upload secret' }).click()
    await expect(dialog.getByRole('alert')).toContainText('That filename already exists')
    await expect(input).toHaveValue('')
    expect(await readFile(path, 'utf8')).toBe(sample)

    const refused = await callPairedRuntime(page, client.environmentId, 'nativeChatSecret.upload', {
      expectedRuntimeId: 'previous-runtime',
      filename: 'stale.pem',
      value: sample
    })
    expect(refused).toEqual({ kind: 'host-changed' })
    expect(await readdir(directory)).toEqual([filename])
  } finally {
    await client.dispose()
  }
})
