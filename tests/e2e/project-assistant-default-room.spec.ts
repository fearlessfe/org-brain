import { randomUUID } from 'node:crypto'
import { test, expect } from './helpers/orca-app'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './helpers/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(!realAssistantEnabled, 'Requires an isolated Auth and project assistant backend')

test('opens the workspace agent and keeps General available after creating a workspace', async ({
  orcaPage: page,
  electronApp
}, info) => {
  await signInToProjectAssistant(page)
  await createAssistantWorkspace(page, `Default room ${randomUUID().slice(0, 8)}`)
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true })
  const rooms = page.getByRole('navigation', { name: 'Rooms' }).getByRole('button')
  await expect(rooms).toHaveCount(1)
  await expect(rooms.first()).toHaveText('General')
  const agent = page
    .getByRole('navigation', { name: 'Cloud agent', exact: true })
    .getByRole('button')
  await expect(agent).toHaveAttribute('aria-current', 'page')
  await expect(
    conversation.getByRole('heading', { name: 'Cloud agent', exact: true })
  ).toBeVisible()
  await expect(conversation.getByLabel('Message', { exact: true })).toBeEnabled()
  await conversation
    .getByLabel('Message', { exact: true })
    .fill('Help me organize this workspace context.')
  await conversation.getByRole('button', { name: 'Send', exact: true }).click()
  await expect(conversation.getByRole('log').locator('article')).toHaveCount(2, {
    timeout: 120_000
  })
  await rooms.first().click()
  await expect(rooms.first()).toHaveAttribute('aria-current', 'page')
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
