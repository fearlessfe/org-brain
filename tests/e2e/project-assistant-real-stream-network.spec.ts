import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import { launchAssistantThroughNetworkProxy } from './desktop/electron-fixtures/project-assistant-network'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(
  !realAssistantEnabled || !realAssistantEnvironment.PROJECT_ASSISTANT_REALTIME_URL,
  'Requires real development services with private Realtime'
)

for (const mode of ['reset', 'silent'] as const) {
  test(`reconnects to the same generation after a ${mode} network outage`, async ({
    orcaPage: observer,
    electronApp
  }, info) => {
    // A silent stream exhausts its idle retries while a second client waits for the real turn to finish.
    test.setTimeout(360_000)
    const client = await launchAssistantThroughNetworkProxy(info)
    try {
      const page = client.page
      await signInToProjectAssistant(page)
      const name = `Desktop stream ${mode} ${randomUUID().slice(0, 8)}`
      await createAssistantWorkspace(page, name)
      await page.getByRole('button', { name: 'New room', exact: true }).click()
      await page.getByLabel('Room name').fill('生成期间断线恢复')
      await page.getByRole('button', { name: 'Create', exact: true }).click()
      await signInToProjectAssistant(observer)
      const conversationId = await observer.evaluate(async (projectName) => {
        const bridge = window.api.projectAssistant
        const projects = await bridge.listProjects({ limit: 100 })
        if (projects.kind !== 'ok') {
          throw new Error('Cannot inspect projects')
        }
        const project = projects.value.items.find((item) => item.name === projectName)
        if (!project) {
          throw new Error('Missing network test project')
        }
        const conversations = await bridge.listConversations({ projectId: project.id })
        if (conversations.kind !== 'ok' || conversations.value.items.length !== 1) {
          throw new Error('Missing network test conversation')
        }
        return conversations.value.items[0].id
      }, name)
      await page
        .getByLabel('Message', { exact: true })
        .fill(
          '请讨论桌面项目助手的十项验收步骤，每项说明具体操作和判断结果，约一千字。只是讨论，不要保存项目背景。'
        )
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(page.getByText('Generating…', { exact: true })).toBeVisible({ timeout: 60_000 })
      client.api.cut(mode)
      client.realtime.cut(mode)
      const before = await observer.evaluate(async (id) => {
        const bridge = window.api.projectAssistant
        const messages = await bridge.listMessages({ conversationId: id })
        if (messages.kind !== 'ok' || messages.value.items.length !== 1) {
          throw new Error('Expected one accepted user message before completion')
        }
        const turn = await bridge.getTurn({ turnId: messages.value.items[0].turnId })
        if (turn.kind !== 'ok') {
          throw new Error('Cannot inspect accepted turn')
        }
        return turn.value
      }, conversationId)
      expect(before.attempt.state.kind).toBe('streaming')
      expect(before.attempt.number).toBe(1)
      const draft = '断线期间尚未发送的下一条消息。'
      await page.getByLabel('Message', { exact: true }).fill(draft)
      const reconnect = page.getByRole('button', {
        name: 'Reconnect without regenerating',
        exact: true
      })
      await expect(reconnect).toBeVisible({ timeout: 150_000 })
      await expect(page.getByLabel('Message', { exact: true })).toHaveValue(draft)
      await page.screenshot({ path: info.outputPath(`stream-${mode}-offline.png`) })
      await expect
        .poll(
          async () => {
            const turn = await observer.evaluate(
              (turnId) => window.api.projectAssistant.getTurn({ turnId }),
              before.id
            )
            return turn.kind === 'ok' ? turn.value.attempt.state.kind : turn.kind
          },
          { timeout: 150_000, intervals: [1000, 3000] }
        )
        .toBe('completed')
      client.api.restore()
      client.realtime.restore()
      await reconnect.click()
      const log = page.getByRole('log', { name: 'Messages', exact: true })
      await expect(log.getByRole('article')).toHaveCount(2)
      await expect(log.getByText('Assistant', { exact: true })).toBeVisible()
      await expect(reconnect).toBeHidden()
      await expect(page.getByLabel('Message', { exact: true })).toHaveValue(draft)
      const after = await observer.evaluate(
        (turnId) => window.api.projectAssistant.getTurn({ turnId }),
        before.id
      )
      expect(after).toMatchObject({
        kind: 'ok',
        value: {
          id: before.id,
          attempt: { id: before.attempt.id, number: 1, state: { kind: 'completed' } }
        }
      })
      const path = info.outputPath('same-generation.json')
      await writeFile(path, JSON.stringify({ before, after }, null, 2))
      await info.attach('same-generation', {
        path,
        contentType: 'application/json'
      })
      await page.screenshot({ path: info.outputPath(`stream-${mode}-recovered.png`) })
      for (const app of [client.app, electronApp]) {
        expect(
          await app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some((window) => window.isVisible())
          )
        ).toBe(false)
      }
    } finally {
      await client.dispose()
    }
  })
}
