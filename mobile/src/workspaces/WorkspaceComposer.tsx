import { useLayoutEffect, useRef, useState } from 'react'
import { Text, View, type TextInputInstance } from 'react-native'
import {
  ClipboardList,
  FilePenLine,
  ImagePlus,
  Plus,
  ScanQrCode,
  Search,
  Square,
  X
} from 'lucide-react-native'
import { MessageBox } from '../components/composer-input/MessageBox'
import { TextField } from '../components/composer-input/TextField'
import {
  COMPOSER_CONTROL_HIT_SLOP,
  composerInputStylesSheet
} from '../components/composer-input/composer-input-styles'
import { MobilePendingButton } from '../components/controls/MobilePendingButton'
import { NavBarButton } from '../components/nav-bar/NavBarButton'
import { ActionSheetModal, type ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useThemedStyles } from '../theme/themed-styles'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useWorkspaceComputer, WorkspaceComputerPicker } from './WorkspaceComputer'
import { useWorkspaceStyles } from './WorkspaceControls'
import type { useWorkspaceLocalDispatches } from './use-workspace-local-dispatches'

type Props = {
  text: string
  setText: (value: string) => void
  selection?: { start: number; end: number }
  onSelectionChange: (selection: { start: number; end: number }) => void
  plan: boolean
  setPlan: (enabled: boolean) => void
  title: string
  setTitle: (value: string) => void
  local: ReturnType<typeof useWorkspaceLocalDispatches>
  cli: boolean
  busy: boolean
  running: boolean
  canSend: boolean
  send: () => void
  stop?: () => void
  attach?: () => void
}

export function WorkspaceComposer({
  text,
  setText,
  selection,
  onSelectionChange,
  plan,
  setPlan,
  title,
  setTitle,
  local,
  cli,
  busy,
  running,
  canSend,
  send,
  stop,
  attach
}: Props) {
  const [open, setOpen] = useState(false)
  const inputRef = useRef<TextInputInstance>(null)
  useLayoutEffect(() => {
    if (selection) {
      inputRef.current?.focus()
    }
  }, [selection])
  const styles = useWorkspaceStyles()
  const input = useThemedStyles(composerInputStylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { hosts, computer, onPair } = useWorkspaceComputer()
  const message = t('projectAssistant.message', 'Message')
  const planTitle = t('projectAssistant.planTitle', 'Plan title')
  const inspect = t('projectAssistant.localExecInspectShort', 'Inspect files (read-only)')
  const modify = t('projectAssistant.localExecModifyShort', 'Propose changes')
  const localActive = !cli && !plan && local.localExecMode !== 'off'
  const actions: ActionSheetAction[] = [
    {
      label: t('projectAssistant.attachImage', 'Attach image'),
      icon: ImagePlus,
      disabled: !attach,
      closeBeforePress: true,
      onPress: () => attach?.()
    }
  ]
  if (!plan && !cli) {
    actions.push({
      label: t('projectAssistant.generatePlan', 'Generate a plan'),
      icon: ClipboardList,
      disabled: running,
      closeBeforePress: true,
      onPress: () => {
        local.setLocalExecMode('off')
        setPlan(true)
      }
    })
    if (local.supported && hosts.length) {
      actions.push(
        {
          group: 'local',
          label: inspect,
          icon: Search,
          checked: local.localExecMode === 'inspect-only',
          onPress: () => local.setLocalExecMode('inspect-only')
        },
        {
          group: 'local',
          label: modify,
          icon: FilePenLine,
          checked: local.localExecMode === 'propose-modify',
          onPress: () => local.setLocalExecMode('propose-modify')
        }
      )
    } else if (local.supported) {
      actions.push({
        group: 'local',
        label: t('home.computers.pairComputer', 'Pair a computer'),
        hint: t('projectAssistant.pairHint', 'Run tasks on your computer'),
        icon: ScanQrCode,
        closeBeforePress: true,
        onPress: onPair
      })
    }
  }
  return (
    <>
      {plan && (
        <TextField
          autoFocus
          placeholder={planTitle}
          accessibilityLabel={planTitle}
          style={input.filledField}
          value={title}
          editable={!busy}
          onChangeText={setTitle}
          maxLength={200}
          trailing={
            <NavBarButton
              icon={X}
              disabled={busy}
              accessibilityLabel={t('projectAssistant.cancel', 'Cancel')}
              onPress={() => setPlan(false)}
            />
          }
        />
      )}
      {localActive && (
        <View style={styles.modeRow}>
          <Text style={styles.modeTitle}>
            {local.localExecMode === 'inspect-only' ? inspect : modify}
          </Text>
          <NavBarButton
            icon={X}
            accessibilityLabel={t('projectAssistant.localExecOffShort', 'Back to chat')}
            onPress={() => local.setLocalExecMode('off')}
            disabled={busy}
          />
        </View>
      )}
      {(localActive || cli) && <WorkspaceComputerPicker disabled={busy} />}
      {localActive && computer && local.localExecutionProblem && (
        <Text style={styles.meta}>{local.localExecutionProblem}</Text>
      )}
      <View style={styles.inputRow}>
        {!cli && (!plan || attach) && (
          <NavBarButton
            icon={Plus}
            accessibilityLabel={t('projectAssistant.messageActions', 'Message actions')}
            disabled={busy}
            onPress={() => setOpen(true)}
          />
        )}
        <MessageBox
          inputRef={inputRef}
          inline
          style={styles.messageField}
          placeholder={t('projectAssistant.messagePlaceholder', 'Write a message')}
          accessibilityLabel={message}
          value={text}
          editable={!busy}
          onChangeText={setText}
          selection={selection}
          onSelectionChange={(event) => onSelectionChange(event.nativeEvent.selection)}
          maxLength={48000}
          onSend={stop ? undefined : send}
          sendAccessibilityLabel={t('projectAssistant.send', 'Send')}
          canSend={canSend}
          sending={busy}
          trailing={
            stop ? (
              <MobilePendingButton
                label={t('projectAssistant.stop', 'Stop')}
                iconOnly
                icon={<Square size={14} color={colors.bgBase} fill={colors.bgBase} />}
                style={input.sendButton}
                hitSlop={COMPOSER_CONTROL_HIT_SLOP}
                spinnerColor={colors.bgBase}
                pending={busy}
                onPress={stop}
              />
            ) : undefined
          }
        />
      </View>
      <ActionSheetModal visible={open} actions={actions} onClose={() => setOpen(false)} />
    </>
  )
}
