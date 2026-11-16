import { spawnProcess } from '@orca/process-host'
import { createInterface } from 'node:readline'
import { resolve } from 'node:path'
import { z } from 'zod'
import { once } from 'node:events'
import { writeFile } from 'node:fs/promises'
import { test as base, expect } from './helpers/orca-app'
import { createAssistantWorkspace } from './helpers/project-assistant-real-environment'

const test = base.extend({
  // oxlint-disable-next-line no-empty-pattern -- The fixture owns an isolated backend process.
  orcaAppExtraEnv: async ({}, provide) => {
    const child = spawnProcess({
      program: process.execPath,
      args: [
        '--import',
        'tsx',
        resolve('cloud/apps/project-assistant/test-support/user-request-ui-server.ts')
      ],
      cwd: process.cwd(),
      env: process.env,
      stdio: 'pipe'
    })
    const lines = createInterface({ input: child.stdout })
    let errors = ''
    child.stderr.on('data', (chunk) => {
      errors = (errors + String(chunk)).slice(-16_000)
    })
    try {
      const [line] = await Promise.race([
        once(lines, 'line', { signal: AbortSignal.timeout(20_000) }),
        once(child, 'exit').then(() => {
          throw new Error(`Question backend exited: ${errors}`)
        })
      ])
      await provide(z.record(z.string(), z.string()).parse(JSON.parse(line)))
    } finally {
      lines.close()
      child.stdin.end()
      if (child.exitCode === null) {
        await once(child, 'exit')
      }
    }
  }
})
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
  const account = page.getByRole('region', { name: 'Workspace account' })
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
