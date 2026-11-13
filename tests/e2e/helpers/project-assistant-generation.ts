import { expect, type Page, type TestInfo } from '@stablyai/playwright-test'

export async function waitForProjectAssistantAnswer(page: Page, info: TestInfo, index: number) {
  const answer = page
    .getByRole('log', { name: 'Messages', exact: true })
    .getByRole('article')
    .filter({ has: page.getByText('Assistant', { exact: true }) })
    .nth(index)
  const retry = page.getByRole('button', { name: 'Retry generation', exact: true })
  await expect(answer.or(retry)).toBeVisible({ timeout: 300_000 })
  if (await retry.isVisible()) {
    await page.screenshot({ path: info.outputPath(`generation-${index}-before-retry.png`) })
    info.annotations.push({
      type: 'model-retry',
      description: `Answer ${index + 1} required an explicit user retry.`
    })
    console.log(`Workspaces answer ${index + 1}: failed; exercising one explicit retry.`)
    await retry.click()
  }
  await expect(answer).toBeVisible({ timeout: 300_000 })
  await expect(answer).not.toContainText('"messageId"')
  await expect(
    page
      .getByRole('log', { name: 'Messages', exact: true })
      .getByRole('article')
      .filter({ has: page.getByText('You', { exact: true }) })
  ).toHaveCount(index + 1)
}
