import { NativeChatSecretUpload } from '../../NativeChatSecretUpload'
import type { NativeChatComposerProps } from '../native-chat-composer-types'

export function useComposerSecretUpload({
  showSecretUpload,
  inputOwnedByCard,
  terminalTabId,
  targetPtyId,
  structuredTransport
}: NativeChatComposerProps): React.JSX.Element | null {
  const structuredEnvironmentId = structuredTransport?.runtimeEnvironmentId
  return showSecretUpload && !inputOwnedByCard ? (
    <NativeChatSecretUpload
      terminalTabId={terminalTabId}
      targetPtyId={targetPtyId}
      structuredEnvironmentId={structuredEnvironmentId}
    />
  ) : null
}
