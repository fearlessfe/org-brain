import { useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import type {
  OperationOutput,
  ProjectAssistantBridge,
  Plan,
  Project
} from '@orca-cloud/project-assistant-contract'
import type { useWorkspaceAction } from './workspace-queries'
import { Action, useWorkspaceStyles } from './WorkspaceControls'

export type TaskState = OperationOutput<'getPlanWork'>
export type ReviewData = OperationOutput<'getContributionReview'>
export type Execution = OperationOutput<'getPlanExecution'>
export type Run = Execution['runs'][number]
export type TaskProps = {
  bridge: ProjectAssistantBridge
  project: Project
  plan: Plan
  subject: string
  apiOrigin?: string
  pairedHostId: string
}
export type TaskContext = TaskProps & {
  work: TaskState
  action: ReturnType<typeof useWorkspaceAction>
}

export function TaskGroup({
  label,
  children,
  initial = false
}: {
  label: string
  children: ReactNode
  initial?: boolean
}) {
  const [open, setOpen] = useState(initial)
  const styles = useWorkspaceStyles()
  return (
    <View style={styles.group}>
      <Action label={(open ? '▾  ' : '▸  ') + label} onPress={() => setOpen(!open)} />
      {open && children}
    </View>
  )
}

export function Choices<T extends string>({
  label,
  options,
  value,
  select,
  disabled,
  name
}: {
  label: string
  options: readonly T[]
  value?: T
  select: (value: T) => void
  disabled?: boolean
  name?: (value: T) => string
}) {
  const styles = useWorkspaceStyles()
  return (
    <View style={styles.group}>
      <Text style={styles.meta}>{label}</Text>
      <View style={styles.row}>
        {options.map((option) => (
          <Action
            key={option}
            label={name?.(option) ?? option}
            selected={value === option}
            disabled={disabled}
            onPress={() => select(option)}
          />
        ))}
      </View>
    </View>
  )
}
