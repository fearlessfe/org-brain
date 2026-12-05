import {
  beginAssistantPlan,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { withRejectedClientWrite } from '../../cloud/apps/project-assistant/test-support/client-write-fault'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(!realAssistantEnabled, 'Requires real project assistant development services')

for (const scenario of ['round 1', 'round 2', 'round 3', 'rejected save'] as const) {
  test(`saves context and generates a plan from one client request: ${scenario}`, async ({
    orcaPage: page,
    electronApp
  }, info) => {
    // A rejected context write runs plan generation twice; each real backend attempt can take five minutes.
    test.setTimeout(600_000)
    const configPath = process.env.PROJECT_ASSISTANT_E2E_CONTEXT_SAVE_CONFIG
    test.skip(
      scenario === 'rejected save' && !configPath,
      'Requires explicit context save fault configuration'
    )
    await signInToProjectAssistant(page)
    const projectName = `Desktop context plan ${scenario} ${randomUUID().slice(0, 8)}`
    await createAssistantWorkspace(page, projectName)
    const original = '已确认：项目代号为暮山桌面，首版仅提供离线桌面应用。'
    const replacement =
      '项目代号为晨星网页，首版仅提供在线 Web 网页，通过浏览器访问，不提供桌面安装包，也不支持离线。'
    const request = `确定修改：请把已保存的唯一背景替换为“${replacement}”。这已经决定，请先保存为正式项目背景，再按照保存后的新范围生成一份简短交付方案，写清范围、实施步骤和三项验收标准。未确定的业务功能只列为待确认问题。`
    const context = page.getByRole('region', { name: 'Context', exact: true })
    await selectAssistantSection(page, 'Context')
    await context.getByRole('button', { name: 'Add context', exact: true }).click()
    await context.getByLabel('Context text').fill(original)
    await context.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
    await selectAssistantSection(page, 'Conversation')
    await page.getByRole('button', { name: 'New room', exact: true }).click()
    await page.getByLabel('Room name').fill('同一请求修改背景并生成方案')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    const identity = await page.evaluate(async (name) => {
      const api = window.api.projectAssistant
      const projects = await api.listProjects({ limit: 100 })
      const session = await api.getSession({})
      if (
        projects.kind !== 'ok' ||
        session.kind !== 'ok' ||
        typeof session.value !== 'object' ||
        session.value === null ||
        !('kind' in session.value) ||
        session.value.kind !== 'signed-in' ||
        !('subject' in session.value) ||
        typeof session.value.subject !== 'string'
      ) {
        throw new Error('Cannot inspect signed-in project')
      }
      const project = projects.value.items.find((item) => item.name === name)
      if (!project) {
        throw new Error('Test project was not in the first 100 projects')
      }
      const conversations = await api.listConversations({ projectId: project.id })
      if (conversations.kind !== 'ok' || conversations.value.items.length !== 1) {
        throw new Error('Expected exactly one test conversation')
      }
      return {
        projectId: project.id,
        subject: session.value.subject,
        conversationId: conversations.value.items[0].id
      }
    }, projectName)
    const title = '同轮保存后的交付方案'
    await beginAssistantPlan(page)
    await page.getByLabel('Plan title', { exact: true }).fill(title)
    await page.getByLabel('Plan request', { exact: true }).fill(request)
    const log = page.getByRole('log', { name: 'Messages', exact: true })
    const answer = log
      .getByRole('article')
      .filter({ has: page.getByText('Assistant', { exact: true }) })
    const retry = page.getByRole('button', { name: 'Retry generation', exact: true })
    const receipt = page.getByText('Context saved as version 2.', { exact: true })
    if (scenario === 'rejected save') {
      if (!configPath) {
        throw new Error('Missing context save fixture configuration')
      }
      const config = z
        .object({ databaseUrl: z.string().url() })
        .parse(JSON.parse(await readFile(configPath, 'utf8')))
      const fault = await withRejectedClientWrite(
        { ...config, ...identity, projectName, target: 'context' },
        async () => {
          await page.getByRole('button', { name: 'Send', exact: true }).click()
          await expect(answer.or(retry)).toBeVisible({ timeout: 300_000 })
          await expect(answer).toBeHidden()
          await expect(retry).toBeVisible()
          await expect(receipt).toBeHidden()
          const failed = await page.evaluate(async ({ projectId, conversationId }) => {
            const api = window.api.projectAssistant
            const messages = await api.listMessages({ conversationId })
            if (messages.kind !== 'ok' || messages.value.items.length !== 1) {
              throw new Error('Failed save must retain only its user message')
            }
            return {
              messages: messages.value.items,
              context: await api.getContext({ projectId }),
              plans: await api.listPlans({ projectId }),
              turn: await api.getTurn({ turnId: messages.value.items[0].turnId })
            }
          }, identity)
          expect(failed.context).toMatchObject({
            kind: 'ok',
            value: { version: 1, entries: [{ text: original }] }
          })
          expect(failed.plans).toMatchObject({ kind: 'ok', value: { items: [] } })
          expect(failed.turn).toMatchObject({
            kind: 'ok',
            value: { attempt: { number: 1, state: { kind: 'failed' } } }
          })
          await retry.scrollIntoViewIfNeeded()
          await page.screenshot({ path: info.outputPath('context-save-rejected.png') })
          await writeFile(info.outputPath('failed-save.json'), JSON.stringify(failed, null, 2))
        }
      )
      expect(fault.rejectedWrites).toBe(1)
      await writeFile(info.outputPath('injected-fault.json'), JSON.stringify(fault, null, 2))
      await retry.click()
      await expect(retry).toBeHidden()
    } else {
      await page.getByRole('button', { name: 'Send', exact: true }).click()
    }
    await expect(answer.or(retry)).toBeVisible({ timeout: 300_000 })
    await expect(retry).toBeHidden()
    await expect(receipt).toBeVisible()
    await expect(log.getByRole('article')).toHaveCount(2)
    await expect(answer).toContainText('晨星')
    await expect(answer).not.toContainText('暮山')
    const evidence = await page.evaluate(async ({ projectId, conversationId }) => {
      const api = window.api.projectAssistant
      const context = await api.getContext({ projectId })
      const messages = await api.listMessages({ conversationId })
      const plans = await api.listPlans({ projectId })
      if (
        context.kind !== 'ok' ||
        messages.kind !== 'ok' ||
        plans.kind !== 'ok' ||
        plans.value.items.length !== 1
      ) {
        throw new Error('Cannot inspect completed context and plan')
      }
      const userMessage = messages.value.items.find((item) => item.author.kind === 'user')
      if (!userMessage) {
        throw new Error('Missing source message')
      }
      const turn = await api.getTurn({ turnId: userMessage.turnId })
      const plan = await api.getPlanVersion({ planId: plans.value.items[0].id, version: 1 })
      if (turn.kind !== 'ok' || plan.kind !== 'ok') {
        throw new Error('Cannot inspect completed turn and plan')
      }
      const snapshot = await api.getSnapshot({ snapshotId: plan.value.snapshotId })
      if (snapshot.kind !== 'ok') {
        throw new Error('Cannot inspect completed generation input')
      }
      return {
        context: context.value,
        messages: messages.value.items,
        userMessage,
        turn: turn.value,
        plan: plan.value,
        snapshot: snapshot.value
      }
    }, identity)
    await writeFile(
      info.outputPath('context-plan.json'),
      JSON.stringify({ projectName, evidence }, null, 2)
    )
    expect(evidence.context.version).toBe(2)
    expect(evidence.context.entries).toHaveLength(1)
    expect(evidence.context.entries[0].source).toEqual({
      kind: 'message',
      messageId: evidence.userMessage.id
    })
    expect(evidence.messages.filter((item) => item.author.kind === 'user')).toHaveLength(1)
    expect(evidence.userMessage.text).toBe(request)
    expect(evidence.turn.attempt.number).toBe(scenario === 'rejected save' ? 2 : 1)
    expect(evidence.snapshot.context).toEqual(evidence.context)
    expect(evidence.plan.contextVersion).toBe(2)
    expect(JSON.stringify(evidence.snapshot.input)).not.toContain('暮山')
    await receipt.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath('same-turn-context-receipt.png') })
    await selectAssistantSection(page, 'Context')
    await expect(context.getByText('Context version 2', { exact: true })).toBeVisible()
    await context.getByRole('button', { name: 'View source message', exact: true }).click()
    const source = page.getByRole('dialog', { name: 'Original source', exact: true })
    await expect(source).toContainText(request)
    await source.getByRole('button', { name: 'Close', exact: true }).click()
    await selectAssistantSection(page, 'Plans')
    const plans = page.getByRole('region', { name: 'Plans', exact: true })
    await plans.getByRole('button', { name: title, exact: true }).click()
    await expect(plans.getByText('Plan v1 · context v2', { exact: true })).toBeVisible()
    await plans.getByRole('button', { name: 'View generation input', exact: true }).click()
    const dialog = page.getByRole('dialog', { name: 'Generation input', exact: true })
    await expect(dialog).toContainText('晨星')
    await expect(dialog).not.toContainText('暮山')
    await page.screenshot({ path: info.outputPath('same-turn-plan-input.png') })
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
  })
}
