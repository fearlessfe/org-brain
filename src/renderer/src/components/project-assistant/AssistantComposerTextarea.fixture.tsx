import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { AssistantComposerTextarea } from './AssistantComposerTextarea'

type Agent = 'codex' | 'kimi' | 'claude'
const agents: readonly Agent[] = ['codex', 'kimi', 'claude']

function Draft({ callable, hostLabel }: { callable: readonly Agent[]; hostLabel: string | null }) {
  const [value, setValue] = useState('')
  return (
    <div className="flex h-44 items-end p-3">
      <div className="relative flex w-full items-end gap-2 rounded-3xl border border-border bg-background p-2 shadow-xs">
        <AssistantComposerTextarea
          id="fixture-agent-mention"
          value={value}
          onChange={setValue}
          disabled={false}
          required
          placeholder="Send a message"
          mentionEnabled
          agents={callable}
          hostLabel={hostLabel}
          onPaste={() => {}}
          onEnter={() => {}}
        />
      </div>
    </div>
  )
}

// Leaves the caret at the end, as if the user had just typed `text`.
function typeInto(frame: HTMLElement, text: string): HTMLTextAreaElement {
  const textarea = frame.querySelector<HTMLTextAreaElement>('textarea')
  if (!textarea) {
    throw new Error('composer textarea not rendered')
  }
  textarea.focus()
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(textarea, text)
  textarea.setSelectionRange(text.length, text.length)
  textarea.dispatchEvent(new Event('input', { bubbles: true }))
  return textarea
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 150))

export const agentList = defineFixture({
  width: 720,
  render: () => <Draft callable={agents} hostLabel="Orca Desktop (mr-pengdeMac-Mini.local)" />,
  interact: async (frame) => {
    typeInto(frame, '@')
    await settle()
  }
})

export const agentListFiltered = defineFixture({
  width: 720,
  render: () => <Draft callable={agents} hostLabel="Orca Desktop (mr-pengdeMac-Mini.local)" />,
  interact: async (frame) => {
    typeInto(frame, '@c')
    await settle()
  }
})

export const agentListNone = defineFixture({
  width: 720,
  render: () => <Draft callable={[]} hostLabel={null} />,
  interact: async (frame) => {
    typeInto(frame, '@')
    await settle()
  }
})

export const agentPickedMidSentence = defineFixture({
  width: 720,
  render: () => <Draft callable={agents} hostLabel="Orca Desktop (mr-pengdeMac-Mini.local)" />,
  interact: async (frame) => {
    typeInto(frame, 'please fix the login page @')
    await settle()
    ;[...frame.querySelectorAll<HTMLButtonElement>('[role=option]')]
      .find((button) => button.textContent?.includes('claude'))
      ?.click()
    await settle()
  }
})
