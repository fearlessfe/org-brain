import { selectAssistantSection } from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import { withRevokedClientProject } from '../../cloud/apps/project-assistant/test-support/client-membership'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace,
  openAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
test.skip(
  !realAssistantEnabled || !process.env.PROJECT_ASSISTANT_E2E_MEMBERSHIP_CONFIG,
  'Requires explicit isolated membership fault-injection configuration'
)

test('clears the open project after real membership revocation without signing out the account', async ({
  orcaPage: page,
  electronApp
}, info) => {
  // The live membership change must propagate to the open desktop session.
  test.setTimeout(120_000)
  const configPath = process.env.PROJECT_ASSISTANT_E2E_MEMBERSHIP_CONFIG
  if (!configPath) {
    throw new Error('Missing membership fixture configuration')
  }
  const config = z
    .object({ databaseUrl: z.string().url() })
    .parse(JSON.parse(await readFile(configPath, 'utf8')))
  await signInToProjectAssistant(page)
  const projectName = `Desktop access ${randomUUID().slice(0, 8)}`
  await createAssistantWorkspace(page, projectName)
  await selectAssistantSection(page, 'Context')
  const context = page.getByRole('region', { name: 'Context', exact: true })
  await context.getByRole('button', { name: 'Add context', exact: true }).click()
  const text = `Only the authorized project member may view this background: ${randomUUID()}`
  await context.getByLabel('Context text').fill(text)
  await context.getByRole('button', { name: 'Save context', exact: true }).click()
  await expect(context.getByText(text, { exact: true })).toBeVisible()
  await context.getByRole('button', { name: 'Edit', exact: true }).click()
  await context.getByLabel('Context text').fill('Unsent draft in the revoked project')
  const identity = await page.evaluate(async (name) => {
    const session = await window.api.projectAssistant.getSession({})
    const projects = await window.api.projectAssistant.listProjects({ limit: 100 })
    if (
      session.kind !== 'ok' ||
      typeof session.value !== 'object' ||
      session.value === null ||
      !('kind' in session.value) ||
      session.value.kind !== 'signed-in' ||
      !('subject' in session.value) ||
      typeof session.value.subject !== 'string' ||
      projects.kind !== 'ok'
    ) {
      throw new Error('Missing signed-in project')
    }
    const project = projects.value.items.find((item) => item.name === name)
    if (!project) {
      throw new Error('Test project was not in the first 100 projects')
    }
    return { projectId: project.id, subject: session.value.subject }
  }, projectName)
  await withRevokedClientProject({ ...config, ...identity, projectName }, async () => {
    await expect(page.getByRole('heading', { name: projectName, exact: true })).toBeHidden({
      timeout: 40_000
    })
    await expect(context).toBeHidden()
    await expect(page.getByText(text, { exact: true })).toBeHidden()
    await expect(page.getByLabel('Context text')).toBeHidden()
    await expect(page.getByRole('alert')).toBeVisible()
    const picker = page.getByRole('button', { name: 'Switch workspace', exact: true })
    await expect(picker).not.toHaveText(projectName)
    const denied = await page.evaluate(
      (projectId) => window.api.projectAssistant.getContext({ projectId }),
      identity.projectId
    )
    expect(denied).toMatchObject({ kind: 'error', error: { code: 'not-found' } })
    await page.screenshot({ path: info.outputPath('membership-revoked.png') })
  })
  await page.reload()
  await page.getByRole('button', { name: 'Jiesheng', exact: true }).click()
  await openAssistantWorkspace(page, projectName)
  await selectAssistantSection(page, 'Context')
  await expect(context.getByText(text, { exact: true })).toBeVisible()
  await expect(context.getByLabel('Context text')).toBeHidden()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
  const evidence = info.outputPath('membership-flow.json')
  await writeFile(
    evidence,
    JSON.stringify(
      {
        projectName,
        ...identity,
        revokedReadRejected: true,
        loadedDataAndDraftCleared: true,
        accountStayedSignedIn: true,
        membershipRestored: true
      },
      null,
      2
    )
  )
  await info.attach('membership-flow', { path: evidence, contentType: 'application/json' })
})
