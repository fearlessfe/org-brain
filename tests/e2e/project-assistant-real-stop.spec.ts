import {
  beginAssistantPlan,
  selectAssistantSection
} from './desktop/electron-fixtures/project-assistant-navigation'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'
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
test.skip(
  !realAssistantEnabled || !process.env.PROJECT_ASSISTANT_E2E_TURN_AUDIT_CONFIG,
  'Requires real services and explicit read-only turn audit configuration'
)

for (const phase of ['extracting', 'streaming'] as const) {
  test(`stops during ${phase}, retries once and rejects a stop for the old attempt`, async ({
    orcaPage: page,
    electronApp
  }, info) => {
    // The test waits for the selected generation phase before stopping and runs a new attempt to completion.
    test.setTimeout(600_000)
    const configPath = process.env.PROJECT_ASSISTANT_E2E_TURN_AUDIT_CONFIG
    if (!configPath) {
      throw new Error('Missing turn audit configuration')
    }
    const config = z
      .object({ databaseUrl: z.string().url() })
      .parse(JSON.parse(await readFile(configPath, 'utf8')))
    await signInToProjectAssistant(page)
    const name = `Desktop stop ${phase} ${randomUUID().slice(0, 8)}`
    await createAssistantWorkspace(page, name)
    await page.getByRole('button', { name: 'New room', exact: true }).click()
    await page.getByLabel('Room name').fill('分阶段停止并重试')
    await page.getByRole('button', { name: 'Create', exact: true }).click()
    const identity = await page.evaluate(async (name) => {
      const api = window.api.projectAssistant
      const session = await api.getSession({})
      const projects = await api.listProjects({ limit: 100 })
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
        throw new Error('Cannot inspect signed-in project')
      }
      const project = projects.value.items.find((item) => item.name === name)
      if (!project) {
        throw new Error('Test project was not in the first 100 projects')
      }
      const conversations = await api.listConversations({ projectId: project.id })
      if (conversations.kind !== 'ok' || conversations.value.items.length !== 1) {
        throw new Error('Expected one cancellation test conversation')
      }
      return {
        projectId: project.id,
        subject: session.value.subject,
        conversationId: conversations.value.items[0].id
      }
    }, name)
    const title = '溪桥在线网页实施方案'
    await beginAssistantPlan(page)
    await page.getByLabel('Plan title', { exact: true }).fill(title)
    const request =
      '请记住：项目代号是溪桥，首版仅提供在线网页。请依据保存的背景编写约一千五百字实施方案，列明实施步骤和十项验收操作与判定标准。'
    await page.getByLabel('Plan request', { exact: true }).fill(request)
    await page.getByRole('button', { name: 'Send', exact: true }).click()
    await expect(
      page.getByText(phase === 'extracting' ? 'Preparing context…' : 'Generating…', { exact: true })
    ).toBeVisible({ timeout: 120_000 })
    const turnId = await page.evaluate(async ({ conversationId }) => {
      const result = await window.api.projectAssistant.listMessages({ conversationId })
      if (result.kind !== 'ok' || result.value.items.length !== 1) {
        throw new Error('Expected one accepted cancellation request')
      }
      return result.value.items[0].turnId
    }, identity)
    if (phase === 'streaming') {
      await expect
        .poll(
          async () => {
            const result = await page.evaluate(
              (turnId) => window.api.projectAssistant.getTurn({ turnId }),
              turnId
            )
            return (
              result.kind === 'ok' &&
              result.value.attempt.state.kind === 'streaming' &&
              result.value.attempt.state.checkpoint > 0
            )
          },
          { timeout: 180_000, intervals: [100, 300] }
        )
        .toBe(true)
    }
    const before = await page.evaluate(
      (turnId) => window.api.projectAssistant.getTurn({ turnId }),
      turnId
    )
    expect(before).toMatchObject({
      kind: 'ok',
      value: { attempt: { number: 1, state: { kind: phase } } }
    })
    if (before.kind !== 'ok') {
      throw new Error('Cannot inspect active attempt')
    }
    await page.getByRole('button', { name: 'Stop', exact: true }).click()
    await expect(
      page.getByText('Stopped. Partial output is not a completed answer.', { exact: true })
    ).toBeVisible()
    const receipt = page.getByText('Context saved as version 1.', { exact: true })
    if (phase === 'streaming') {
      await expect(receipt).toBeVisible()
      await expect(
        page.getByText('Your context was saved. This answer did not finish.', { exact: true })
      ).toBeVisible()
    } else {
      await expect(receipt).toBeHidden()
    }
    const stopped = await page.evaluate(
      async ({ projectId, conversationId, turnId }) => ({
        turn: await window.api.projectAssistant.getTurn({ turnId }),
        context: await window.api.projectAssistant.getContext({ projectId }),
        messages: await window.api.projectAssistant.listMessages({ conversationId }),
        proposals: await window.api.projectAssistant.listProposals({ projectId }),
        plans: await window.api.projectAssistant.listPlans({ projectId })
      }),
      { ...identity, turnId }
    )
    expect(stopped.turn).toMatchObject({
      kind: 'ok',
      value: { attempt: { id: before.value.attempt.id, state: { kind: 'cancelled' } } }
    })
    expect(stopped.context).toMatchObject({
      kind: 'ok',
      value: { version: phase === 'extracting' ? 0 : 1 }
    })
    expect(stopped.plans).toMatchObject({ kind: 'ok', value: { items: [] } })
    expect(stopped.proposals).toMatchObject({ kind: 'ok', value: { items: [] } })
    if (stopped.messages.kind !== 'ok') {
      throw new Error('Cannot inspect stopped messages')
    }
    expect(stopped.messages.value.items).toHaveLength(1)
    const retry = page.getByRole('button', { name: 'Retry generation', exact: true })
    await retry.scrollIntoViewIfNeeded()
    await page.screenshot({ path: info.outputPath(`stopped-${phase}.png`) })
    await writeFile(
      info.outputPath('stopped.json'),
      JSON.stringify({ name, before, stopped }, null, 2)
    )
    await retry.click()
    await expect(retry).toBeHidden()
    const restarted = await page.evaluate(
      (turnId) => window.api.projectAssistant.getTurn({ turnId }),
      turnId
    )
    expect(restarted).toMatchObject({ kind: 'ok', value: { id: turnId, attempt: { number: 2 } } })
    if (restarted.kind !== 'ok') {
      throw new Error('Cannot inspect retry attempt')
    }
    expect(['queued', 'extracting', 'streaming']).toContain(restarted.value.attempt.state.kind)
    expect(restarted.value.attempt.id).not.toBe(before.value.attempt.id)
    const oldStop = await page.evaluate((input) => window.api.projectAssistant.cancelTurn(input), {
      turnId,
      expectedAttemptId: before.value.attempt.id,
      requestId: randomUUID()
    })
    expect(oldStop).toMatchObject({ kind: 'error', error: { code: 'attempt-conflict' } })
    const answer = page
      .getByRole('log', { name: 'Messages', exact: true })
      .getByRole('article')
      .filter({ has: page.getByText('Assistant', { exact: true }) })
    await expect(answer.or(retry)).toBeVisible({ timeout: 300_000 })
    await expect(retry).toBeHidden()
    const completed = await page.evaluate(
      async ({ projectId, conversationId, turnId }) => {
        const api = window.api.projectAssistant
        const plans = await api.listPlans({ projectId })
        if (plans.kind !== 'ok' || plans.value.items.length !== 1) {
          throw new Error('Expected one completed plan after retry')
        }
        const plan = await api.getPlanVersion({ planId: plans.value.items[0].id, version: 1 })
        if (plan.kind !== 'ok') {
          throw new Error('Cannot inspect final plan')
        }
        return {
          plan: plan.value,
          context: await api.getContext({ projectId }),
          messages: await api.listMessages({ conversationId }),
          turn: await api.getTurn({ turnId })
        }
      },
      { ...identity, turnId }
    )
    expect(completed.turn).toMatchObject({
      kind: 'ok',
      value: {
        id: turnId,
        attempt: { id: restarted.value.attempt.id, number: 2, state: { kind: 'completed' } }
      }
    })
    expect(completed.context).toMatchObject({ kind: 'ok', value: { version: 1 } })
    expect(completed.plan).toMatchObject({
      attemptId: restarted.value.attempt.id,
      contextVersion: 1
    })
    if (completed.messages.kind !== 'ok') {
      throw new Error('Cannot inspect completed messages')
    }
    expect(completed.messages.value.items).toHaveLength(2)
    expect(completed.messages.value.items.filter((item) => item.author.kind === 'user')).toEqual(
      stopped.messages.value.items
    )
    const audit = await readClientTurnAudit({ ...config, ...identity, projectName: name, turnId })
    expect(audit.attempts).toMatchObject([
      { id: before.value.attempt.id, number: 1, state: { kind: 'cancelled' } },
      { id: restarted.value.attempt.id, number: 2, state: { kind: 'completed' } }
    ])
    expect(audit.attempts).toHaveLength(2)
    const oldEvents = audit.events.filter((event) => event.attemptId === before.value.attempt.id)
    const cancellations = oldEvents.filter(
      (event) => event.event.kind === 'state' && event.event.state.kind === 'cancelled'
    )
    expect(cancellations).toHaveLength(1)
    expect(oldEvents.at(-1)).toEqual(cancellations[0])
    expect(oldEvents.filter((event) => event.event.kind === 'context-saved')).toHaveLength(
      phase === 'extracting' ? 0 : 1
    )
    expect(audit.events.filter((event) => event.event.kind === 'context-saved')).toHaveLength(1)
    const checkpoints = oldEvents.filter((event) => event.event.kind === 'checkpoint')
    if (phase === 'extracting') {
      expect(checkpoints).toHaveLength(0)
    } else {
      expect(
        checkpoints.some(
          (event) => event.event.kind === 'checkpoint' && event.event.text.length > 0
        )
      ).toBe(true)
    }
    await writeFile(
      info.outputPath('completed-retry.json'),
      JSON.stringify({ restarted, oldStop, completed, audit }, null, 2)
    )
    await selectAssistantSection(page, 'Plans')
    const plans = page.getByRole('region', { name: 'Plans', exact: true })
    await plans.getByRole('button', { name: title, exact: true }).click()
    await expect(plans.getByText('Plan v1 · context v1', { exact: true })).toBeVisible()
    await page.screenshot({ path: info.outputPath('retried-plan.png') })
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.isVisible())
      )
    ).toBe(false)
  })
}
