import { openWorkspaceSignIn } from './project-assistant-navigation'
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
  const account = await openWorkspaceSignIn(page)
  await account.getByLabel('Email', { exact: true }).fill(realAssistantAccount.email)
  await account.getByLabel('Password', { exact: true }).fill(realAssistantAccount.password)
  await account.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch workspace', exact: true })).toBeVisible()
}

export async function beginAssistantWorkspace(page: Page) {
  await page.getByRole('button', { name: 'Switch workspace', exact: true }).click()
  await page.getByRole('menuitem', { name: 'New workspace', exact: true }).click()
}

export async function createAssistantWorkspace(page: Page, name: string) {
  await beginAssistantWorkspace(page)
  await page.getByLabel('Workspace name', { exact: true }).fill(name)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByLabel('Workspace name', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Switch workspace', exact: true })).toHaveText(name)
}

export async function openAssistantWorkspace(page: Page, name: string) {
  const picker = page.getByRole('button', { name: 'Switch workspace', exact: true })
  for (let index = 0; index < 20; index++) {
    await picker.click()
    await expect(page.getByRole('menuitemradio').first()).toBeVisible()
    const option = page.getByRole('menuitemradio', { name, exact: true })
    if (await option.count()) {
      await option.first().click()
      break
    }
    const more = page.getByRole('menuitem', { name: 'Load more', exact: true })
    if (!(await more.count())) {
      throw new Error(`Workspace not found: ${name}`)
    }
    await more.click()
  }
  await expect(picker).toHaveText(name)
}
