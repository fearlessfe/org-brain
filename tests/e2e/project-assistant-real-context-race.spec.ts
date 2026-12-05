import {
  beginAssistantPlan,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import { createRestartSession } from './desktop/electron-fixtures/orca-restart'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(!realAssistantEnabled, 'Requires real project assistant development services')

for (const round of [1, 2, 3]) {
  test(`rejects a plan overtaken by another client's context edit and retries with current input (${round})`, async ({
    orcaPage: page,
    electronApp
  }, info) => {
    // Two signed-in clients race a context edit against generation, then wait for a second generation to finish.
    test.setTimeout(720_000)
    await signInToProjectAssistant(page)
    const name = `Desktop context race ${round} ${randomUUID().slice(0, 8)}`
    await createAssistantWorkspace(page, name)
    const oldContext = '已确认范围：仅交付桌面客户端，必须支持离线使用。旧代号为霜叶桌面。'
    const newContext =
      '已确认范围：仅交付在线 Web 网页，使用浏览器访问。不开发桌面客户端，不支持离线使用。新代号为晴川网页。'
    await selectAssistantSection(page, 'Context')
    const context = page.getByRole('region', { name: 'Context', exact: true })
    await context.getByRole('button', { name: 'Add context', exact: true }).click()
    await context.getByLabel('Context text').fill(oldContext)
    await context.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
    await selectAssistantSection(page, 'Conversation')
    await page.getByRole('button', { name: 'New room', exact: true }).click()
    await page.getByLabel('Room name').fill('背景变更期间生成方案')
    await page.getByRole('button', { name: 'Create', exact: true }).click()

    const identity = await page.evaluate(async (projectName) => {
      const api = window.api.projectAssistant
      const projects = await api.listProjects({ limit: 100 })
      if (projects.kind !== 'ok') {
        throw new Error('Cannot inspect projects')
      }
      const project = projects.value.items.find((item) => item.name === projectName)
      if (!project) {
        throw new Error('Missing context race project')
      }
      const conversations = await api.listConversations({ projectId: project.id })
      if (conversations.kind !== 'ok' || conversations.value.items.length !== 1) {
        throw new Error('Expected one context race conversation')
      }
      return { projectId: project.id, conversationId: conversations.value.items[0].id }
    }, name)
    const second = createRestartSession(info, realAssistantEnvironment)
    const companion = await second.launch()
    try {
      await signInToProjectAssistant(companion.page)
      await companion.page.getByRole('button', { name, exact: true }).click()
      await selectAssistantSection(companion.page, 'Context')
      const otherContext = companion.page.getByRole('region', {
        name: 'Context',
        exact: true
      })
      await otherContext.getByRole('button', { name: 'Edit', exact: true }).click()
      await otherContext.getByLabel('Context text').fill(newContext)

      const title = '当前范围交付与验收方案'
      await beginAssistantPlan(page)
      await page.getByLabel('Plan title', { exact: true }).fill(title)
      await page
        .getByLabel('Plan request', { exact: true })
        .fill(
          '仅依据当前已确认背景，用中文编写约一千字的交付方案，包含范围、架构、八项验收操作与判定标准。开头写明当前项目代号、交付形态和联网要求，不修改项目背景。'
        )
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(page.getByText('Generating…', { exact: true })).toBeVisible({ timeout: 120_000 })
      const before = await page.evaluate(async ({ conversationId }) => {
        const api = window.api.projectAssistant
        const messages = await api.listMessages({ conversationId })
        if (messages.kind !== 'ok' || messages.value.items.length !== 1) {
          throw new Error('Expected exactly one accepted request')
        }
        const turn = await api.getTurn({ turnId: messages.value.items[0].turnId })
        if (turn.kind !== 'ok' || turn.value.attempt.state.kind !== 'streaming') {
          throw new Error('Expected a real streaming attempt before the edit')
        }
        const snapshot = await api.getSnapshot({ snapshotId: turn.value.attempt.state.snapshotId })
        if (snapshot.kind !== 'ok') {
          throw new Error('Cannot inspect old generation input')
        }
        return { turn: turn.value, snapshot: snapshot.value, message: messages.value.items[0] }
      }, identity)
      expect(before.snapshot.context.version).toBe(1)
      expect(before.snapshot.context.entries.map((entry) => entry.text)).toEqual([oldContext])
      await writeFile(
        info.outputPath('streaming-input.json'),
        JSON.stringify({ name, before }, null, 2)
      )
      await otherContext.getByRole('button', { name: 'Save context', exact: true }).click()
      await expect(otherContext.getByText('Context version 2', { exact: true })).toBeVisible()
      const retry = page.getByRole('button', { name: 'Retry generation', exact: true })
      const messages = page.getByRole('log', { name: 'Messages', exact: true })
      const answer = messages.getByRole('article').filter({
        has: page.getByText('Assistant', { exact: true })
      })
      await expect(retry.or(answer)).toBeVisible({ timeout: 300_000 })
      await expect(answer).toBeHidden()
      await expect(retry).toBeVisible()
      await expect(page.getByRole('alert')).toContainText('This content changed in another window')
      const failed = await page.evaluate(
        async ({ projectId, turnId }) => ({
          turn: await window.api.projectAssistant.getTurn({ turnId }),
          plans: await window.api.projectAssistant.listPlans({ projectId })
        }),
        { projectId: identity.projectId, turnId: before.turn.id }
      )
      expect(failed.turn).toMatchObject({
        kind: 'ok',
        value: {
          id: before.turn.id,
          attempt: {
            id: before.turn.attempt.id,
            number: 1,
            state: { kind: 'failed', error: { code: 'version-conflict' } }
          }
        }
      })
      expect(failed.plans).toMatchObject({ kind: 'ok', value: { items: [] } })
      await page.screenshot({ path: info.outputPath('stale-generation-rejected.png') })
      await writeFile(
        info.outputPath('before-retry.json'),
        JSON.stringify({ name, before, failed }, null, 2)
      )

      await retry.click()
      await expect(retry).toBeHidden()
      await expect(answer.or(retry)).toBeVisible({ timeout: 300_000 })
      await expect(retry).toBeHidden()
      await expect(messages.getByRole('article')).toHaveCount(2)
      await expect(answer).toContainText('晴川')
      await expect(answer).not.toContainText('霜叶')
      const after = await page.evaluate(
        async ({ projectId, conversationId, turnId }) => {
          const api = window.api.projectAssistant
          const turn = await api.getTurn({ turnId })
          const messages = await api.listMessages({ conversationId })
          const plans = await api.listPlans({ projectId })
          if (plans.kind !== 'ok' || plans.value.items.length !== 1) {
            throw new Error('Expected exactly one completed plan')
          }
          const plan = await api.getPlanVersion({ planId: plans.value.items[0].id, version: 1 })
          if (plan.kind !== 'ok') {
            throw new Error('Cannot inspect completed plan')
          }
          const snapshot = await api.getSnapshot({ snapshotId: plan.value.snapshotId })
          if (snapshot.kind !== 'ok') {
            throw new Error('Cannot inspect retry input')
          }
          return { turn, messages, plan: plan.value, snapshot: snapshot.value }
        },
        { ...identity, turnId: before.turn.id }
      )
      expect(after.turn).toMatchObject({
        kind: 'ok',
        value: {
          id: before.turn.id,
          attempt: { number: 2, state: { kind: 'completed' } }
        }
      })
      expect(after.messages.kind).toBe('ok')
      if (after.messages.kind !== 'ok') {
        throw new Error('Cannot inspect final messages')
      }
      expect(after.messages.value.items.filter((item) => item.author.kind === 'user')).toEqual([
        before.message
      ])
      expect(after.plan.contextVersion).toBe(2)
      expect(after.snapshot.context.entries.map((entry) => entry.text)).toEqual([newContext])
      expect(after.snapshot.context.version).toBe(2)
      expect(after.snapshot.history).toEqual([])
      expect(after.snapshot.currentMessage.id).toBe(before.message.id)
      expect(JSON.stringify(after.snapshot.input)).not.toContain('霜叶')
      expect(after.snapshot.attemptId).not.toBe(before.snapshot.attemptId)
      await selectAssistantSection(page, 'Plans')
      const plans = page.getByRole('region', { name: 'Plans', exact: true })
      await plans.getByRole('button', { name: title, exact: true }).click()
      await plans.getByRole('button', { name: 'View generation input', exact: true }).click()
      const dialog = page.getByRole('dialog', { name: 'Generation input', exact: true })
      await expect(dialog).toContainText(newContext)
      await expect(dialog).not.toContainText('霜叶')
      await page.screenshot({ path: info.outputPath('retry-current-generation-input.png') })
      await writeFile(info.outputPath('after-retry.json'), JSON.stringify({ name, after }, null, 2))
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
}
