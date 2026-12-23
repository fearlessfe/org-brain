import { Laptop, ScanQrCode } from 'lucide-react-native'
import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { PickerModal } from '../components/sheets/PickerModal'
import type { HostProfile } from '../host-catalog/host-profile'
import { hostPickerOptions } from '../host-catalog/selection/use-connected-host-picker'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileColors } from '../theme/use-mobile-color-scheme'

type ComputerChoice = {
  hosts: ReturnType<typeof hostPickerOptions>
  computer?: { id: string; name: string }
  select: (id: string) => void
  onPair: () => void
}

const ComputerContext = createContext<ComputerChoice | null>(null)

export function WorkspaceComputerProvider({
  hosts,
  onPair,
  children
}: {
  hosts: readonly HostProfile[]
  onPair: () => void
  children: ReactNode
}) {
  const [selected, select] = useState<string>()
  const choice = useMemo(() => {
    const options = hostPickerOptions([...hosts])
    const picked = selected
      ? options.find((option) => option.value === selected)
      : options.length === 1
        ? options[0]
        : undefined
    return {
      hosts: options,
      computer: picked && { id: picked.value, name: picked.label },
      select,
      onPair
    }
  }, [hosts, selected, onPair])
  return <ComputerContext value={choice}>{children}</ComputerContext>
}

export function useWorkspaceComputer() {
  const choice = useContext(ComputerContext)
  if (!choice) {
    throw new Error('Missing WorkspaceComputerProvider')
  }
  return choice
}

export function WorkspaceComputerPicker({ disabled = false }: { disabled?: boolean }) {
  const { hosts, computer, select, onPair } = useWorkspaceComputer()
  const [open, setOpen] = useState(false)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const title = t('home.workspaceComputer', 'Execution computer')
  const canChoose = hosts.length > 1 || !computer
  return (
    <>
      <ListGroup>
        {hosts.length ? (
          <ListRow
            leading={<Laptop size={18} color={colors.textSecondary} />}
            title={title}
            value={computer?.name ?? t('projectAssistant.chooseComputer', 'Choose a computer')}
            disabled={disabled}
            picker={canChoose}
            onPress={canChoose ? () => setOpen(true) : undefined}
          />
        ) : (
          <ListRow
            leading={<ScanQrCode size={18} color={colors.textSecondary} />}
            title={t('home.computers.pairComputer', 'Pair a computer')}
            subtitle={t('projectAssistant.pairToRun', 'Pair a computer to run tasks.')}
            disabled={disabled}
            navigates
            onPress={onPair}
          />
        )}
      </ListGroup>
      <PickerModal
        visible={open}
        title={title}
        selected={computer?.id ?? ''}
        options={hosts}
        onSelect={select}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
