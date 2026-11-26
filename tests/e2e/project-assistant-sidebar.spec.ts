import { randomUUID } from 'node:crypto'
import { selectAssistantSection } from './desktop/electron-fixtures/project-assistant-navigation'
import { expect } from '@stablyai/playwright-test'
import { test } from './desktop/electron-fixtures/orca-app'
import {
  project,
  otherProject,
  conversation,
  message,
  context,
  subject
} from '../../src/renderer/src/store/project-assistant/assistant.test-fixture'
import { ConversationSchema, MessageSchema } from '@orca-cloud/project-assistant-contract'

test.use({ seedTestRepo: false })

test('opens recent workspace room history and creates rooms from the workspace picker row', async ({
  orcaPage: page,
  electronApp
}, info) => {
  const general = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000002',
    title: 'General'
  })
  const workspaceAgent = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000004',
    title: 'Cloud agent',
    resourceId: `project-assistant:workspace-agent:${project.id}`
  })
  const agentMessages = [
    ...Array.from({ length: 28 }, (_, index) => ({
      ...message,
      id: randomUUID(),
      conversationId: workspaceAgent.id,
      text: `Cloud agent history ${index + 1}`,
      sequence: index + 1
    })),
    {
      ...message,
      conversationId: workspaceAgent.id,
      text: 'Summarize our current decisions.',
      sequence: 29
    },
    MessageSchema.parse({
      ...message,
      id: '50000000-0000-4000-8000-000000000002',
      conversationId: workspaceAgent.id,
      author: { kind: 'assistant', assistantId: workspaceAgent.resourceId },
      text: 'I will use the saved context and discussions from this workspace.',
      sequence: 30
    })
  ]
  const otherRoom = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000003',
    projectId: otherProject.id,
    title: 'Design review'
  })
  const createdRoom = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000005',
    title: 'Release review'
  })
  await electronApp.evaluate(
    ({ ipcMain }, data) => {
      const rooms = [data.conversation, data.general, data.workspaceAgent]
      ipcMain.removeHandler('project-assistant:invoke')
      ipcMain.handle('project-assistant:invoke', (_event, name, input) => {
        const ok = (value: unknown) => ({ kind: 'ok', value })
        switch (name) {
          case 'getSession':
            return ok({ kind: 'signed-in', subject: data.subject, email: 'sidebar@example.test' })
          case 'listProjects':
            return ok({
              items: [data.otherProject, { ...data.project, updatedAt: '2026-11-13T00:00:00Z' }],
              nextCursor: null
            })
          case 'listConversations':
            return ok({
              items: input.projectId === data.project.id ? rooms : [data.otherRoom],
              nextCursor: null
            })
          case 'createConversation':
            rooms.push({ ...data.createdRoom, title: input.title })
            return ok(rooms.at(-1))
          case 'listMessages':
            if (input.conversationId === data.workspaceAgent.id) {
              const end = input.cursor ? Number(input.cursor) : data.agentMessages.length
              const start = Math.max(0, end - input.limit)
              return ok({
                items: data.agentMessages.slice(start, end),
                nextCursor: start ? String(start) : null
              })
            }
            return ok({
              items:
                input.conversationId === data.general.id
                  ? [{ ...data.message, conversationId: data.general.id }]
                  : [],
              nextCursor: null
            })
          case 'getContext':
            return ok({ ...data.context, projectId: input.projectId })
          case 'getMemoryStatus':
            return ok({
              kind: 'synced',
              contextVersion: 0,
              cleanup: { kind: 'clear-at-last-check' }
            })
          case 'listPlans':
          case 'listProposals':
            return ok({ items: [], nextCursor: null })
          default:
            return {
              kind: 'error',
              error: {
                code: 'unsupported-capability',
                message: 'Not configured in this fixture',
                retryable: false
              }
            }
        }
      })
    },
    {
      project,
      otherProject,
      conversation,
      general,
      workspaceAgent,
      agentMessages,
      otherRoom,
      createdRoom,
      message,
      context,
      subject
    }
  )

  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  const sidebar = page.getByRole('complementary', { name: 'Workspaces', exact: true })
  const picker = sidebar.getByRole('button', { name: 'Switch workspace' })
  const rooms = sidebar.getByRole('navigation', { name: 'Conversations' })
  const agent = rooms.getByRole('button', { name: 'Cloud agent', exact: true })
  const generalEntry = rooms.getByRole('button', { name: 'General', exact: true })
  const discussion = rooms.getByRole('button', { name: conversation.title, exact: true })
  const chat = page.getByRole('region', { name: 'Conversation', exact: true })
  const input = chat.getByLabel('Message', { exact: true })
  await expect(picker).toHaveText(project.name)
  await expect(rooms.getByRole('button')).toHaveText(['Cloud agent', 'General', conversation.title])
  await expect(generalEntry).toHaveAttribute('aria-current', 'page')
  await expect(page.getByText(message.text)).toBeVisible()
  await expect(chat.getByRole('heading', { name: '# General', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Back', exact: true })).toHaveCount(0)
  await expect(sidebar.getByRole('heading', { name: /^(Workspaces|Rooms)$/ })).toHaveCount(0)
  await expect(sidebar.getByRole('button', { name: 'New conversation' })).toHaveCount(0)
  await picker.click()
  await page.getByRole('menuitem', { name: 'New workspace', exact: true }).click()
  const workspaceName = sidebar.getByRole('textbox', { name: 'Workspace name' })
  await expect(workspaceName).toBeFocused()
  await workspaceName.press('Escape')
  await expect(workspaceName).toHaveCount(0)
  await agent.click()
  await expect(agent).toHaveAttribute('aria-current', 'page')
  await expect(chat.getByRole('heading', { name: 'Cloud agent', exact: true })).toHaveCount(0)
  await expect(page.getByText('Summarize our current decisions.')).toBeVisible()
  await expect(
    page.getByText('I will use the saved context and discussions from this workspace.')
  ).toBeVisible()
  const rows = chat.getByRole('log').getByRole('article')
  await expect(rows).toHaveCount(20)
  const anchor = rows.filter({ hasText: 'Cloud agent history 11' })
  const topBeforePrepend = await anchor.evaluate((row) => {
    const scroller = row.closest('[tabindex="0"]')
    if (!(scroller instanceof HTMLElement) || scroller.scrollTop <= 0) {
      throw new Error('Expected the transcript to open at the newest messages')
    }
    scroller.scrollTop = 0
    return row.getBoundingClientRect().top
  })
  await expect(rows).toHaveCount(30)
  await expect
    .poll(() => anchor.evaluate((row) => row.getBoundingClientRect().top))
    .toBeCloseTo(topBeforePrepend, 0)
  await expect(input).toHaveAttribute('rows', '1')
  await expect(chat.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)
  await expect(page.getByRole('tab', { name: 'Context', exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Generate a plan', exact: true })).toHaveCount(0)
  await chat.getByRole('button', { name: 'Message actions', exact: true }).click()
  await expect(page.getByRole('menuitem', { name: 'Generate a plan', exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(page.getByRole('menuitem', { name: 'Generate a plan', exact: true })).toBeHidden()
  const inputBounds = await input.boundingBox()
  const chatBounds = await chat.boundingBox()
  expect(inputBounds).not.toBeNull()
  expect(chatBounds).not.toBeNull()
  if (inputBounds && chatBounds) {
    expect(inputBounds.y).toBeGreaterThan(chatBounds.y + chatBounds.height - 140)
    expect(inputBounds.height).toBeLessThan(70)
  }
  await page.screenshot({ path: info.outputPath('chat-desktop.png') })
  await input.fill('First line\nSecond line\nThird line')
  await expect(input).toHaveValue('First line\nSecond line\nThird line')
  await input.fill('')
  await page.evaluate(() => window.__store?.getState().updateSettingsOrThrow({ theme: 'dark' }))
  await expect(page.locator('html')).toHaveClass(/dark/)
  await page.screenshot({ path: info.outputPath('chat-dark.png') })
  await page.evaluate(() => window.__store?.getState().updateSettingsOrThrow({ theme: 'light' }))
  await expect(page.locator('html')).not.toHaveClass(/dark/)
  await page.getByRole('button', { name: 'Workspace details', exact: true }).click()
  await selectAssistantSection(page, 'Context')
  await discussion.click()
  await expect(discussion).toHaveAttribute('aria-current', 'page')
  await expect(chat.getByRole('log').locator('article')).toHaveCount(0)
  await expect(input).toBeEnabled()
  await page.screenshot({ path: info.outputPath('chat-empty.png') })
  await agent.click()
  await expect(chat.getByText('Summarize our current decisions.')).toBeVisible()
  await expect(input).toBeEnabled()
  await picker.click()
  await page.getByRole('menuitemradio', { name: otherProject.name, exact: true }).click()
  await expect(rooms.getByRole('button')).toHaveText(['Design review'])
  await expect(agent).toHaveCount(0)
  await expect(picker).toHaveText(otherProject.name)
  await expect(page.getByLabel('Message', { exact: true })).toBeEnabled()
  await picker.click()
  await page.getByRole('menuitemradio', { name: project.name, exact: true }).click()
  await expect(discussion).toHaveAttribute('aria-current', 'page')
  await expect(input).toBeEnabled()
  await page.getByRole('button', { name: 'Tasks', exact: true }).click()
  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  await expect(discussion).toHaveAttribute('aria-current', 'page')
  const addRoom = sidebar.getByRole('button', { name: 'New room', exact: true })
  await addRoom.click()
  const roomName = sidebar.getByRole('textbox', { name: 'Room name' })
  await expect(roomName).toBeFocused()
  await roomName.fill(createdRoom.title)
  await roomName.press('Enter')
  await expect(roomName).toHaveCount(0)
  await expect(rooms.getByRole('button', { name: createdRoom.title })).toHaveAttribute(
    'aria-current',
    'page'
  )
  await expect(input).toBeEnabled()
  await input.click()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
  await page.screenshot({ path: info.outputPath('workspace-sidebar.png') })
})
