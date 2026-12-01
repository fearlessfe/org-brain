import { writeFile } from 'node:fs/promises'
import { expect } from '@stablyai/playwright-test'
import { assistantUiTest } from './desktop/electron-fixtures/project-assistant-ui-test'
import { createAssistantWorkspace } from './desktop/electron-fixtures/project-assistant-real-environment'
import {
  beginAssistantPlan,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'
const test = assistantUiTest('plan-work')
test.use({ seedTestRepo: false })
test.skip(
  !process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL,
  'Requires an isolated PostgreSQL test database'
)
test('reviews the discussion and accepts a revised manual delivery', async ({
  electronApp
}, info) => {
  const page = await electronApp.firstWindow()
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  const account = page.getByRole('region', { name: 'Workspace account' })
  await account.getByLabel('Email', { exact: true }).fill('question@example.test')
  await account.getByLabel('Password', { exact: true }).fill('isolated-test-password')
  await account.getByRole('button', { name: 'Sign in', exact: true }).click()
  await createAssistantWorkspace(page, 'Delivery review')
  await beginAssistantPlan(page)
  const title = 'Expiry checks'
  await page.getByLabel('Plan title', { exact: true }).fill(title)
  await page.getByLabel('Plan request', { exact: true }).fill('Reject expired codes')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await selectAssistantSection(page, 'Plans')
  await page.getByRole('button', { name: title, exact: true }).click()
  const tab = page.getByRole('tabpanel', { name: 'Plans', exact: true })
  await tab.getByLabel('Reason', { exact: true }).first().fill('Waiting for provider')
  await tab.getByRole('button', { name: 'Defer plan', exact: true }).click()
  await expect(tab.getByText('Waiting for provider', { exact: true })).toBeVisible()
  await tab.locator('summary').filter({ hasText: 'Evaluate a contribution' }).click()
  await tab.getByRole('combobox', { name: 'Contribution evidence' }).click()
  await page.getByRole('option', { name: /Reject expired codes/ }).click()
  await tab.getByRole('combobox', { name: 'Rating' }).click()
  await page.getByRole('option', { name: 'Meets expectations', exact: true }).click()
  await tab.getByLabel('Reason for this rating', { exact: true }).fill('Identified expiry risk')
  await tab.getByRole('button', { name: 'Publish rating', exact: true }).click()
  await tab.getByRole('button', { name: 'View source message' }).click()
  await expect(page.getByRole('dialog')).toContainText('Reject expired codes')
  await page.keyboard.press('Escape')
  await tab.locator('summary').filter({ hasText: 'Evaluate a contribution' }).click()
  await tab.getByLabel('Reason', { exact: true }).first().fill('Provider ready')
  await tab.getByLabel('Acceptance criteria (one per line)').fill('Expired codes rejected')
  await tab.getByRole('button', { name: 'Approve plan', exact: true }).click()
  await tab.getByRole('button', { name: 'Create task', exact: true }).click()
  for (const approved of [false, true]) {
    await tab.getByRole('button', { name: 'Start work', exact: true }).click()
    const copy = tab.getByRole('button', { name: 'Copy agent connection' })
    await electronApp.evaluate(({ ipcMain }, clipboardAvailable) => {
      ipcMain.removeHandler('clipboard:writeText')
      ipcMain.handle('clipboard:writeText', async (_event, value: string) => {
        const { endpoint, token } = JSON.parse(value)
        if (new URL(endpoint).hostname !== '127.0.0.1') {
          throw new Error('Expected isolated backend')
        }
        const response = await fetch(endpoint, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 1,
            method: 'tools/call',
            params: { name: 'get_task_context', arguments: {} }
          })
        })
        if (!response.ok) {
          throw new Error('Task context unavailable')
        }
        const body = await response.json()
        if (!JSON.parse(body.result.content[0].text).criteria.includes('Expired codes rejected')) {
          throw new Error('Wrong execution criteria')
        }
        if (!clipboardAvailable) {
          throw new Error('Clipboard unavailable')
        }
      })
    }, approved)
    await copy.click()
    if (approved) {
      await expect(tab.getByRole('status').filter({ hasText: 'Connection copied' })).toBeVisible()
    } else {
      const manual = tab.getByRole('textbox', { name: /Copy these connection details manually/ })
      await expect(manual).toBeVisible()
      await expect(tab.getByText(/Connection copied/)).toHaveCount(0)
      await tab.getByRole('button', { name: 'Hide connection details' }).click()
      await expect(manual).toHaveCount(0)
    }
    await tab
      .getByLabel('Deliverable or link')
      .fill(approved ? 'https://example.test/releases/v2/report' : 'v1')
    await tab
      .getByLabel('Verification evidence')
      .fill(approved ? 'Expiry regression test' : 'Happy path test')
    await tab.getByRole('button', { name: 'Submit deliverable' }).click()
    await tab.getByRole('button', { name: 'Review delivery' }).click()
    const acceptance = page.getByRole('dialog', { name: 'Review delivery' })
    await expect(acceptance).toContainText(approved ? 'Expiry regression test' : 'Happy path test')
    if (approved) {
      await expect(
        acceptance.getByRole('link', { name: 'https://example.test/releases/v2/report' })
      ).toHaveAttribute('href', 'https://example.test/releases/v2/report')
      await acceptance.getByRole('checkbox', { name: 'Passed' }).check()
    }
    await acceptance
      .getByLabel('Finding for this criterion')
      .fill(approved ? 'Expiry enforced' : 'Expired code accepted')
    await acceptance
      .getByRole('button', { name: approved ? 'Accept delivery' : 'Request rework' })
      .click()
  }
  await expect(tab.getByText(/Accepted · v1/)).toBeVisible()
  await expect(tab.getByText('Expired code accepted', { exact: false })).toBeVisible()
  const drafts = tab.getByRole('group', { name: 'Suggested contribution reviews' })
  const delivery = drafts.getByRole('checkbox', { name: /Delivery/ })
  await delivery.check()
  const row = delivery.locator('../..')
  await row.getByRole('combobox').click()
  await page.getByRole('option', { name: 'Meets expectations' }).click()
  await expect(row.getByRole('combobox')).toHaveAttribute('aria-expanded', 'false')
  const capture = await page.context().newCDPSession(page)
  const draftShot = await capture.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(info.outputPath('contribution-drafts.png'), Buffer.from(draftShot.data, 'base64'))
  await capture.detach()
  await drafts.getByRole('button', { name: 'Publish selected reviews (1)' }).click()
  await expect(delivery).toHaveCount(0)
  await expect(drafts.getByRole('checkbox')).not.toBeChecked()
  const review = tab
    .getByRole('listitem')
    .filter({ has: page.getByText('Expiry regression test', { exact: true }) })
    .filter({ hasText: 'Self-assessment' })
  await expect(review).toContainText('Meets expectations')
  await review.getByRole('button', { name: /Activity #/ }).click()
  const cdp = await page.context().newCDPSession(page)
  const shot = await cdp.send('Page.captureScreenshot', { format: 'png' })
  await writeFile(info.outputPath('manual-delivery.png'), Buffer.from(shot.data, 'base64'))
  await cdp.detach()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isVisible())
    )
  ).toBe(false)
})
