import {
  openAssistantAccount,
  openAssistantWorkspaceDetails,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import { createRestartSession } from './desktop/electron-fixtures/orca-restart'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(
  !realAssistantEnabled || !process.env.PROJECT_ASSISTANT_REALTIME_URL,
  'Requires real project assistant services with private Realtime configured'
)

test('synchronizes context and archive changes between real clients, then clears signed-out data', async ({
  orcaPage: page,
  electronApp
}, info) => {
  await signInToProjectAssistant(page)
  const name = `Desktop realtime ${randomUUID().slice(0, 8)}`
  await createAssistantWorkspace(page, name)
  await selectAssistantSection(page, 'Context')
  const context = page.getByRole('region', { name: 'Context', exact: true })
  const second = createRestartSession(info, realAssistantEnvironment)
  const companion = await second.launch()
  try {
    await signInToProjectAssistant(companion.page)
    await companion.page.getByRole('button', { name, exact: true }).click()
    await selectAssistantSection(companion.page, 'Context')
    const otherContext = companion.page.getByRole('region', {
      name: 'Context',
      exact: true
    })
    for (const version of [1, 2, 3]) {
      const text = `两个真实客户端同步的背景，第 ${version} 版。`
      await context
        .getByRole('button', { name: version === 1 ? 'Add context' : 'Edit', exact: true })
        .click()
      await context.getByLabel('Context text').fill(text)
      await context.getByRole('button', { name: 'Save context', exact: true }).click()
      await expect(context.getByText(`Context version ${version}`, { exact: true })).toBeVisible()
      await expect(otherContext.getByText(text, { exact: true })).toBeVisible({ timeout: 8_000 })
      await expect(
        otherContext.getByText(`Context version ${version}`, { exact: true })
      ).toBeVisible()
    }
    await openAssistantWorkspaceDetails(page)
    await page.getByRole('button', { name: 'Archive workspace', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Restore workspace', exact: true })).toBeVisible()
    await expect(otherContext.getByRole('button', { name: 'Add context' })).toBeDisabled({
      timeout: 8_000
    })
    await openAssistantWorkspaceDetails(page)
    await page.getByRole('button', { name: 'Restore workspace', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Archive workspace', exact: true })).toBeVisible()
    await expect(otherContext.getByRole('button', { name: 'Add context' })).toBeEnabled({
      timeout: 8_000
    })
    await companion.page.screenshot({
      path: info.outputPath('realtime-context.png'),
      animations: 'disabled'
    })
    await openAssistantAccount(companion.page)
    await companion.page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await expect(
      companion.page.getByRole('button', { name: 'Open account settings' })
    ).toBeVisible()
    await expect(otherContext).toBeHidden()
    await context.getByRole('button', { name: 'Edit', exact: true }).click()
    await context.getByLabel('Context text').fill('退出后的客户端不得显示这条新背景。')
    await context.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(context.getByText('Context version 4', { exact: true })).toBeVisible()
    await expect(companion.page.getByText('退出后的客户端不得显示这条新背景。')).toBeHidden()
    for (const app of [electronApp, companion.app]) {
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some((window) => window.isVisible())
        )
      ).toBe(false)
    }
  } finally {
    await second.dispose(companion.app)
  }
})
