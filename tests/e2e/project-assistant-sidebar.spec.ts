import { selectAssistantSection } from './helpers/project-assistant-navigation'
import { test, expect } from './helpers/orca-app'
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

test('opens a dedicated workspace agent above rooms and switches between them', async ({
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
    { ...message, conversationId: workspaceAgent.id, text: 'Summarize our current decisions.' },
    MessageSchema.parse({
      ...message,
      id: '50000000-0000-4000-8000-000000000002',
      conversationId: workspaceAgent.id,
      author: { kind: 'assistant', assistantId: workspaceAgent.resourceId },
      text: 'I will use the saved context and discussions from this workspace.',
      sequence: 2
    })
  ]
  const otherRoom = ConversationSchema.parse({
    ...conversation,
    id: '30000000-0000-4000-8000-000000000003',
    projectId: otherProject.id,
    title: 'Design review'
  })
  await electronApp.evaluate(
    ({ ipcMain }, data) => {
      ipcMain.removeHandler('project-assistant:invoke')
      ipcMain.handle('project-assistant:invoke', (_event, name, input) => {
        const ok = (value: unknown) => ({ kind: 'ok', value })
        switch (name) {
          case 'getSession':
            return ok({ kind: 'signed-in', subject: data.subject, email: 'sidebar@example.test' })
          case 'listProjects':
            return ok({ items: [data.project, data.otherProject], nextCursor: null })
          case 'listConversations':
            return ok({
              items:
                input.projectId === data.project.id
                  ? [data.conversation, data.general, data.workspaceAgent]
                  : [data.otherRoom],
              nextCursor: null
            })
          case 'listMessages':
            return ok({
              items: input.conversationId === data.workspaceAgent.id ? data.agentMessages : [],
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
      context,
      subject
    }
  )

  await page.getByRole('button', { name: 'Workspaces', exact: true }).click()
  const sidebar = page.getByRole('complementary', { name: 'Workspaces', exact: true })
  const picker = sidebar.getByRole('combobox')
  await picker.click()
  await page.getByRole('option', { name: project.name, exact: true }).click()
  const rooms = sidebar.getByRole('navigation', { name: 'Rooms' }).getByRole('button')
  await expect(rooms).toHaveText(['General', conversation.title])
  const agent = sidebar
    .getByRole('navigation', { name: 'Cloud agent', exact: true })
    .getByRole('button')
  await expect(agent).toHaveAttribute('aria-current', 'page')
  await expect(page.getByRole('heading', { name: 'Cloud agent', exact: true })).toBeVisible()
  await expect(page.getByText('Summarize our current decisions.')).toBeVisible()
  await expect(
    page.getByText('I will use the saved context and discussions from this workspace.')
  ).toBeVisible()
  const chat = page.getByRole('region', { name: 'Conversation', exact: true })
  const input = chat.getByLabel('Message', { exact: true })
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
  await page.evaluate(() => document.documentElement.classList.add('dark'))
  await page.screenshot({ path: info.outputPath('chat-dark.png') })
  await page.evaluate(() => document.documentElement.classList.remove('dark'))
  await page.getByRole('button', { name: 'Workspace details', exact: true }).click()
  await selectAssistantSection(page, 'Context')
  await rooms.last().click()
  await expect(rooms.last()).toHaveAttribute('aria-current', 'page')
  await expect(
    page.getByRole('heading', { name: `# ${conversation.title}`, exact: true })
  ).toBeVisible()
  await page.screenshot({ path: info.outputPath('chat-empty.png') })
  await agent.click()
  await expect(page.getByRole('heading', { name: 'Cloud agent', exact: true })).toBeVisible()
  await expect(page.getByLabel('Message', { exact: true })).toBeEnabled()
  await picker.click()
  await page.getByRole('option', { name: otherProject.name, exact: true }).click()
  await expect(rooms).toHaveText(['Design review'])
  await expect(agent).toHaveCount(0)
  await expect(picker).toHaveText(otherProject.name)
  await expect(page.getByLabel('Message', { exact: true })).toBeEnabled()
  await picker.click()
  await page.getByRole('option', { name: project.name, exact: true }).click()
  await expect(rooms).toHaveText(['General', conversation.title])
  await expect(page.getByText('Summarize our current decisions.')).toBeVisible()
  expect(
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.isVisible())
    )
  ).toBe(false)
  await page.screenshot({ path: info.outputPath('workspace-sidebar.png') })
})
