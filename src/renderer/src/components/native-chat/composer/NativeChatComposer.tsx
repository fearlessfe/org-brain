import { NativeChatSecretUpload } from '../NativeChatSecretUpload'
import { NativeChatTextAttachmentScope } from '../media/text/NativeChatTextAttachments'
import { forwardRef } from 'react'
import { NativeChatComposerPane } from './NativeChatComposerPane'
import type {
  NativeChatComposerHandle,
  NativeChatComposerProps
} from './native-chat-composer-types'

export const NativeChatComposer = forwardRef<NativeChatComposerHandle, NativeChatComposerProps>(
  function NativeChatComposer(props, ref): React.JSX.Element {
    const secretUpload =
      props.showSecretUpload && !props.inputOwnedByCard ? (
        <NativeChatSecretUpload
          terminalTabId={props.terminalTabId}
          targetPtyId={props.targetPtyId}
          structuredEnvironmentId={props.structuredTransport?.runtimeEnvironmentId}
        />
      ) : null
    return (
      <NativeChatTextAttachmentScope
        key={props.paneKey}
        enabled={Boolean(props.structuredTransport)}
      >
        <NativeChatComposerPane {...props} secretUpload={secretUpload} ref={ref} />
      </NativeChatTextAttachmentScope>
    )
  }
)
