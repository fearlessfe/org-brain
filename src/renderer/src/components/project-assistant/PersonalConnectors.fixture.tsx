import { ConversationIdSchema } from '@orca-cloud/project-assistant-contract'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { PersonalConnectors } from './PersonalConnectors'

function Example({ manage = true }: { manage?: boolean }) {
  return (
    <div className="h-[680px] bg-background p-4">
      <PersonalConnectors
        subject="11111111-1111-4111-8111-111111111111"
        conversationId={ConversationIdSchema.parse('22222222-2222-4222-8222-222222222222')}
        officeRequest={async ({ scope }) => ({
          kind: 'ok',
          value: {
            kind: 'officeCatalog',
            manage,
            workspaceName: 'Research',
            available: ['dingtalk', 'feishu', 'wecom'],
            questions: true,
            accounts:
              scope === 'workspace'
                ? [
                    {
                      provider: 'feishu',
                      label: '102',
                      revision: '44444444-4444-4444-8444-444444444444'
                    }
                  ]
                : []
          }
        })}
        request={async ({ action }) =>
          action.kind === 'read'
            ? {
                kind: 'ok',
                value: {
                  kind: 'results',
                  answerFailed: false,
                  items: [
                    {
                      title: 'Project kickoff',
                      detail: '2026-12-18 · Conference room',
                      excerpt: ''
                    }
                  ]
                }
              }
            : {
                kind: 'ok',
                value: {
                  kind: 'catalog',
                  google: true,
                  questions: true,
                  accounts: [
                    {
                      provider: 'google',
                      email: 'demo@example.com',
                      sources: ['gmail', 'calendar', 'drive'],
                      revision: '33333333-3333-4333-8333-333333333333'
                    }
                  ]
                }
              }
        }
      />
    </div>
  )
}
const settle = () => new Promise((resolve) => setTimeout(resolve, 250))
async function open(frame: HTMLElement) {
  frame.querySelector('button')?.click()
  await settle()
}

export const accounts = defineFixture({ width: 740, render: () => <Example />, interact: open })
export const search = defineFixture({
  width: 740,
  render: () => <Example />,
  interact: async (frame) => {
    await open(frame)
    Array.from(document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button'))
      .find((button) => button.textContent?.includes('Google Workspace'))
      ?.click()
    await settle()
    document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')[1]?.click()
    document.querySelector<HTMLButtonElement>('[role="dialog"] button[type="submit"]')?.click()
    await settle()
  }
})

async function workspace(frame: HTMLElement) {
  await open(frame)
  const tab = document.querySelectorAll<HTMLButtonElement>('[role="tab"]')[1]
  tab?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }))
  await settle()
}
export const member = defineFixture({
  width: 740,
  render: () => <Example manage={false} />,
  interact: workspace
})
export const directory = defineFixture({
  width: 740,
  render: () => <Example />,
  interact: async (frame) => {
    await workspace(frame)
    document
      .querySelector<HTMLButtonElement>(
        '[role="dialog"] .grid button[aria-haspopup], [role="dialog"] .grid button:not([role])'
      )
      ?.click()
    await settle()
  }
})
