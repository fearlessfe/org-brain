import { randomUUID } from 'node:crypto'
import { MemoryRecallSchema } from '@orca-cloud/project-assistant-contract'
import { z } from 'zod'
import { test, expect } from './helpers/orca-app'
import { waitForProjectAssistantAnswer } from './helpers/project-assistant-generation'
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

test('uses sourced semantic memory, removes deleted context, and reindexes a restored version', async ({
  orcaPage: page,
  electronApp
}, info) => {
  test.setTimeout(900_000)
  await signInToProjectAssistant(page)
  await createAssistantWorkspace(page, `Desktop memory ${randomUUID().slice(0, 8)}`)
  const background =
    'The desktop application must remain usable without internet access. Store changes on the device and upload them when connectivity returns.'
  await page.getByRole('tab', { name: 'Context', exact: true }).click()
  const context = page.getByRole('region', { name: 'Context', exact: true })
  await context.getByRole('button', { name: 'Add context', exact: true }).click()
  await context.getByLabel('Context text').fill(background)
  await context.getByRole('button', { name: 'Save context', exact: true }).click()
  await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
  let firstRecordId: string | undefined

  for (const version of [1, 2, 3]) {
    if (version === 2) {
      await page.getByRole('tab', { name: 'Context', exact: true }).click()
      await context.getByRole('button', { name: 'Delete', exact: true }).click()
      await expect(
        context.getByText('No saved context in this version.', { exact: true })
      ).toBeVisible()
    }
    if (version === 3) {
      await page.getByRole('tab', { name: 'Context', exact: true }).click()
      await context.getByLabel('Historical version').fill('1')
      await context.getByRole('button', { name: 'View version', exact: true }).click()
      await context.getByRole('button', { name: 'Restore version 1 as a new version' }).click()
      await expect(context.getByText('Context version 3', { exact: true })).toBeVisible()
    }
    await page.getByRole('tab', { name: 'Conversation', exact: true }).click()
    await page.getByRole('button', { name: 'New conversation', exact: true }).click()
    await page.getByLabel('Conversation title').fill(`记忆核对 v${version}`)
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    await page.getByRole('button', { name: 'Generate a plan', exact: true }).click()
    const title = `语义记忆方案 v${version}`
    await page.getByLabel('Plan title', { exact: true }).fill(title)
    await page
      .getByLabel('Plan request', { exact: true })
      .fill(
        '请根据当前提供的背景，用简短中文方案说明：断网时如何保持可用，恢复连接后怎样处理本机改动？没有已确认背景时请明确列为假设。不要保存新的背景。'
      )
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await waitForProjectAssistantAnswer(page, info, 0)
    await page.getByRole('tab', { name: 'Plans', exact: true }).click()
    const plans = page.getByRole('region', { name: 'Plans', exact: true })
    await plans.getByRole('button', { name: title, exact: true }).click()
    await plans.getByRole('button', { name: 'View generation input', exact: true }).click()
    const snapshot = page.getByRole('dialog', { name: 'Generation input', exact: true })
    await expect(snapshot).toContainText('Additional memory uses semantic recall.')
    const visibleInput = await snapshot.locator('pre').last().innerText()
    const projectLine = visibleInput
      .split('\n')
      .find((line) => line.startsWith('{"kind":"project-data"'))
    if (!projectLine) {
      throw new Error('Generation input did not expose project data')
    }
    const input = z
      .object({
        memory: z.unknown(),
        context: z.object({ version: z.number(), entries: z.array(z.object({ id: z.string() })) })
      })
      .parse(JSON.parse(projectLine))
    const memory = MemoryRecallSchema.parse(input.memory)
    expect(input.context.version).toBe(version)
    expect(memory.kind).toBe('available')
    if (version === 2) {
      expect(memory.records).toEqual([])
      expect(input.context.entries).toEqual([])
      expect(visibleInput).not.toContain(background)
    } else {
      expect(memory.records).toHaveLength(1)
      expect(memory.records[0]).toMatchObject({
        text: background,
        sources: [
          {
            contextVersion: version,
            entryId: input.context.entries[0]?.id,
            source: { kind: 'manual' }
          }
        ]
      })
      if (version === 1) {
        firstRecordId = memory.records[0]?.recordId
      } else {
        expect(memory.records[0]?.recordId).not.toBe(firstRecordId)
      }
    }
    await page.screenshot({ path: info.outputPath(`semantic-memory-v${version}.png`) })
    await snapshot.getByRole('button', { name: 'Close', exact: true }).click()
  }
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
})
