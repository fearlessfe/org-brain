import { randomUUID } from 'node:crypto'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(!realAssistantEnabled, 'Requires an isolated Auth and project assistant backend')

test('opens General and keeps the workspace agent available after creating a workspace', async ({
  orcaPage: page,
  electronApp
}, info) => {
  await signInToProjectAssistant(page)
  await createAssistantWorkspace(page, `Default room ${randomUUID().slice(0, 8)}`)
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true })
  const rooms = page.getByRole('navigation', { name: 'Conversations' })
  const general = rooms.getByRole('button', { name: 'General', exact: true })
  const agent = rooms.getByRole('button', { name: 'Cloud agent', exact: true })
  await expect(general).toHaveAttribute('aria-current', 'page')
  await agent.click()
  await expect(agent).toHaveAttribute('aria-current', 'page')
  await expect(conversation.getByLabel('Message', { exact: true })).toBeEnabled()
  await conversation
    .getByLabel('Message', { exact: true })
    .fill('Help me organize this workspace context.')
  await conversation.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(conversation.getByRole('log').locator('article')).toHaveCount(2, {
    timeout: 120_000
  })
  await general.click()
  await expect(general).toHaveAttribute('aria-current', 'page')
  await expect(conversation.getByRole('log').locator('article')).toHaveCount(0)
  await agent.click()
  await expect(conversation.getByRole('log').locator('article')).toHaveCount(2)
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
  await page.screenshot({ path: info.outputPath('default-general-room.png') })
})
