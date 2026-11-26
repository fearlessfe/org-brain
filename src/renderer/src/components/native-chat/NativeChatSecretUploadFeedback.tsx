import { translate } from '@/i18n/i18n'
import { NativeChatCopyButton } from './messages/actions/NativeChatCopyButton'

type UploadError = 'filename' | 'value' | 'exists' | 'failed' | 'unknown'

export type SecretUploadState =
  | { kind: 'checking' }
  | { kind: 'unavailable' }
  | { kind: 'unsupported' }
  | { kind: 'insecure-page' }
  | { kind: 'request-ended' }
  | { kind: 'uploading' }
  | {
      kind: 'ready'
      runtimeId: string
      revision?: number
      error?: UploadError
    }
  | { kind: 'saved'; path: string }

export function SecretUploadFeedback({
  state,
  accountCredential
}: {
  state: SecretUploadState | null
  accountCredential?: boolean
}) {
  if (state?.kind === 'saved') {
    return (
      <div role="status" className="grid gap-2 text-sm">
        <span>{translate('components.native-chat.secretUpload.saved', 'Saved on the server')}</span>
        {accountCredential ? null : (
          <div className="flex items-center gap-2">
            <code className="min-w-0 wrap-break-word">{state.path}</code>
            <NativeChatCopyButton
              text={state.path}
              label={translate('components.native-chat.secretUpload.copyPath', 'Copy server path')}
            />
          </div>
        )}
      </div>
    )
  }
  if (state?.kind === 'checking') {
    return (
      <p role="status" className="text-sm">
        {translate('components.native-chat.secretUpload.checking', 'Checking server…')}
      </p>
    )
  }
  const error = state?.kind === 'ready' ? state.error : state?.kind
  return error && error !== 'uploading' ? (
    <p role="alert" className="text-sm text-destructive">
      {error === 'exists' && accountCredential
        ? translate(
            'components.native-chat.secretView.gitExists',
            'A credential of this type is already saved for this Git account.'
          )
        : secretUploadError(error)}
    </p>
  ) : null
}

function secretUploadError(
  error: UploadError | 'unavailable' | 'unsupported' | 'insecure-page' | 'request-ended'
): string {
  switch (error) {
    case 'filename':
      return translate(
        'components.native-chat.secretUpload.invalidFilename',
        'Start the filename with a letter or number. You can also use dots, hyphens, and underscores.'
      )
    case 'value':
      return translate(
        'components.native-chat.secretUpload.invalidValue',
        'Enter a value of up to 64 KB.'
      )
    case 'exists':
      return translate(
        'components.native-chat.secretUpload.exists',
        'That filename already exists on the server. Choose a different name.'
      )
    case 'failed':
      return translate(
        'components.native-chat.secretUpload.failed',
        'The server could not save the secret.'
      )
    case 'unknown':
      return translate(
        'components.native-chat.secretUpload.unknown',
        'The upload could not be confirmed. Check the server before retrying.'
      )
    case 'unavailable':
      return translate(
        'components.native-chat.secretUpload.unavailable',
        'The server could not be verified. Close this dialog and try again.'
      )
    case 'unsupported':
      return translate(
        'components.native-chat.secretUpload.unsupported',
        'Update this Orca server to upload secrets.'
      )
    case 'insecure-page':
      return translate(
        'components.native-chat.secretUpload.insecurePage',
        'Open Orca over HTTPS or use the desktop app to upload a secret.'
      )
    case 'request-ended':
      return translate(
        'components.native-chat.secretUpload.requestEnded',
        'This credential request has ended.'
      )
  }
}
