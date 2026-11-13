import { randomUUID } from 'node:crypto'
import { test, expect } from './helpers/orca-app'
import { createRestartSession } from './helpers/orca-restart'
import { waitForProjectAssistantAnswer } from './helpers/project-assistant-generation'

import {
  realAssistantEnabled,
  realAssistantAccount,
  realAssistantEnvironment
} from './helpers/project-assistant-real-environment'

const { email, password } = realAssistantAccount
test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(
  !realAssistantEnabled,
  'Requires explicit real Auth, model and persistent development database'
)

test('real project assistant desktop journey', async ({ orcaPage: page, electronApp }, info) => {
  test.setTimeout(900_000)
  page.setDefaultTimeout(20_000)
  expect(email).not.toBe('')
  expect(password).not.toBe('')
  const projectName = `Desktop MVP ${randomUUID().slice(0, 8)}`
  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  const account = page.getByRole('region', { name: 'Workspace account' })
  await account.getByLabel('Email', { exact: true }).fill(email)
  await account.getByLabel('Password', { exact: true }).fill(password)
  if (process.env.PROJECT_ASSISTANT_E2E_REGISTER === '1') {
    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await account.getByRole('button', { name: 'Create account', exact: true }).click()
    await expect(account.getByRole('status')).toContainText('Check your email')
    const mailpit = process.env.PROJECT_ASSISTANT_AUTH_MAILPIT_URL
    expect(mailpit).toBeTruthy()
    // Confirm only this run's email; leave the account and project for manual acceptance.
    const { createAuthTestClient } =
      await import('../../cloud/apps/project-assistant/scripts/real-auth-client.mjs')
    const auth = createAuthTestClient({
      authUrl: process.env.PROJECT_ASSISTANT_AUTH_URL,
      anonKey: process.env.PROJECT_ASSISTANT_AUTH_ANON_KEY,
      mailpitUrl: mailpit
    })
    const token = await auth.verificationToken(email, 'signup')
    const verified = await auth.auth('/verify', { data: { type: 'signup', token_hash: token } })
    expect(verified.status).toBe(200)
    await account.getByRole('button', { name: 'Back to sign in' }).click()
    await account.getByLabel('Password', { exact: true }).fill(password)
  }
  await account.getByRole('button', { name: 'Sign in', exact: true }).click()
  await expect(page.getByRole('button', { name: 'New workspace', exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'New workspace', exact: true }).click()
  await page.getByLabel('Workspace name', { exact: true }).fill(projectName)
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('heading', { name: projectName })).toBeVisible()

  await page.getByRole('tab', { name: 'Context', exact: true }).click()
  const context = page.getByRole('region', { name: 'Context', exact: true })
  await context.getByRole('button', { name: 'Add context' }).click()
  const background =
    '本项目是个人项目助手 MVP，使用独立账号、桌面客户端和 PostgreSQL。首版仅单人，不做文件上传、协作邀请或任务执行。'
  await context.getByLabel('Context text').fill(background)
  await context.getByRole('button', { name: 'Save context', exact: true }).click()
  await expect(context.getByRole('status')).toContainText('Context saved as version 1')
  await expect(context.getByText(background, { exact: true })).toBeVisible()
  await context.getByRole('button', { name: 'Edit', exact: true }).click()
  const corrected = `${background} 验收先完成客户端基本操作，再核对语义记忆和实时通知。`
  await context.getByLabel('Context text').fill(corrected)
  await context.getByRole('button', { name: 'Save context', exact: true }).click()
  await expect(context.getByRole('status')).toContainText('Context saved as version 2')

  await page.getByRole('tab', { name: 'Conversation', exact: true }).click()
  await page.getByRole('button', { name: 'New conversation', exact: true }).click()
  await page.getByLabel('Conversation title').fill('客户端方案验证')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page.getByRole('button', { name: 'Generate a plan', exact: true }).click()
  await page.getByLabel('Plan title', { exact: true }).fill('客户端 MVP 验收方案')
  await page
    .getByLabel('Plan request', { exact: true })
    .fill(
      '根据已保存的项目背景，给出简短的 MVP 客户端验收方案，包含步骤、通过标准和未验证项，不要把语义记忆或实时通知写成已通过。'
    )
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await waitForProjectAssistantAnswer(page, info, 0)
  await page.getByRole('tab', { name: 'Plans', exact: true }).click()
  const plans = page.getByRole('region', { name: 'Plans', exact: true })
  await plans.getByRole('button', { name: '客户端 MVP 验收方案', exact: true }).click()
  await expect(plans.getByText('Plan v1 · context v2', { exact: true })).toBeVisible()
  const firstVersion = await plans.getByRole('article').innerText()
  await plans.getByRole('button', { name: 'View generation input' }).click()
  const snapshot = page.getByRole('dialog', { name: 'Generation input', exact: true })
  await expect(snapshot).toContainText(corrected)
  await snapshot.getByRole('button', { name: 'Close', exact: true }).click()
  await plans.getByRole('button', { name: 'Revise this version' }).click()
  await page
    .getByLabel('Revision request', { exact: true })
    .fill('保留原范围，修订为三个阶段，并补充每阶段的客户端操作和可检查的通过标准。')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await waitForProjectAssistantAnswer(page, info, 1)
  await page.getByRole('tab', { name: 'Plans', exact: true }).click()
  await plans.getByRole('button', { name: '客户端 MVP 验收方案', exact: true }).click()
  await expect(plans.getByText('Plan v2 · context v2', { exact: true })).toBeVisible()
  await plans.getByRole('button', { name: 'v1', exact: true }).click()
  await expect(plans.getByRole('article')).toContainText('Plan v1 · context v2')
  // The historical version adds navigation copy, so compare its rendered Markdown separately.
  expect(await plans.getByRole('article').innerText()).toContain(
    firstVersion.split('View generation input')[1].trim()
  )
  await page.screenshot({ path: info.outputPath('project-assistant-plan-history.png') })

  await plans.getByRole('button', { name: 'Open latest version (v2)', exact: true }).click()
  await plans.getByRole('button', { name: 'Save a suggestion as context', exact: true }).click()
  await plans
    .getByLabel('Source section')
    .fill(await plans.getByRole('heading').first().innerText())
  const adopted = '每个客户端验收步骤记录操作结果与可复核证据。'
  await plans.getByLabel('Decision you are accepting').fill(adopted)
  await plans.getByRole('button', { name: 'Save context', exact: true }).click()
  await expect(plans).toContainText('Workspace context has changed since this plan was generated')
  await page.getByRole('tab', { name: 'Context', exact: true }).click()
  await expect(context.getByText(adopted, { exact: true })).toBeVisible()
  await context.getByRole('button', { name: 'View source plan', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Original source', exact: true })).toContainText(
    'MVP'
  )
  await page
    .getByRole('dialog', { name: 'Original source', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click()

  await page.getByRole('button', { name: 'Sign out', exact: true }).click()
  await expect(account).toBeVisible()
  await expect(page.getByRole('heading', { name: projectName })).toHaveCount(0)
  await account.getByLabel('Email', { exact: true }).fill(email)
  await account.getByLabel('Password', { exact: true }).fill(password)
  await account.getByRole('button', { name: 'Sign in', exact: true }).click()
  await page.getByRole('button', { name: projectName, exact: true }).click()
  await page.getByRole('tab', { name: 'Context', exact: true }).click()
  await expect(context.getByText(corrected, { exact: true })).toBeVisible()
  await page.reload()
  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  await page.getByRole('button', { name: projectName, exact: true }).click()
  await page.getByRole('tab', { name: 'Plans', exact: true }).click()
  await plans.getByRole('button', { name: '客户端 MVP 验收方案', exact: true }).click()
  await expect(plans.getByText('Plan v2 · context v2', { exact: true })).toBeVisible()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
})

// oxlint-disable-next-line no-empty-pattern -- This test owns both Electron launches through the restart fixture.
test('keeps the project assistant session across an Electron restart', async ({}, info) => {
  const session = createRestartSession(info, realAssistantEnvironment)
  let launched = await session.launch()
  try {
    const page = launched.page
    await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
    await page.getByLabel('Email', { exact: true }).fill(email)
    await page.getByLabel('Password', { exact: true }).fill(password)
    await page.getByRole('button', { name: 'Sign in', exact: true }).click()
    await expect(page.getByRole('button', { name: 'New workspace', exact: true })).toBeVisible()
    await session.close(launched.app)
    launched = await session.launch()
    await launched.page.getByRole('button', { name: 'Workspaces', exact: true }).click()
    await expect(
      launched.page.getByRole('button', { name: 'New workspace', exact: true })
    ).toBeVisible()
    await expect(launched.page.getByRole('button', { name: /^Desktop MVP / }).first()).toBeVisible()
    expect(
      await launched.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
  } finally {
    await session.dispose(launched.app)
  }
})
