import {
  beginAssistantPlan,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import type { Page } from '@stablyai/playwright-test'
import { z } from 'zod'
import { withRejectedClientWrite } from '../../cloud/apps/project-assistant/test-support/client-write-fault'
import { readClientTurnAudit } from '../../cloud/apps/project-assistant/test-support/client-turn-audit'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import {
  realAssistantEnabled,
  realAssistantEnvironment,
  signInToProjectAssistant,
  createAssistantWorkspace
} from './desktop/electron-fixtures/project-assistant-real-environment'

test.use({ seedTestRepo: false, orcaAppExtraEnv: realAssistantEnvironment })
const configPath = process.env.PROJECT_ASSISTANT_E2E_PLAN_SAVE_CONFIG
test.skip(
  !realAssistantEnabled || !configPath,
  'Requires real services and plan save fault configuration'
)

async function inspectPlanSave(
  page: Page,
  identity: { projectId: string; conversationId: string }
) {
  return page.evaluate(async ({ projectId, conversationId }) => {
    const api = window.api.projectAssistant
    const messages = await api.listMessages({ conversationId })
    const plans = await api.listPlans({ projectId })
    const context = await api.getContext({ projectId })
    if (messages.kind !== 'ok' || plans.kind !== 'ok' || context.kind !== 'ok') {
      throw new Error('Cannot inspect plan save')
    }
    const source = messages.value.items.findLast((item) => item.author.kind === 'user')
    if (!source) {
      throw new Error('Missing plan request')
    }
    const turn = await api.getTurn({ turnId: source.turnId })
    if (turn.kind !== 'ok') {
      throw new Error('Cannot inspect plan turn')
    }
    if (plans.value.items.length > 1) {
      throw new Error('Unexpected duplicate plan')
    }
    const plan = plans.value.items[0]
    const versions = plan ? await api.listPlanVersions({ planId: plan.id }) : null
    if (versions && versions.kind !== 'ok') {
      throw new Error('Cannot inspect plan versions')
    }
    return {
      source,
      messages: messages.value.items,
      plans: plans.value.items,
      versions: versions?.value.items ?? [],
      context: context.value,
      turn: turn.value
    }
  }, identity)
}

for (const scenario of ['new plan', 'revision'] as const) {
  test(`recovers from final plan save failure: ${scenario}`, async ({
    orcaPage: page,
    electronApp
  }, info) => {
    // The real backend must generate through a failed final write, then generate again on retry.
    test.setTimeout(600_000)
    if (!configPath) {
      throw new Error('Missing plan save fault configuration')
    }
    const config = z
      .object({ databaseUrl: z.string().url() })
      .parse(JSON.parse(await readFile(configPath, 'utf8')))
    await signInToProjectAssistant(page)
    const projectName = `Desktop plan failure ${scenario} ${randomUUID().slice(0, 8)}`
    await createAssistantWorkspace(page, projectName)
    await selectAssistantSection(page, 'Context')
    const context = page.getByRole('region', { name: 'Context', exact: true })
    await context.getByRole('button', { name: 'Add context', exact: true }).click()
    await context
      .getByLabel('Context text')
      .fill('项目代号是云帆，首版仅提供在线网页，不提供桌面安装包。')
    await context.getByRole('button', { name: 'Save context', exact: true }).click()
    await expect(context.getByText('Context version 1', { exact: true })).toBeVisible()
    await selectAssistantSection(page, 'Conversation')
    await page.getByRole('button', { name: 'New room', exact: true }).click()
    await page.getByLabel('Room name').fill('方案保存失败恢复')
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
        throw new Error('Test project not in first 100 projects')
      }
      const conversations = await api.listConversations({ projectId: project.id })
      if (conversations.kind !== 'ok' || conversations.value.items.length !== 1) {
        throw new Error('Expected one test conversation')
      }
      return {
        projectId: project.id,
        subject: session.value.subject,
        conversationId: conversations.value.items[0].id
      }
    }, projectName)
    const title = '云帆网页交付方案'
    const request =
      '依据已保存背景，写一份三百字以内的交付方案，包含三项实施步骤和验收标准。不要增加或修改项目背景。'
    await beginAssistantPlan(page)
    await page.getByLabel('Plan title', { exact: true }).fill(title)
    await page.getByLabel('Plan request', { exact: true }).fill(request)
    const log = page.getByRole('log', { name: 'Messages', exact: true })
    const answers = log
      .getByRole('article')
      .filter({ has: page.getByText('Assistant', { exact: true }) })
    const retry = page.getByRole('button', { name: 'Retry generation', exact: true })
    const plans = page.getByRole('region', { name: 'Plans', exact: true })
    const previous = scenario === 'revision' ? 1 : 0
    let original: Awaited<ReturnType<typeof inspectPlanSave>> | null = null
    const revision =
      '保留原范围，把方案改为两个阶段，每阶段写一条验收标准，总字数三百字以内；不要修改背景。'
    if (scenario === 'revision') {
      await page.getByRole('button', { name: 'Send', exact: true }).click()
      await expect(answers.first().or(retry)).toBeVisible({ timeout: 300_000 })
      await expect(retry).toBeHidden()
      original = await inspectPlanSave(page, identity)
      expect(original.versions).toHaveLength(1)
      await selectAssistantSection(page, 'Plans')
      await plans.getByRole('button', { name: title, exact: true }).click()
      await expect(plans.getByText('Plan v1 · context v1', { exact: true })).toBeVisible()
      await plans.getByRole('button', { name: 'Revise this version', exact: true }).click()
      await page.getByLabel('Revision request', { exact: true }).fill(revision)
    }
    const fault = await withRejectedClientWrite(
      { ...config, ...identity, projectName, target: 'plan' },
      async () => {
        await page.getByRole('button', { name: 'Send', exact: true }).click()
        await expect(answers.nth(previous).or(retry)).toBeVisible({ timeout: 300_000 })
        await expect(retry).toBeVisible()
        await expect(answers).toHaveCount(previous)
        await expect(
          page.getByText('Generation failed. Partial output is retained.', { exact: true })
        ).toBeVisible()
        await retry.scrollIntoViewIfNeeded()
        await page.screenshot({ path: info.outputPath('plan-save-failed.png') })
      }
    )
    expect(fault.rejectedWrites).toBe(1)
    const failed = await inspectPlanSave(page, identity)
    expect(failed.context.version).toBe(1)
    expect(failed.messages).toHaveLength(previous * 2 + 1)
    expect(failed.source.text).toBe(scenario === 'revision' ? revision : request)
    expect(failed.turn.attempt).toMatchObject({
      number: 1,
      state: { kind: 'failed', error: { code: 'service-unavailable' } }
    })
    expect(failed.versions).toEqual(original?.versions ?? [])
    expect(failed.plans).toEqual(original?.plans ?? [])
    const audit = await readClientTurnAudit({
      ...config,
      ...identity,
      projectName,
      turnId: failed.turn.id
    })
    const checkpoint = audit.events.findLast((event) => event.event.kind === 'checkpoint')
    if (!checkpoint || checkpoint.event.kind !== 'checkpoint') {
      throw new Error('Missing generated plan text')
    }
    expect(checkpoint.event.text.length).toBeGreaterThan(0)
    expect(audit.events.at(-1)?.event).toMatchObject({ kind: 'state', state: { kind: 'failed' } })
    await writeFile(
      info.outputPath('failed-plan-save.json'),
      JSON.stringify({ projectName, fault, original, failed, audit }, null, 2)
    )
    await selectAssistantSection(page, 'Plans')
    if (scenario === 'revision') {
      await plans.getByRole('button', { name: title, exact: true }).click()
      await expect(plans.getByText('Plan v1 · context v1', { exact: true })).toBeVisible()
      await expect(plans.getByRole('button', { name: 'v2', exact: true })).toBeHidden()
    } else {
      await expect(plans.getByRole('button', { name: title, exact: true })).toBeHidden()
    }
    await selectAssistantSection(page, 'Conversation')
    await retry.click()
    await expect(retry).toBeHidden()
    await expect(answers.nth(previous).or(retry)).toBeVisible({ timeout: 300_000 })
    await expect(retry).toBeHidden()
    const completed = await inspectPlanSave(page, identity)
    expect(completed.source).toEqual(failed.source)
    expect(completed.turn.id).toBe(failed.turn.id)
    expect(completed.turn.attempt).toMatchObject({ number: 2, state: { kind: 'completed' } })
    expect(completed.messages).toHaveLength((previous + 1) * 2)
    expect(completed.context).toEqual(failed.context)
    expect(completed.plans).toHaveLength(1)
    expect(completed.plans[0].currentVersion).toBe(previous + 1)
    expect(completed.versions).toHaveLength(previous + 1)
    if (original) {
      expect(completed.versions.find((version) => version.version === 1)).toEqual(
        original.versions[0]
      )
    }
    expect(completed.versions.find((version) => version.version === previous + 1)).toMatchObject({
      attemptId: completed.turn.attempt.id,
      contextVersion: 1
    })
    await writeFile(info.outputPath('recovered-plan-save.json'), JSON.stringify(completed, null, 2))
    await selectAssistantSection(page, 'Plans')
    await plans.getByRole('button', { name: title, exact: true }).click()
    await expect(
      plans.getByText(`Plan v${previous + 1} · context v1`, { exact: true })
    ).toBeVisible()
    await page.screenshot({ path: info.outputPath('plan-save-recovered.png') })
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
  })
}
