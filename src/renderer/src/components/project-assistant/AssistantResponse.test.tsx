// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import type { ResponsePart } from '@orca-cloud/project-assistant-contract'
import { AssistantResponse } from './AssistantResponse'

afterEach(cleanup)
it('renders ordered response parts with thought disclosure and actual activity status', () => {
  const parts: ResponsePart[] = [
    { kind: 'reasoning', id: 'thought', text: 'Check the project first.' },
    { kind: 'tool', id: 'read', name: 'memory_search', category: 'tool', state: 'completed' },
    { kind: 'text', id: 'first', text: 'I found the context.' },
    { kind: 'tool', id: 'skill', name: 'Skill', category: 'skill', state: 'completed' },
    { kind: 'tool', id: 'agent', name: 'Agent', category: 'subagent', state: 'running' },
    { kind: 'text', id: 'last', text: 'Here is the answer.' }
  ]
  const { container, rerender } = render(
    <AssistantResponse text="I found the context.Here is the answer." parts={parts} growing />
  )
  expect(screen.queryByText('Check the project first.')).not.toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: 'Thinking' }))
  expect(screen.getByText('Check the project first.')).toBeVisible()
  expect(container.textContent).toMatch(
    /Thinking.*Tool: memory_search.*Completed.*I found the context.*Skill: Skill.*Subagent call: Agent.*Running.*Here is the answer/s
  )
  expect(screen.queryByText('View generation input')).not.toBeInTheDocument()
  rerender(<AssistantResponse text="I found the context.Here is the answer." parts={parts} />)
  expect(screen.getByText('Unfinished')).toBeInTheDocument()
  expect(screen.queryByText('Running')).not.toBeInTheDocument()
})
it('keeps older text-only replies readable', () => {
  render(<AssistantResponse text="An older answer." />)
  expect(screen.getByText('An older answer.')).toBeInTheDocument()
})
