import { selectAssistantSection } from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import { createRestartSession } from './desktop/electron-fixtures/orca-restart'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace,
  openAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(!realAssistantEnabled, 'Requires real project assistant development services')

test('retains a manual edit made during extraction and requires review of the stale proposal', async ({
  orcaPage: page,
  electronApp
}, info) => {
  // The second client must save its edit during extraction, then observe the reviewed proposal after generation.
  test.setTimeout(420_000)
  await signInToProjectAssistant(page)
  const name = `Desktop extraction race ${randomUUID().slice(0, 8)}`
  await createAssistantWorkspace(page, name)
  const original = '当前确认范围：只提供桌面工具，代号为寒松。'
  const requested = '新确认范围：只提供平板应用，代号为青竹。'
  const manual = '人工最新确认范围：只提供在线网页，代号为白鹭。'
  const request = `请记住并把现有唯一背景替换为“${requested}”。用一句话说明处理结果，以系统保存回执为准。`
  const context = page.getByRole('region', { name: 'Context', exact: true })
  await selectAssistantSection(page, 'Context')
  await context.getByRole('button', { name: 'Add context', exact: true }).click()
  await context.getByLabel('Context text').fill(original)
  await context.getByRole('button', { name: 'Save context', exact: true }).click()
  await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
  await selectAssistantSection(page, 'Conversation')
  await page.getByRole('button', { name: 'New room', exact: true }).click()
  await page.getByLabel('Room name').fill('提取与人工修改冲突')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  const identity = await page.evaluate(async (name) => {
    const api = window.api.projectAssistant
    const projects = await api.listProjects({ limit: 100 })
    if (projects.kind !== 'ok') {
      throw new Error('Cannot inspect project list')
    }
    const project = projects.value.items.find((item) => item.name === name)
    if (!project) {
      throw new Error('Test project was not in the first 100 projects')
    }
    const conversations = await api.listConversations({ projectId: project.id })
    if (conversations.kind !== 'ok' || conversations.value.items.length !== 1) {
      throw new Error('Expected one extraction race conversation')
    }
    return { projectId: project.id, conversationId: conversations.value.items[0].id }
  }, name)
  const second = createRestartSession(info, realAssistantEnvironment)
  const companion = await second.launch()
  try {
    await signInToProjectAssistant(companion.page)
    await openAssistantWorkspace(companion.page, name)
    await selectAssistantSection(companion.page, 'Context')
    const otherContext = companion.page.getByRole('region', {
      name: 'Context',
      exact: true
    })
    await otherContext.getByRole('button', { name: 'Edit', exact: true }).click()
    await otherContext.getByLabel('Context text').fill(manual)
    await page.getByLabel('Message', { exact: true }).fill(request)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(page.getByText('Preparing context…', { exact: true })).toBeVisible({
      timeout: 60_000
    })
    const before = await page.evaluate(async ({ conversationId }) => {
      const api = window.api.projectAssistant
      const messages = await api.listMessages({ conversationId })
      if (messages.kind !== 'ok' || messages.value.items.length !== 1) {
        throw new Error('Expected one accepted request during extraction')
      }
      return api.getTurn({ turnId: messages.value.items[0].turnId })
    }, identity)
    expect(before).toMatchObject({
      kind: 'ok',
      value: { attempt: { number: 1, state: { kind: 'extracting' } } }
    })
    if (before.kind !== 'ok') {
      throw new Error('Cannot inspect extracting turn')
    }
    await otherContext.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(otherContext.getByText('Context version 2', { exact: true })).toBeVisible()
    const afterEdit = await companion.page.evaluate(
      (turnId) => window.api.projectAssistant.getTurn({ turnId }),
      before.value.id
    )
    expect(afterEdit).toMatchObject({
      kind: 'ok',
      value: { attempt: { state: { kind: 'extracting' } } }
    })
    await writeFile(
      info.outputPath('extraction-overlap.json'),
      JSON.stringify({ name, identity, before, afterEdit }, null, 2)
    )
    const answer = page
      .getByRole('log', { name: 'Messages', exact: true })
      .getByRole('article')
      .filter({ has: page.getByText('Assistant', { exact: true }) })
    const retry = page.getByRole('button', { name: 'Retry generation', exact: true })
    await expect(answer.or(retry)).toBeVisible({ timeout: 300_000 })
    await expect(retry).toBeHidden()
    await expect(page.getByText('Context saved as version 2.', { exact: true })).toBeHidden()
    const evidence = await page.evaluate(
      async ({ projectId, conversationId }) => ({
        context: await window.api.projectAssistant.getContext({ projectId }),
        proposals: await window.api.projectAssistant.listProposals({ projectId }),
        messages: await window.api.projectAssistant.listMessages({ conversationId })
      }),
      identity
    )
    await writeFile(info.outputPath('stale-extraction.json'), JSON.stringify(evidence, null, 2))
    expect(evidence.context).toMatchObject({
      kind: 'ok',
      value: { version: 2, entries: [{ text: manual }] }
    })
    expect(evidence.proposals.kind).toBe('ok')
    if (evidence.proposals.kind !== 'ok') {
      throw new Error('Cannot inspect stale proposal')
    }
    expect(evidence.proposals.value.items).toHaveLength(1)
    expect(evidence.proposals.value.items[0]).toMatchObject({
      turnId: before.value.id,
      baseVersion: 1,
      status: 'pending',
      patch: [{ kind: 'replace', text: requested }]
    })
    await selectAssistantSection(page, 'Suggested context')
    const proposals = page.getByRole('region', { name: 'Suggested context', exact: true })
    await expect(proposals.getByText('Pending review', { exact: true })).toBeVisible()
    await proposals.getByRole('button', { name: 'View source message', exact: true }).click()
    const source = page.getByRole('dialog', { name: 'Original source', exact: true })
    await expect(source).toContainText(request)
    await source.getByRole('button', { name: 'Close', exact: true }).click()
    await proposals.getByRole('button', { name: 'Accept into context', exact: true }).click()
    await expect(proposals.getByText('Needs review', { exact: true })).toBeVisible()
    await expect(proposals).toContainText('Context changed after this suggestion was created')
    await page.screenshot({ path: info.outputPath('stale-proposal-needs-review.png') })
    await selectAssistantSection(page, 'Context')
    await expect(context.getByText(manual, { exact: true })).toBeVisible()
    await expect(context.getByText('Context version 2', { exact: true })).toBeVisible()
    await context.getByRole('button', { name: 'Edit', exact: true }).click()
    const reviewed = `${manual} 已复核平板提案，本期继续保持网页范围。`
    await context.getByLabel('Context text').fill(reviewed)
    await context.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(context.getByText('Context version 3', { exact: true })).toBeVisible()
    await expect(otherContext.getByText(reviewed, { exact: true })).toBeVisible({ timeout: 40_000 })
    const after = await page.evaluate(
      async ({ projectId }) => ({
        context: await window.api.projectAssistant.getContext({ projectId }),
        proposals: await window.api.projectAssistant.listProposals({ projectId })
      }),
      identity
    )
    expect(after.proposals).toMatchObject({
      kind: 'ok',
      value: { items: [{ status: 'conflicted', baseVersion: 1 }] }
    })
    await writeFile(info.outputPath('reviewed-context.json'), JSON.stringify(after, null, 2))
    await page.screenshot({ path: info.outputPath('reviewed-current-context.png') })
    for (const app of [electronApp, companion.app]) {
      expect(
        await app.evaluate(({ BrowserWindow }) =>
          BrowserWindow.getAllWindows().some((window) => window.isVisible())
        )
      ).toBe(false)
    }
  } finally {
    await second.dispose(companion.app)
  }
})
