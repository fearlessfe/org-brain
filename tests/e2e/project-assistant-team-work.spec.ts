import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { z } from 'zod'
import type { Page } from '@stablyai/playwright-test'
import { expect } from '@stablyai/playwright-test'
import { assistantUiTest } from './desktop/electron-fixtures/project-assistant-ui-test'
import { createAssistantWorkspace } from './desktop/electron-fixtures/project-assistant-real-environment'
import {
  beginAssistantPlan,
  openAssistantAccount,
  openAssistantWorkspaceDetails,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'

const test = assistantUiTest('team-work')
test.use({ seedTestRepo: false })
test.skip(
  !process.env.PROJECT_ASSISTANT_TEST_DATABASE_URL,
  'Requires an isolated PostgreSQL test database'
)
const reviewer = '029b5f24-c3d5-4b5b-9cc8-c18be7b23f5e'
const title = 'Team delivery'
async function captureWindow(page: Page, path: string) {
  await page.evaluate(async () => {
    const transitions = document
      .getAnimations()
      .filter((animation) => Number.isFinite(animation.effect?.getComputedTiming().endTime))
    await Promise.allSettled(transitions.map((animation) => animation.finished))
  })
  const cdp = await page.context().newCDPSession(page)
  try {
    const screenshot = await cdp.send('Page.captureScreenshot', { format: 'png' })
    await writeFile(path, Buffer.from(screenshot.data, 'base64'))
  } finally {
    await cdp.detach()
  }
}
async function signIn(page: Page, name: string) {
  const account = page.getByRole('region', { name: 'Workspace account' })
  await account.getByLabel('Email', { exact: true }).fill(`${name}@example.test`)
  await account.getByLabel('Password', { exact: true }).fill('isolated-test-password')
  await account.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toBeVisible()
}
async function switchUser(page: Page, name: string) {
  await openAssistantAccount(page)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await signIn(page, name)
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toHaveText('Release team')
  await expect(page.getByRole('button', { name: 'General', exact: true })).toHaveAttribute(
    'aria-current',
    'page'
  )
}
async function openPlan(page: Page) {
  await selectAssistantSection(page, 'Plans')
  await page.getByRole('button', { name: title, exact: true }).click()
  return page.getByRole('tabpanel', { name: 'Plans', exact: true })
}
test('shares a room, dispatches work, accepts the delivery and resolves a peer rating', async ({
  electronApp
}, info) => {
  const page = await electronApp.firstWindow()
  await page.setViewportSize({ width: 1280, height: 800 })
  page.setDefaultTimeout(15_000)
  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  await signIn(page, 'question')
  await createAssistantWorkspace(page, 'Release team')
  await openAssistantWorkspaceDetails(page)
  const sharing = page
    .locator('details')
    .filter({ has: page.locator('summary', { hasText: 'Share this room' }) })
  await sharing.locator('summary').click()
  for (const subject of ['executor@example.test', reviewer]) {
    await sharing.getByLabel('Email or account ID', { exact: true }).fill(subject)
    await sharing.getByRole('button', { name: 'Add member' }).click()
    await expect(sharing.getByRole('status')).toHaveText('Member added.')
  }
  await switchUser(page, 'executor')
  await beginAssistantPlan(page)
  await page.getByLabel('Plan title', { exact: true }).fill(title)
  await page.getByLabel('Plan request', { exact: true }).fill('Keep approval history after a retry')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await openPlan(page)
  await switchUser(page, 'question')
  const tab = await openPlan(page)
  await tab.locator('summary', { hasText: 'Plan members and roles' }).click()
  for (const [role, subject] of [
    ['Task executor', 'executor@example.test'],
    ['Acceptance reviewer', 'reviewer@example.test']
  ]) {
    await tab.getByRole('combobox', { name: role, exact: true }).click()
    await page.getByRole('option', { name: subject, exact: true }).click()
  }
  await tab.getByRole('button', { name: 'Save assignments' }).click()
  await expect(
    tab.getByText('Task executor · executor@example.test', { exact: true })
  ).toBeVisible()
  await tab.getByLabel('Reason', { exact: true }).fill('Approved for delivery')
  await tab.getByLabel('Acceptance criteria (one per line)').fill('History survives retry')
  await tab.getByRole('button', { name: 'Approve plan', exact: true }).click()
  await tab.getByRole('button', { name: 'Create task' }).click()
  const pairing = electronApp.evaluate(
    ({ ipcMain }) =>
      new Promise<string>((resolve) => {
        ipcMain.removeHandler('clipboard:writeText')
        // Keep the fixture credential inside this test instead of replacing the desktop clipboard.
        ipcMain.handleOnce('clipboard:writeText', (_event, value: string) => resolve(value))
      })
  )
  await tab.locator('summary', { hasText: 'Execution hosts' }).click()
  await tab.getByLabel('Host name').fill('Test runner')
  await tab.getByRole('button', { name: 'Copy new host pairing' }).click()
  const { endpoint, token } = z
    .object({ endpoint: z.string().url(), token: z.string() })
    .parse(JSON.parse(await pairing))
  expect(new URL(endpoint).hostname).toBe('127.0.0.1')
  const workerId = randomUUID()
  const host = async (action: Record<string, unknown>) => {
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...action, workerId })
    })
    expect(response.status).toBe(200)
    return response.json()
  }
  const capabilities = { agents: ['codex', 'kimi'], checkedAt: new Date().toISOString() }
  await host({ kind: 'poll', capabilities })
  await switchUser(page, 'executor')
  await openPlan(page)
  await tab.getByRole('button', { name: 'Start work' }).click()
  await tab.getByRole('button', { name: 'Dispatch task', exact: true }).click()
  const dispatch = page.getByRole('dialog', { name: 'Dispatch task' })
  await dispatch.getByRole('combobox', { name: 'Agent', exact: true }).click()
  await expect(page.getByRole('option', { name: 'Claude Code' })).toHaveCount(0)
  await page.getByRole('option', { name: 'Kimi Code' }).click()
  await expect(page.getByRole('listbox')).toHaveCount(0)
  await captureWindow(page, info.outputPath('dispatch.png'))
  await dispatch.getByRole('button', { name: 'Dispatch task', exact: true }).click()
  const runs = tab.getByRole('region', { name: 'Execution runs' })
  await expect(runs.getByText('Kimi Code · Test runner · Queued')).toBeVisible()
  const { job } = z
    .object({ job: z.object({ runId: z.string(), agent: z.literal('kimi') }) })
    .parse(await host({ kind: 'poll', capabilities }))
  await host({ kind: 'observe', runId: job.runId, verdict: 'live' })
  await runs.getByRole('button', { name: 'Refresh runs' }).click()
  await expect(runs.getByText('Kimi Code · Test runner · Running')).toBeVisible()
  await host({
    kind: 'complete',
    runId: job.runId,
    artifact: 'fixture-output.md',
    evidence: 'Retry test passed'
  })
  await runs.getByRole('button', { name: 'Refresh runs' }).click()
  await expect(runs.getByText('Deliverable · fixture-output.md')).toBeVisible()
  await switchUser(page, 'reviewer')
  await openPlan(page)
  await tab.getByRole('button', { name: 'Review delivery' }).click()
  const acceptance = page.getByRole('dialog', { name: 'Review delivery' })
  await expect(acceptance).toContainText('fixture-output.md')
  await acceptance.getByRole('checkbox', { name: 'Passed' }).check()
  await acceptance.getByLabel('Finding for this criterion').fill('Verified history after retry')
  await captureWindow(page, info.outputPath('acceptance.png'))
  await acceptance.getByRole('button', { name: 'Accept delivery' }).click()
  await expect(tab.getByText(/Accepted · v1/)).toBeVisible()
  await switchUser(page, 'question')
  await openPlan(page)
  await tab.locator('summary', { hasText: 'Evaluate a contribution' }).click()
  await tab.getByRole('combobox', { name: 'Contribution evidence' }).click()
  await expect(page.getByRole('option', { name: /Submit deliverable/i })).toHaveCount(0)
  await page.getByRole('option', { name: /Keep approval history/ }).click()
  await tab.getByLabel('Reason for this rating').fill('Raised the recovery requirement')
  await tab.getByRole('button', { name: 'Publish rating' }).click()
  await expect(tab.getByText('Raised the recovery requirement')).toBeVisible()
  await switchUser(page, 'executor')
  await openPlan(page)
  await tab.locator('summary', { hasText: 'Dispute this rating' }).click()
  await tab
    .getByLabel('Reason for the decision')
    .fill('The acceptance finding confirms the requirement')
  await tab.getByRole('button', { name: 'Submit dispute' }).click()
  await expect(tab.getByText(/Peer review · .* · v1 · Disputed/)).toBeVisible()
  await switchUser(page, 'reviewer')
  await openPlan(page)
  await tab.locator('summary', { hasText: 'Review this dispute' }).click()
  await tab.getByRole('combobox', { name: 'Rating', exact: true }).click()
  await page.getByRole('option', { name: 'Meets expectations' }).click()
  await tab.getByLabel('Reason for the decision').fill('Confirmed in the accepted delivery')
  await tab.getByRole('button', { name: 'Record resolution' }).click()
  await tab.getByRole('button', { name: 'Review history' }).click()
  await expect(
    tab.getByText('Insufficient evidence · The acceptance finding confirms the requirement', {
      exact: true
    })
  ).toBeVisible()
  await tab.locator('summary', { hasText: 'Project contribution summary' }).click()
  await expect(
    tab.getByText(/Decision making · Peer review · Meets expectations × 1/)
  ).toBeVisible()
  await captureWindow(page, info.outputPath('team-review.png'))
  await switchUser(page, 'question')
  await openPlan(page)
  await tab.locator('summary', { hasText: 'Plan members and roles' }).click()
  const reviewerMember = tab
    .getByRole('listitem')
    .filter({ has: page.getByText('reviewer@example.test', { exact: true }) })
  await reviewerMember.getByRole('button', { name: 'Revoke project access' }).click()
  await expect(reviewerMember).toHaveCount(0)
  await openAssistantAccount(page)
  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await signIn(page, 'reviewer')
  await expect(page.getByText('Create a workspace to start a conversation.')).toBeVisible()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((w) => w.isVisible())
    )
  ).toBe(false)
})
