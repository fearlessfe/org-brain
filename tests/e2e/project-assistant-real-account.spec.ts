import {
  openWorkspaceSignIn,
  openAssistantAccount
} from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import { createRestartSession } from './desktop/electron-fixtures/orca-restart'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  createAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false })
test.skip(
  !realAssistantEnabled || !process.env.PROJECT_ASSISTANT_AUTH_MAILPIT_URL,
  'Requires explicit real development Auth and its isolated Mailpit inbox'
)

// oxlint-disable-next-line no-empty-pattern -- This test owns its launches to preserve the pending PKCE flow across restart.
test('confirms email and resets a password through real mail and the desktop callback handler', async ({}, info) => {
  // Two email deliveries and a desktop restart precede the password checks.
  test.setTimeout(240_000)
  const session = createRestartSession(info, {
    ...realAssistantEnvironment,
    ORCA_STARTUP_DIAGNOSTICS: '1'
  })
  const callbacks: string[] = []
  let remainder = ''
  const onStderr = (chunk: string) => {
    const lines = `${remainder}${chunk}`.split('\n')
    remainder = lines.pop() ?? ''
    for (const line of lines) {
      const match = line.match(/project-assistant-auth-callback .*result="(ok|error)"/)
      if (match?.[1]) {
        callbacks.push(match[1])
      }
    }
  }
  const { createAuthTestClient } =
    await import('../../cloud/apps/project-assistant/scripts/real-auth-client.mjs')
  const authUrl = process.env.PROJECT_ASSISTANT_AUTH_URL
  const callbackUrl = process.env.PROJECT_ASSISTANT_AUTH_CALLBACK_URL
  if (!authUrl || !callbackUrl) {
    throw new Error('Missing development Auth configuration')
  }
  const mail = createAuthTestClient({
    authUrl,
    anonKey: process.env.PROJECT_ASSISTANT_AUTH_ANON_KEY,
    mailpitUrl: process.env.PROJECT_ASSISTANT_AUTH_MAILPIT_URL
  })
  const expectedCallback = new URL(callbackUrl)
  const expectedMailPath = `${new URL(authUrl).pathname}/verify`
  const mailOrigin = new URL(process.env.PROJECT_ASSISTANT_AUTH_EMAIL_LINK_ORIGIN ?? authUrl).origin
  const email = `desktop-pkce-${randomUUID()}@example.test`
  const oldPassword = `Before-${randomUUID()}`
  const newPassword = `After-${randomUUID()}`
  const projectName = `Desktop recovery ${randomUUID().slice(0, 8)}`
  async function verifyMail(type: 'signup' | 'recovery') {
    const link = new URL(await mail.verificationLink(email, type))
    expect(link.origin === mailOrigin).toBe(true)
    expect(link.pathname === expectedMailPath).toBe(true)
    const response = await fetch(link, {
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000)
    })
    expect([302, 303].includes(response.status)).toBe(true)
    const location = response.headers.get('location')
    if (!location) {
      throw new Error('Email verification did not return a callback')
    }
    const callback = new URL(location)
    expect(
      callback.protocol === expectedCallback.protocol &&
        callback.host === expectedCallback.host &&
        callback.pathname === expectedCallback.pathname
    ).toBe(true)
    expect(
      callback.searchParams.has('code') && callback.searchParams.has('state') && !callback.hash
    ).toBe(true)
    return callback.href
  }
  let launched = await session.launch({ onStderr })
  async function deliver(callback: string, result: 'ok' | 'error') {
    const count = callbacks.length
    await launched.app.evaluate(({ app }, value) => {
      app.emit('open-url', { preventDefault() {} }, value)
    }, callback)
    await expect.poll(() => callbacks.length).toBe(count + 1)
    expect(callbacks.at(-1)).toBe(result)
  }
  try {
    let page = launched.page
    page.setDefaultTimeout(20_000)
    await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
    let account = await openWorkspaceSignIn(page)
    await account.getByLabel('Email', { exact: true }).fill(email)
    await account.getByLabel('Password', { exact: true }).fill(oldPassword)
    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await account.getByLabel('Password', { exact: true }).fill(oldPassword)
    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(account.getByRole('status')).toContainText('Check your email')
    const signupCallback = await verifyMail('signup')
    await session.close(launched.app)
    launched = await session.launch({ onStderr })
    page = launched.page
    page.setDefaultTimeout(20_000)
    await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
    account = await openWorkspaceSignIn(page)
    await expect(account).toBeVisible()
    const forged = new URL(signupCallback)
    forged.searchParams.set('state', randomUUID())
    await deliver(forged.href, 'error')
    await expect(account).toBeVisible()
    await deliver(signupCallback, 'ok')
    await expect(page.getByRole('button', { name: 'Switch workspace', exact: true })).toBeVisible()
    await createAssistantWorkspace(page, projectName)
    await openAssistantAccount(page)
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await openWorkspaceSignIn(page)
    await deliver(signupCallback, 'error')
    await expect(account).toBeVisible()

    await account.getByLabel('Email', { exact: true }).fill(email)
    await account.getByRole('button', { name: 'Forgot password?', exact: true }).click()
    await account.getByRole('button', { name: 'Send reset email', exact: true }).click()
    await expect(account.getByRole('status')).toContainText('Check your email')
    const recoveryCallback = await verifyMail('recovery')
    await deliver(recoveryCallback, 'ok')
    await openAssistantAccount(page)
    await page.getByRole('button', { name: 'Change password', exact: true }).click()
    await page.getByLabel('New password', { exact: true }).fill(newPassword)
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByText('Password updated.', { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath('password-recovered.png') })
    await openAssistantAccount(page)
    await page.getByRole('button', { name: 'Sign out', exact: true }).click()
    await openWorkspaceSignIn(page)
    await account.getByLabel('Email', { exact: true }).fill(email)
    await account.getByLabel('Password', { exact: true }).fill(oldPassword)
    await account.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(account.getByRole('alert')).toBeVisible()
    await expect(
      page.getByRole('button', { name: 'Switch workspace', exact: true })
    ).not.toBeVisible()
    await account.getByLabel('Password', { exact: true }).fill(newPassword)
    await account.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('button', { name: 'Switch workspace' })).toHaveText(projectName)
    expect(
      await launched.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
    const evidence = info.outputPath('account-flow.json')
    await writeFile(
      evidence,
      JSON.stringify(
        {
          projectName,
          callbacks,
          pendingVerifierSurvivedRestart: true,
          oldPasswordRejected: true,
          newPasswordAccepted: true,
          callbackDelivery: 'Electron open-url event; OS dispatch not exercised'
        },
        null,
        2
      )
    )
    await info.attach('account-flow', { path: evidence, contentType: 'application/json' })
  } finally {
    await session.dispose(launched.app)
  }
})
