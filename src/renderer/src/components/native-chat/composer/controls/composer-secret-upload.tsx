import { NativeChatSecretUpload } from '../../NativeChatSecretUpload'
import type { NativeChatComposerProps } from '../native-chat-composer-types'

export function composerSecretUpload({
  showSecretUpload,
  inputOwnedByCard,
  terminalTabId,
  targetPtyId,
  structuredTransport
}: NativeChatComposerProps) {
  return showSecretUpload && !inputOwnedByCard ? (
    <NativeChatSecretUpload
      terminalTabId={terminalTabId}
      targetPtyId={targetPtyId}
      structuredEnvironmentId={structuredTransport?.runtimeEnvironmentId}
    />
  ) : null
}
