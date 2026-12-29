import { useState, type ReactNode } from 'react'
import { Text, View } from 'react-native'
import type {
  OperationOutput,
  ProjectAssistantBridge,
  Plan,
  Project
} from '@orca-cloud/project-assistant-contract'
import { ChevronRight } from 'lucide-react-native'
import { DisclosureChevron } from '../components/list/DisclosureChevron'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { useWorkspaceAction } from './workspace-queries'
import { Action, useWorkspaceStyles } from './WorkspaceControls'

export type TaskState = OperationOutput<'getPlanWork'>
export type ReviewData = OperationOutput<'getContributionReview'>
export type Execution = OperationOutput<'getPlanExecution'>
export type Run = Execution['runs'][number]
export type TaskProps = {
  bridge: ProjectAssistantBridge
  project: Project
  plan: Pick<Plan, 'id' | 'title' | 'currentVersion'>
  subject: string
  apiOrigin?: string
}
export type TaskContext = TaskProps & {
  version: number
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
  const colors = useMobileColors()
  return (
    <View style={styles.group}>
      <ListGroup>
        <ListRow
          title={label}
          wrapTitle
          emphasis="content"
          expanded={open}
          onPress={() => setOpen(!open)}
          leading={
            <DisclosureChevron expanded={open} collapsedDeg={0} expandedDeg={90}>
              <ChevronRight size={18} color={colors.textSecondary} />
            </DisclosureChevron>
          }
        />
      </ListGroup>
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
