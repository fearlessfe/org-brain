import { expect, type Page } from '@stablyai/playwright-test'

export async function openWorkspaceSignIn(page: Page) {
  await page.getByRole('button', { name: 'Open account settings', exact: true }).click()
  return page
    .locator('[data-settings-section="orca-account"]')
    .getByRole('region', { name: 'Workspace account' })
}

export async function openAssistantWorkspaceDetails(page: Page) {
  const details = page.getByRole('button', { name: 'Workspace details', exact: true })
  await expect(details).toBeVisible()
  if ((await details.getAttribute('aria-expanded')) !== 'true') {
    await details.click()
  }
}

export async function selectAssistantSection(page: Page, name: string) {
  await openAssistantWorkspaceDetails(page)
  await page.getByRole('tab', { name, exact: true }).click()
}

export async function beginAssistantPlan(page: Page) {
  await page.getByRole('button', { name: 'Message actions', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Generate a plan', exact: true }).click()
}

export async function openAssistantAccount(page: Page) {
  const account = page.getByRole('button', { name: 'Account', exact: true })
  await expect(account).toBeVisible()
  if ((await account.getAttribute('aria-expanded')) !== 'true') {
    await account.click()
  }
}
