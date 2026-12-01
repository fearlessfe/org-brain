import { openWorkspaceSignIn } from './desktop/electron-fixtures/project-assistant-navigation'
import { once } from 'node:events'
import { beginAssistantWorkspace } from './desktop/electron-fixtures/project-assistant-real-environment'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'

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
    await expect(orcaPage.getByLabel('Email', { exact: true })).toHaveCount(0)
    const account = await openWorkspaceSignIn(orcaPage)
    await expect(account.getByLabel('Email', { exact: true })).toBeVisible()
    await expect(account.getByLabel('Password', { exact: true })).toBeVisible()
    await expect(account.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()

    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(account.getByRole('button', { name: 'Back to sign in' })).toBeVisible()
    await expect(account.getByRole('heading', { name: 'Create account' })).toBeVisible()
    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(account.getByRole('alert').first()).toHaveText('Enter a valid email address.')
    await expect(account.getByLabel('Email', { exact: true })).toBeFocused()
    await account.getByLabel('Email', { exact: true }).fill('desktop@example.test')
    await account.getByLabel('Password', { exact: true }).fill('a unique password')
    await account.getByRole('button', { name: 'Show password' }).click()
    await expect(account.getByLabel('Password', { exact: true })).toHaveAttribute('type', 'text')
    await orcaPage.screenshot({ path: testInfo.outputPath('project-assistant-registration.png') })
    await account.getByRole('button', { name: 'Back to sign in' }).click()
    await account.getByRole('button', { name: 'Forgot password?' }).click()
    await expect(account.getByLabel('Password', { exact: true })).toHaveCount(0)
    await expect(account.getByRole('button', { name: 'Send reset email' })).toBeVisible()
    await account.getByRole('button', { name: 'Back to sign in' }).click()
    await expect(account.getByLabel('Password', { exact: true })).toBeVisible()
    await expect(account.getByLabel('Password', { exact: true })).toHaveValue('')
    await expect(account.getByLabel('Password', { exact: true })).toHaveAttribute(
      'type',
      'password'
    )
    await expect(account.getByLabel('Email', { exact: true })).toHaveValue('desktop@example.test')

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

const accountTest = test.extend({
  // oxlint-disable-next-line no-empty-pattern -- The loopback service is owned by this test fixture.
  orcaAppExtraEnv: async ({}, provideEnv) => {
    const { createServer } = await import('node:http')
    const { setTimeout: delay } = await import('node:timers/promises')
    const user = {
      id: '10000000-0000-4000-8000-000000000001',
      email: 'desktop@example.test',
      is_anonymous: false
    }
    const server = createServer((request, response) => {
      response.setHeader('Content-Type', 'application/json')
      if (request.url === '/auth/v1/token?grant_type=password') {
        response.end(
          JSON.stringify({
            user,
            access_token: 'test-access',
            refresh_token: 'test-refresh',
            token_type: 'bearer',
            expires_in: 3600
          })
        )
      } else if (request.url?.endsWith('/listProjects')) {
        response.end(JSON.stringify({ items: [], nextCursor: null }))
      } else if (request.url?.endsWith('/createProject')) {
        response.writeHead(401).end()
      } else if (request.url?.startsWith('/auth/v1/')) {
        void delay(600).then(() => response.end(JSON.stringify(user)))
      } else {
        response.writeHead(404).end()
      }
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') {
      throw new Error('Expected an isolated loopback auth service')
    }
    const origin = `http://127.0.0.1:${address.port}`
    try {
      await provideEnv({
        ...developmentConfiguration,
        PROJECT_ASSISTANT_API_URL: origin,
        PROJECT_ASSISTANT_AUTH_URL: `${origin}/auth/v1`
      })
    } finally {
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
      })
    }
  }
})

accountTest(
  'guides registration and recovery after a delayed service response',
  async ({ orcaPage, electronApp }, info) => {
    await orcaPage.getByRole('button', { name: 'Workspaces', exact: true }).click()
    const account = await openWorkspaceSignIn(orcaPage)
    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await account.getByLabel('Email', { exact: true }).fill('desktop@example.test')
    await account.getByLabel('Password', { exact: true }).fill('a unique password')
    await orcaPage.emulateMedia({ reducedMotion: 'reduce' })
    // The desktop Settings window has a 600px minimum width.
    for (const width of [600, 768, 1024]) {
      await orcaPage.setViewportSize({ width, height: 800 })
      expect(await account.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
        true
      )
    }
    await orcaPage.setViewportSize({ width: 1024, height: 800 })
    await orcaPage.emulateMedia({ colorScheme: 'light' })
    await account.screenshot({ path: info.outputPath('registration-light.png') })
    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(account.getByRole('button', { name: 'Back to sign in' })).toBeDisabled()
    await expect(account.getByRole('button', { name: 'Creating account…' })).toBeVisible()
    await expect(account.getByRole('heading', { name: 'Check your email' })).toBeVisible()
    await expect(account.getByRole('status')).toContainText('desktop@example.test')
    await expect(account.getByRole('status')).toContainText('finish creating your account')
    await expect(account.getByLabel('Password', { exact: true })).toHaveCount(0)
    await orcaPage.emulateMedia({ colorScheme: 'dark' })
    await account.screenshot({ path: info.outputPath('registration-confirmation-dark.png') })
    await account.getByRole('button', { name: 'Edit email address' }).click()
    await expect(account.getByLabel('Email', { exact: true })).toBeFocused()
    await expect(account.getByLabel('Password', { exact: true })).toHaveValue('')
    await account.getByRole('button', { name: 'Back to sign in' }).click()
    await account.getByRole('button', { name: 'Forgot password?' }).click()
    await account.getByRole('button', { name: 'Send reset email' }).click()
    await expect(account.getByRole('status')).toContainText('If an account exists')
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
  }
)

accountTest(
  'returns to sign in when a workspace request rejects the current session',
  async ({ orcaPage: page, electronApp }, info) => {
    await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
    const account = await openWorkspaceSignIn(page)
    const signIn = async () => {
      await account.getByLabel('Email', { exact: true }).fill('desktop@example.test')
      await account.getByLabel('Password', { exact: true }).fill('test-password')
      await account.getByRole('button', { name: 'Sign in', exact: true }).click()
      await expect(account).toBeHidden()
    }
    await signIn()
    await beginAssistantWorkspace(page)
    await page.getByLabel('Workspace name', { exact: true }).fill('Expired session')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await openWorkspaceSignIn(page)
    await expect(account.getByRole('button', { name: 'Sign in', exact: true })).toBeVisible()
    await expect(page.getByText('Authentication required')).toHaveCount(0)
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
    await page.screenshot({ path: info.outputPath('session-expired.png') })
    await signIn()
  }
)
