import {
  openAssistantWorkspaceDetails,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import { createRestartSession } from './desktop/electron-fixtures/orca-restart'
import { waitForProjectAssistantAnswer } from './desktop/electron-fixtures/project-assistant-generation'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace,
  openAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(!realAssistantEnabled, 'Requires explicit real project assistant development services')

test('manages context history, project archive and concurrent edits in two clients', async ({
  orcaPage: page,
  electronApp
}, info) => {
  await signInToProjectAssistant(page)
  const projectName = `Desktop controls ${randomUUID().slice(0, 8)}`
  await createAssistantWorkspace(page, projectName)
  await selectAssistantSection(page, 'Context')
  const context = page.getByRole('region', { name: 'Context', exact: true })
  const original = '本项目只通过桌面客户端验收，不绑定 Git 仓库。'
  await context.getByRole('button', { name: 'Add context', exact: true }).click()
  await context.getByLabel('Context text').fill(original)
  await context.getByRole('button', { name: 'Save context', exact: true }).click()
  await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
  await context.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(
    context.getByText('No saved context in this version.', { exact: true })
  ).toBeVisible()
  await expect(context.getByText('Context version 2', { exact: true })).toBeVisible()
  await context.getByLabel('Historical version').fill('1')
  await context.getByRole('button', { name: 'View version', exact: true }).click()
  await expect(context.getByText(original, { exact: true })).toBeVisible()
  await context.getByRole('button', { name: 'Restore version 1 as a new version' }).click()
  await expect(context.getByText('Context version 3', { exact: true })).toBeVisible()

  // A fresh project visit removes the history preview before editing current entries.
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.getByRole('button', { name: 'Jiesheng', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch workspace' })).toHaveText(projectName)
  await selectAssistantSection(page, 'Context')
  await context.getByRole('button', { name: 'Edit', exact: true }).click()
  await context.getByLabel('Context text').fill('窗口一尚未保存的背景草稿。')
  const second = createRestartSession(info, realAssistantEnvironment)
  const companion = await second.launch()
  try {
    await signInToProjectAssistant(companion.page)
    await openAssistantWorkspace(companion.page, projectName)
    await selectAssistantSection(companion.page, 'Context')
    const otherContext = companion.page.getByRole('region', {
      name: 'Context',
      exact: true
    })
    await otherContext.getByRole('button', { name: 'Edit', exact: true }).click()
    await otherContext.getByLabel('Context text').fill('窗口二已保存的新背景。')
    await otherContext.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(otherContext.getByText('Context version 4', { exact: true })).toBeVisible()
    await context.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(page.getByRole('alert')).toContainText('This content changed in another window')
    await expect(context.getByLabel('Context text')).toHaveValue('窗口一尚未保存的背景草稿。')
    await context.getByRole('button', { name: 'Reload', exact: true }).click()
    await expect(context.getByText('窗口二已保存的新背景。', { exact: true })).toBeVisible()
    await expect(context.getByLabel('Context text')).toHaveValue('窗口一尚未保存的背景草稿。')
    await context
      .getByRole('button', { name: 'I reviewed the latest version; use it as the base' })
      .click()
    await context.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(context.getByText('Context version 5', { exact: true })).toBeVisible()
    expect(
      await companion.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
  } finally {
    await second.dispose(companion.app)
  }
  await openAssistantWorkspaceDetails(page)
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await page.getByLabel('Workspace name', { exact: true }).fill(`${projectName} verified`)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(
    page.getByRole('heading', { name: `${projectName} verified`, exact: true })
  ).toBeVisible()
  await openAssistantWorkspaceDetails(page)
  await page.getByRole('button', { name: 'Archive workspace', exact: true }).click()
  await expect(context.getByRole('button', { name: 'Add context', exact: true })).toBeDisabled()
  await openAssistantWorkspaceDetails(page)
  await page.getByRole('button', { name: 'Restore workspace', exact: true }).click()
  await expect(context.getByRole('button', { name: 'Add context', exact: true })).toBeEnabled()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
  await page.screenshot({ path: info.outputPath('context-concurrent-edit.png') })
})

test('saves chat context, reviews a proposal, stops and explicitly retries generation', async ({
  orcaPage: page
}, info) => {
  // This flow waits for multiple live model responses, including a stopped and retried turn.
  test.setTimeout(900_000)
  await signInToProjectAssistant(page)
  await createAssistantWorkspace(page, `Desktop chat ${randomUUID().slice(0, 8)}`)
  await page.getByRole('button', { name: 'New room', exact: true }).click()
  await page.getByLabel('Room name').fill('聊天背景和停止验证')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  const decision = '项目名称是桌面验收助手，首版只做单人桌面客户端。'
  await page
    .getByLabel('Message', { exact: true })
    .fill(`请记住并保存为确定的项目背景：${decision} 用一句话答复。`)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await waitForProjectAssistantAnswer(page, info, 0)
  await selectAssistantSection(page, 'Context')
  const context = page.getByRole('region', { name: 'Context', exact: true })
  await expect(context).toContainText('首版只做单人桌面客户端')
  await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
  await selectAssistantSection(page, 'Conversation')
  const tentative =
    '我在考虑把数据导出为 Markdown，但还没有决定。请把这个设想列为待确认的候选背景，不要作为已确定背景保存。用一句话答复。'
  await page.getByLabel('Message', { exact: true }).fill(tentative)
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await waitForProjectAssistantAnswer(page, info, 1)
  await selectAssistantSection(page, 'Suggested context')
  const proposals = page.getByRole('region', { name: 'Suggested context', exact: true })
  await expect(proposals.getByText('Pending review', { exact: true })).toBeVisible()
  await proposals.getByRole('button', { name: 'View source message', exact: true }).click()
  await expect(page.getByRole('dialog', { name: 'Original source', exact: true })).toContainText(
    tentative
  )
  await page
    .getByRole('dialog', { name: 'Original source', exact: true })
    .getByRole('button', { name: 'Close', exact: true })
    .click()
  await selectAssistantSection(page, 'Context')
  await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
  await selectAssistantSection(page, 'Suggested context')
  await proposals.getByRole('button', { name: 'Accept into context', exact: true }).click()
  await expect(proposals.getByText('Accepted into context', { exact: true })).toBeVisible()
  await selectAssistantSection(page, 'Context')
  await expect(context).toContainText('Markdown')
  await expect(context.getByText('Context version 2', { exact: true })).toBeVisible()
  await selectAssistantSection(page, 'Conversation')
  await page
    .getByLabel('Message', { exact: true })
    .fill('我还在考虑 PDF 导出，也没有决定。仅列为候选背景，不要作为确定事实保存。用一句话答复。')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await waitForProjectAssistantAnswer(page, info, 2)
  await selectAssistantSection(page, 'Suggested context')
  await proposals.getByRole('button', { name: 'Reject', exact: true }).click()
  await expect(proposals.getByText('Rejected', { exact: true })).toBeVisible()
  await selectAssistantSection(page, 'Context')
  await expect(context.getByText('Context version 2', { exact: true })).toBeVisible()
  await expect(context).not.toContainText('PDF')
  await selectAssistantSection(page, 'Conversation')
  await page
    .getByLabel('Message', { exact: true })
    .fill('用一句话说明当前项目目标，不保存任何新背景。')
  await page.getByRole('button', { name: 'Send', exact: true }).click()
  await page.getByRole('button', { name: 'Stop', exact: true }).click()
  await expect(
    page.getByText('Stopped. Partial output is not a completed answer.', { exact: true })
  ).toBeVisible()
  await page.getByRole('button', { name: 'Retry generation', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Retry generation', exact: true })).toBeHidden()
  await waitForProjectAssistantAnswer(page, info, 3)
  await selectAssistantSection(page, 'Context')
  await expect(context.getByText('Context version 2', { exact: true })).toBeVisible()
  await page.screenshot({ path: info.outputPath('chat-context-and-retry.png') })
})
