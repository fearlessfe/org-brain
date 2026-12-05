import { selectAssistantSection } from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import { launchAssistantThroughNetworkProxy } from './desktop/electron-fixtures/project-assistant-network'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(
  !realAssistantEnabled || !realAssistantEnvironment.PROJECT_ASSISTANT_REALTIME_URL,
  'Requires real development services with private Realtime'
)

for (const mode of ['reset', 'silent'] as const) {
  test(`preserves a context draft and catches up after a ${mode} network outage`, async ({
    orcaPage: other,
    electronApp
  }, info) => {
    // The fault proxy can leave requests hanging until the HTTP deadline and all notification retries expire.
    test.setTimeout(300_000)
    const client = await launchAssistantThroughNetworkProxy(info)
    try {
      const page = client.page
      await signInToProjectAssistant(page)
      const name = `Desktop network ${mode} ${randomUUID().slice(0, 8)}`
      await createAssistantWorkspace(page, name)
      await selectAssistantSection(page, 'Context')
      const context = page.getByRole('region', { name: 'Context', exact: true })
      await context.getByRole('button', { name: 'Add context', exact: true }).click()
      await context.getByLabel('Context text').fill('网络验证的初始背景。')
      await context.getByRole('button', { name: 'Save context', exact: true }).click()
      await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
      await signInToProjectAssistant(other)
      await other.getByRole('button', { name, exact: true }).click()
      await selectAssistantSection(other, 'Context')
      const remote = other.getByRole('region', { name: 'Context', exact: true })
      await expect(remote.getByText('网络验证的初始背景。', { exact: true })).toBeVisible()

      const draft = '连接中断时保留的人工草稿。'
      await context.getByRole('button', { name: 'Edit', exact: true }).click()
      await context.getByLabel('Context text').fill(draft)
      client.api.cut(mode)
      client.realtime.cut(mode)
      await context.getByRole('button', { name: 'Save context', exact: true }).click()
      await expect(page.getByRole('alert').first()).toBeVisible({ timeout: 60_000 })
      await expect(context.getByRole('button', { name: 'Save context', exact: true })).toBeEnabled()
      await expect(context.getByLabel('Context text')).toHaveValue(draft)
      await expect(remote.getByText('Context version 1', { exact: true })).toBeVisible()

      const committed = '连接中断期间另一客户端提交的背景。'
      await remote.getByRole('button', { name: 'Edit', exact: true }).click()
      await remote.getByLabel('Context text').fill(committed)
      await remote.getByRole('button', { name: 'Save context', exact: true }).click()
      await expect(remote.getByText('Context version 2', { exact: true })).toBeVisible()
      await expect(context.getByText(committed, { exact: true })).toBeHidden()
      const reconnect = page.getByRole('button', {
        name: 'Refresh and reconnect updates',
        exact: true
      })
      await expect(reconnect).toBeVisible({ timeout: 180_000 })
      await page.screenshot({ path: info.outputPath(`network-${mode}-offline.png`) })
      client.api.restore()
      client.realtime.restore()
      await reconnect.click()
      await expect(context.getByText('Context version 2', { exact: true })).toBeVisible()
      await expect(context.getByText(committed, { exact: true })).toBeVisible()
      await expect(context.getByLabel('Context text')).toHaveValue(draft)
      await context.getByRole('button', { name: 'Save context', exact: true }).click()
      await expect(page.getByRole('alert')).toContainText('This content changed in another window')
      await context
        .getByRole('button', { name: 'I reviewed the latest version; use it as the base' })
        .click()
      await context.getByRole('button', { name: 'Save context', exact: true }).click()
      await expect(context.getByText('Context version 3', { exact: true })).toBeVisible()
      await expect(remote.getByText(draft, { exact: true })).toBeVisible({ timeout: 8_000 })
      await expect(remote.getByText('Context version 3', { exact: true })).toBeVisible()
      await page.screenshot({ path: info.outputPath(`network-${mode}-recovered.png`) })
      for (const app of [client.app, electronApp]) {
        expect(
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some((window) => window.isVisible())
          )
        ).toBe(false)
      }
    } finally {
      await client.dispose()
    }
  })
}
