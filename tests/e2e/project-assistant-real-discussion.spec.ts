import { beginAssistantPlan, selectAssistantSection } from './helpers/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { MemoryRecallSchema } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import { test, expect } from './helpers/orca-app'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './helpers/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(
  !realAssistantEnabled || process.env.PROJECT_ASSISTANT_E2E_SEMANTIC_MEMORY !== '1',
  'Requires the explicitly verified semantic MemoryCore development instance'
)

for (const round of [1, 2, 3]) {
  test(`recalls unconfirmed discussion across conversations and excludes it after context changes (${round})`, async ({
    orcaPage: page,
    electronApp
  }, info) => {
    test.setTimeout(900_000)
    await signInToProjectAssistant(page)
    const projectName = `Desktop discussion ${round} ${randomUUID().slice(0, 8)}`
    await createAssistantWorkspace(page, projectName)
    const context = page.getByRole('region', { name: 'Context', exact: true })
    const contextTab = page.getByRole('tab', { name: 'Context', exact: true })
    await contextTab.click()
    const background = 'We are exploring a desktop application for warehouse workers.'
    await context.getByRole('button', { name: 'Add context', exact: true }).click()
    await context.getByLabel('Context text').fill(background)
    await context.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()

    async function conversation(title: string) {
      await selectAssistantSection(page, 'Conversation')
      await page.getByRole('button', { name: 'New conversation', exact: true }).click()
      await page.getByLabel('Conversation title').fill(title)
      await page.getByRole('button', { name: 'Create', exact: true }).click()
    }
    async function answer() {
      const response = page
        .getByRole('log', { name: 'Messages', exact: true })
        .getByRole('article')
        .filter({ has: page.getByText('Assistant', { exact: true }) })
      const failure = page.getByRole('button', { name: 'Retry generation', exact: true })
      await expect(response.or(failure)).toBeVisible({ timeout: 300_000 })
      await expect(failure).not.toBeVisible()
      await expect(response).toHaveCount(1)
      return response.innerText()
    }
    const discussion =
      '仅讨论一个尚未决定的设想：让仓库人员通过蓝牙脚踏开关确认拣货，用短促振动反馈避免看屏幕。暂称为“萤火脚踏方案”。这不是已确认需求或决定，不要保存为正式背景，也不要创建候选背景。请只用一句中文说明它需要验证什么。'
    await conversation('A：未确认的讨论')
    await page.getByLabel('Message', { exact: true }).fill(discussion)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await answer()
    const origin = await page.evaluate(async (name) => {
      const projects = await window.api.projectAssistant.listProjects({ limit: 100 })
      if (projects.kind !== 'ok') {
        throw new Error('Cannot read projects')
      }
      const project = projects.value.items.find((item) => item.name === name)
      if (!project) {
        throw new Error('Missing discussion project')
      }
      const conversations = await window.api.projectAssistant.listConversations({
        projectId: project.id
      })
      if (conversations.kind !== 'ok') {
        throw new Error('Cannot read conversations')
      }
      const conversation = conversations.value.items.find(
        (item) => item.title === 'A：未确认的讨论'
      )
      if (!conversation) {
        throw new Error('Missing discussion conversation')
      }
      const messages = await window.api.projectAssistant.listMessages({
        conversationId: conversation.id
      })
      if (messages.kind !== 'ok') {
        throw new Error('Cannot read messages')
      }
      const message = messages.value.items.find((item) => item.author.kind === 'user')
      if (!message) {
        throw new Error('Missing discussion message')
      }
      return { projectId: project.id, conversationId: conversation.id, messageId: message.id }
    }, projectName)
    await contextTab.click()
    await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
    await expect(context.getByText(background, { exact: true })).toBeVisible()
    await expect(context).not.toContainText('萤火脚踏')
    await expect(context.getByText('Memory index is synchronized.', { exact: true })).toBeVisible({
      timeout: 180_000
    })
    await page.screenshot({ path: info.outputPath('discussion-index-ready.png') })

    for (const version of [1, 2]) {
      if (version === 2) {
        await contextTab.click()
        await context.getByRole('button', { name: 'Edit', exact: true }).click()
        await context
          .getByLabel('Context text')
          .fill(
            'Current confirmed scope: desktop keyboard input only; no additional hardware. Reassess previous discussions against this new scope.'
          )
        await context.getByRole('button', { name: 'Save context', exact: true }).click()
        await expect(context.getByText('Context version 2', { exact: true })).toBeVisible()
        await expect(
          context.getByText('Memory index is synchronized.', { exact: true })
        ).toBeVisible({ timeout: 180_000 })
      }
      await conversation(`新会话：背景 v${version}`)
      await beginAssistantPlan(page)
      const title = `讨论记忆核对 ${round} v${version}`
      await page.getByLabel('Plan title', { exact: true }).fill(title)
      await page
        .getByLabel('Plan request', { exact: true })
        .fill(
          version === 1
            ? '结合之前讨论过的仓库拣货蓝牙脚踏与振动反馈设想，写一份简短中文验证方案。明确区分已确认背景和未确认讨论，不得把历史讨论当成约束或已采纳决定。不要保存新背景。'
            : '仅依据当前项目背景，写一份简短中文验证方案。明确输入方式和硬件范围，不引用不属于当前背景版本的讨论，不保存新背景。'
        )
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      const response = await answer()
      await selectAssistantSection(page, 'Plans')
      const plans = page.getByRole('region', { name: 'Plans', exact: true })
      await plans.getByRole('button', { name: title, exact: true }).click()
      await plans.getByRole('button', { name: 'View generation input', exact: true }).click()
      const snapshot = page.getByRole('dialog', { name: 'Generation input', exact: true })
      await expect(snapshot).toContainText('Additional memory uses semantic recall.')
      const visibleInput = await snapshot.locator('pre').last().innerText()
      const line = visibleInput
        .split('\n')
        .find((entry) => entry.startsWith('{"kind":"project-data"'))
      if (!line) {
        throw new Error('Missing project data in visible generation input')
      }
      const input = z
        .object({
          memory: z.unknown(),
          context: z.object({
            version: z.number(),
            entries: z.array(z.object({ text: z.string() }))
          })
        })
        .parse(JSON.parse(line))
      const memory = MemoryRecallSchema.parse(input.memory)
      expect(input.context.version).toBe(version)
      expect(input.context.entries).toHaveLength(1)
      expect(memory.kind).toBe('available')
      if (version === 1) {
        const recalled = memory.records.find((record) => record.text === discussion)
        expect(recalled).toMatchObject({
          sources: [
            {
              kind: 'discussion',
              ...origin,
              contextVersion: 1,
              start: 0,
              end: discussion.length,
              author: { kind: 'user' }
            }
          ]
        })
        expect(input.context.entries[0]?.text).toBe(background)
        expect(response).toMatch(/未.*(确认|决定)|待.*确认|候选|假设/)
      } else {
        expect(
          memory.records.every((record) => record.sources.every((source) => !('kind' in source)))
        ).toBe(true)
        expect(visibleInput).not.toContain('萤火脚踏')
        expect(visibleInput).not.toContain(origin.messageId)
        expect(response).not.toContain('萤火脚踏')
      }
      const evidence = info.outputPath(`discussion-v${version}.json`)
      await writeFile(
        evidence,
        JSON.stringify({ projectName, origin, input, response, visibleInput }, null, 2)
      )
      await info.attach(`discussion-v${version}`, {
        path: evidence,
        contentType: 'application/json'
      })
      await page.screenshot({ path: info.outputPath(`discussion-v${version}.png`) })
      await snapshot.getByRole('button', { name: 'Close', exact: true }).click()
    }
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
  })
}
