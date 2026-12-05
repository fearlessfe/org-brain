import {
  openAssistantWorkspaceDetails,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import {
  beginAssistantWorkspace,
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace,
  openAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(
  !realAssistantEnabled || process.env.PROJECT_ASSISTANT_E2E_SEMANTIC_MEMORY !== '1',
  'Requires real Auth, business persistence and the verified MemoryCore development instance'
)

test('creates a name-only workspace, keeps its memory after rename and isolates equal names', async ({
  orcaPage: page,
  electronApp
}, info) => {
  // The remote memory index must synchronize before the rename and isolation checks can proceed.
  test.setTimeout(180_000)
  await signInToProjectAssistant(page)
  const name = `Workspace context ${randomUUID().slice(0, 8)}`
  await beginAssistantWorkspace(page)
  const nameInput = page.getByLabel('Workspace name', { exact: true })
  const form = page.locator('form').filter({ has: nameInput })
  await expect(form.locator('input, textarea, select')).toHaveCount(1)
  await nameInput.fill(name)
  await form.getByRole('button', { name: 'Create', exact: true }).click()
  await expect(page.getByRole('button', { name: 'Switch workspace', exact: true })).toHaveText(name)
  const workspace = await page.evaluate(async (name) => {
    const result = await window.api.projectAssistant.listProjects({ limit: 100 })
    if (result.kind === 'error') {
      throw new Error(result.error.code)
    }
    const workspace = result.value.items.find((item) => item.name === name)
    if (!workspace) {
      throw new Error('Created workspace missing')
    }
    return workspace
  }, name)
  expect(workspace.description).toBe('')

  await selectAssistantSection(page, 'Context')
  const context = page.getByRole('region', { name: 'Context', exact: true })
  await expect(context.getByText('Context version 0', { exact: true })).toBeVisible()
  await expect(context.getByText('No saved context in this version.')).toBeVisible()
  const text = '本工作空间用于整理线上课程的目标、约束和方案。首期只提供录播课程，不做直播。'
  await context.getByRole('button', { name: 'Add context', exact: true }).click()
  await context.getByLabel('Context text').fill(text)
  await context.getByRole('button', { name: 'Save context', exact: true }).click()
  await expect(context.getByText('Context saved as version 1.')).toBeVisible()
  await expect(context.getByText('Memory index is synchronized.', { exact: true })).toBeVisible({
    timeout: 60_000
  })

  const renamed = `${name} renamed`
  await openAssistantWorkspaceDetails(page)
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await page.getByLabel('Workspace name', { exact: true }).fill(renamed)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByRole('heading', { name: renamed, exact: true })).toBeVisible()
  await expect(context.getByText(text, { exact: true })).toBeVisible()
  await context.getByRole('button', { name: 'Check memory status', exact: true }).click()
  await expect(context.getByText('Memory index is synchronized.', { exact: true })).toBeVisible()

  await createAssistantWorkspace(page, renamed)
  await selectAssistantSection(page, 'Context')
  await expect(context.getByText('Context version 0', { exact: true })).toBeVisible()
  await expect(context.getByText(text, { exact: true })).toHaveCount(0)
  const duplicates = await page.evaluate(async (name) => {
    const result = await window.api.projectAssistant.listProjects({ limit: 100 })
    if (result.kind === 'error') {
      throw new Error(result.error.code)
    }
    return result.value.items.filter((item) => item.name === name)
  }, renamed)
  expect(duplicates).toHaveLength(2)
  expect(new Set(duplicates.map((item) => item.id)).size).toBe(2)
  expect(duplicates.find((item) => item.id === workspace.id)?.contextVersion).toBe(1)

  const emptyName = `${name} empty`
  await openAssistantWorkspaceDetails(page)
  await page.getByRole('button', { name: 'Rename', exact: true }).click()
  await page.getByLabel('Workspace name', { exact: true }).fill(emptyName)
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await openAssistantWorkspace(page, renamed)
  await selectAssistantSection(page, 'Context')
  await expect(context.getByText(text, { exact: true })).toBeVisible()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
  await page.screenshot({ path: info.outputPath('workspace-context.png') })
})
