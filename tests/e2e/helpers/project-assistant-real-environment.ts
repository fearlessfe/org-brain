import { expect, type Page } from '@stablyai/playwright-test'

export const realAssistantEnabled = process.env.ORCA_REAL_PROJECT_ASSISTANT_UI === '1'
export const realAssistantAccount = {
  email: process.env.PROJECT_ASSISTANT_E2E_EMAIL ?? '',
  password: process.env.PROJECT_ASSISTANT_E2E_PASSWORD ?? ''
}
export const realAssistantEnvironment = Object.fromEntries(
  [
    'PROJECT_ASSISTANT_API_URL',
    'PROJECT_ASSISTANT_AUTH_URL',
    'PROJECT_ASSISTANT_AUTH_ANON_KEY',
    'PROJECT_ASSISTANT_AUTH_CALLBACK_URL',
    'PROJECT_ASSISTANT_ALLOW_DEVELOPMENT_LOOPBACK'
  ]
    .concat(process.env.PROJECT_ASSISTANT_REALTIME_URL ? ['PROJECT_ASSISTANT_REALTIME_URL'] : [])
    .map((key) => [key, process.env[key] ?? ''])
)

export async function signInToProjectAssistant(page: Page) {
  page.setDefaultTimeout(20_000)
  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  const account = page.getByRole('region', { name: 'Workspace account' })
  await account.getByLabel('Email', { exact: true }).fill(realAssistantAccount.email)
  await account.getByLabel('Password', { exact: true }).fill(realAssistantAccount.password)
  await account.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'New workspace', exact: true })).toBeVisible()
}

export async function createAssistantWorkspace(page: Page, name: string) {
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.getByLabel('Workspace name', { exact: true }).fill(name)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByLabel('Workspace name', { exact: true })).toHaveCount(0)
  await expect(
    page.getByRole('complementary', { name: 'Workspaces', exact: true }).getByRole('combobox')
  ).toHaveText(name)
}

export async function openAssistantWorkspace(page: Page, name: string) {
  const projects = page.getByRole('complementary', { name: 'Workspaces', exact: true })
  const picker = projects.getByRole('combobox')
  for (let index = 0; index < 20; index++) {
    await picker.click()
    const option = page.getByRole('option', { name, exact: true })
    if (await option.count()) {
      await option.click()
      break
    }
    await page.keyboard.press('Escape')
    const more = projects.getByRole('button', { name: 'Load more', exact: true })
    if (!(await more.count())) {
      throw new Error(`Workspace not found: ${name}`)
    }
    await more.click()
  }
  await expect(
    page.getByRole('complementary', { name: 'Workspaces', exact: true }).getByRole('combobox')
  ).toHaveText(name)
}
