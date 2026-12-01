import { openWorkspaceSignIn } from './desktop/electron-fixtures/project-assistant-navigation'
import { writeFile } from 'node:fs/promises'
import { expect } from '@stablyai/playwright-test'
import { assistantUiTest } from './desktop/electron-fixtures/project-assistant-ui-test'
import { createAssistantWorkspace } from './desktop/electron-fixtures/project-assistant-real-environment'

const test = assistantUiTest('ask-user')
test.use({ seedTestRepo: false })
test.skip(
  !process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL,
  'Requires an isolated PostgreSQL test database'
)
test('answers an agent question and retains the answer after switching rooms', async ({
  orcaPage: page,
  electronApp
}, info) => {
  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  const account = await openWorkspaceSignIn(page)
  await account.getByLabel('Email', { exact: true }).fill('question@example.test')
  await account.getByLabel('Password', { exact: true }).fill('isolated-test-password')
  await account.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch workspace', exact: true })).toBeVisible()
  await createAssistantWorkspace(page, 'Ask user acceptance')
  const conversation = page.getByRole('region', { name: 'Conversation', exact: true })
  await conversation.getByLabel('Message', { exact: true }).fill('Ask me which platform to build.')
  await conversation.getByRole('button', { name: 'Send', exact: true }).click()
  const question = conversation.getByRole('region', { name: 'Agent question', exact: true })
  await expect(question).toBeVisible({ timeout: 20_000 })
  await expect(question.getByRole('button', { name: 'Send answer', exact: true })).toBeDisabled()
  await question.getByRole('radio', { name: 'Web', exact: true }).check()
  await question.getByLabel('Your answer', { exact: true }).fill('Use a mobile first layout.')
  for (const width of [375, 1000]) {
    await page.setViewportSize({ width, height: 900 })
    expect(await question.evaluate((node) => node.scrollWidth <= node.clientWidth)).toBe(true)
  }
  const cdp = await page.context().newCDPSession(page)
  const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(info.outputPath('ask-user.png'), Buffer.from(screenshot.data, 'base64'))
  await cdp.detach()
  await question.getByRole('button', { name: 'Send answer', exact: true }).click()
  await expect(question).toHaveCount(0)
  const history = conversation.getByRole('log')
  await expect(history.getByText('Use a mobile first layout.', { exact: false })).toBeVisible({
    timeout: 20_000
  })
  const rooms = page.getByRole('navigation', { name: 'Conversations' })
  await rooms.getByRole('button', { name: 'Cloud agent', exact: true }).click()
  await rooms.getByRole('button', { name: 'General', exact: true }).click()
  await expect(history.getByText('Use a mobile first layout.', { exact: false })).toBeVisible()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
})
