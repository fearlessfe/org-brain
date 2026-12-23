import { useState } from 'react'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { TextInputSheetContent } from '../components/sheets/TextInputModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useWorkspaceAction } from './workspace-queries'

type Props = {
  visible: boolean
  title: string
  placeholder: string
  onClose: () => void
  create: (name: string, requestId: string) => Promise<void>
}

export function WorkspaceCreateSheet({ visible, title, placeholder, onClose, create }: Props) {
  const t = useMobileTranslation()
  const [name, setName] = useState('')
  const action = useWorkspaceAction()
  const tooLong = name.trim().length > 200
  return (
    <BottomDrawer
      visible={visible}
      dismissible={!action.busy}
      onClose={onClose}
      onAfterClose={() => {
        setName('')
        action.reset()
      }}
    >
      <TextInputSheetContent
        title={title}
        placeholder={placeholder}
        value={name}
        onChangeText={setName}
        busy={action.busy}
        submitLabel={t('projectAssistant.create', 'Create')}
        submitBlocked={tooLong}
        error={
          tooLong
            ? t('projectAssistant.nameTooLong', 'Use up to 200 characters.')
            : action.error?.message
        }
        onCancel={() => {
          if (!action.busy) {
            onClose()
          }
        }}
        onSubmit={(value) =>
          void action.run(value, async (requestId) => {
            await create(value, requestId)
            onClose()
          })
        }
      />
    </BottomDrawer>
  )
}
