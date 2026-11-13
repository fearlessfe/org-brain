import { test, expect } from './helpers/orca-app'

const developmentConfiguration = {
  PROJECT_ASSISTANT_API_URL: 'http://127.0.0.1:1',
  PROJECT_ASSISTANT_AUTH_URL: 'http://127.0.0.1:1/auth/v1',
  PROJECT_ASSISTANT_AUTH_ANON_KEY: 'synthetic-public-key',
  PROJECT_ASSISTANT_AUTH_CALLBACK_URL: 'orca://project-assistant/auth',
  PROJECT_ASSISTANT_ALLOW_DEVELOPMENT_LOOPBACK: '1',
  ORCA_BACKGROUND_LAUNCH: '1'
}

test.use({ seedTestRepo: false })

test.describe('Workspaces hidden desktop entry', () => {
  test.use({ orcaAppExtraEnv: developmentConfiguration })

  test('opens the account screen and switches registration and recovery forms', async ({
    orcaPage,
    electronApp
  }, testInfo) => {
    await orcaPage.getByRole('button', { name: 'Workspaces', exact: true }).click()
    const account = orcaPage.getByRole('region', { name: 'Workspace account' })
    await expect(account.getByLabel('Email', { exact: true })).toBeVisible()
    await expect(account.getByLabel('Password', { exact: true })).toBeVisible()
    await expect(account.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()

    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(account.getByRole('button', { name: 'Back to sign in' })).toBeVisible()
    await account.getByRole('button', { name: 'Back to sign in' }).click()
    await account.getByRole('button', { name: 'Forgot password?' }).click()
    await expect(account.getByLabel('Password', { exact: true })).toHaveCount(0)
    await expect(account.getByRole('button', { name: 'Send reset email' })).toBeVisible()
    await account.getByRole('button', { name: 'Back to sign in' }).click()
    await expect(account.getByLabel('Password', { exact: true })).toBeVisible()

    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
    await orcaPage.screenshot({ path: testInfo.outputPath('project-assistant-account.png') })
  })
})

test.describe('Workspaces missing configuration', () => {
  test.use({ orcaAppExtraEnv: { ...developmentConfiguration, PROJECT_ASSISTANT_API_URL: '' } })

  test('shows a persistent unavailable message and a retry action', async ({ orcaPage }) => {
    await orcaPage.getByRole('button', { name: 'Workspaces', exact: true }).click()
    const alert = orcaPage.getByRole('alert')
    await expect(alert).toContainText('This feature is not available on the connected service yet.')
    await alert.getByRole('button', { name: 'Reload', exact: true }).click()
    await expect(alert).toContainText('This feature is not available on the connected service yet.')
  })
})
