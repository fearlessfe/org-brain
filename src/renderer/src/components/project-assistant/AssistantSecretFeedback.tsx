import type { CloudSecretReceipt, CloudSecretRequest } from '@orca-cloud/project-assistant-contract'
import type { ReactNode } from 'react'
import { translate } from '@/i18n/i18n'
import { cn } from '@/lib/class-names'

export function AssistantSecretDetails({ request }: { request: CloudSecretRequest }) {
  return (
    <dl className="grid gap-3">
      <Detail label={translate('components.native-chat.secretUse.host', 'Runs on')}>
        <bdi>{request.serverName}</bdi>
      </Detail>
      <Detail label={translate('components.native-chat.secretUse.reason', 'Agent’s reason')}>
        <bdi>{request.reason}</bdi>
      </Detail>
      {request.kind === 'use' && (
        <>
          <Detail label={translate('components.native-chat.secretUse.cwd', 'Working directory')}>
            <code dir="ltr" className="whitespace-pre-wrap">
              {JSON.stringify(request.command.cwd)}
            </code>
          </Detail>
          <Detail
            label={translate('components.native-chat.secretUse.command', 'Program and arguments')}
          >
            <pre
              dir="ltr"
              className="whitespace-pre-wrap rounded-md border border-border bg-muted p-2 font-mono wrap-anywhere"
            >
              {[request.command.program, ...request.command.argv]
                .map((part) => JSON.stringify(part))
                .join('\n')}
            </pre>
          </Detail>
          <Detail
            label={translate('components.native-chat.secretUse.delivery', 'Pass to program via')}
          >
            {request.command.delivery.kind === 'stdin'
              ? translate('components.native-chat.secretUse.stdin', 'Standard input')
              : translate('components.native-chat.secretUse.env', 'Environment variable {{name}}', {
                  name: request.command.delivery.name
                })}
          </Detail>
        </>
      )}
    </dl>
  )
}

function Detail({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 text-sm wrap-anywhere">{children}</dd>
    </div>
  )
}

export function AssistantSecretFeedback({
  state
}: {
  state:
    | CloudSecretReceipt['status']
    | 'ready'
    | 'working'
    | 'unknown'
    | 'unconfirmed'
    | 'insecure-page'
    | 'ended'
}) {
  if (state === 'ready') {
    return null
  }
  const success = ['submitted', 'approved', 'succeeded', 'cancelled'].includes(state)
  return (
    <p
      role={success || state === 'working' ? 'status' : 'alert'}
      className={cn('text-sm', !success && state !== 'working' && 'text-destructive')}
    >
      {feedback(state)}
    </p>
  )
}

function feedback(state: Exclude<Parameters<typeof AssistantSecretFeedback>[0]['state'], 'ready'>) {
  switch (state) {
    case 'submitted':
      return translate(
        'projectAssistant.secretSubmitted',
        'Login details saved for your account. The agent can find them for future tasks without seeing the secret.'
      )
    case 'approved':
      return translate(
        'projectAssistant.secretApproved',
        'Approved for this command. Waiting for its result.'
      )
    case 'working':
      return translate('components.native-chat.secretUse.approving', 'Waiting for the server…')
    case 'succeeded':
      return translate(
        'components.native-chat.secretUse.succeeded',
        'The program completed successfully.'
      )
    case 'failed':
      return translate(
        'components.native-chat.secretUse.failed',
        'The program failed or did not complete in time.'
      )
    case 'missing':
      return translate(
        'components.native-chat.secretUse.missing',
        'The server could not find that credential.'
      )
    case 'cancelled':
      return translate('components.native-chat.receipt.cancelled', 'Cancelled')
    case 'expired':
    case 'ended':
      return translate(
        'components.native-chat.secretUpload.requestEnded',
        'This credential request has ended.'
      )
    case 'insecure-page':
      return translate(
        'components.native-chat.secretUse.insecurePage',
        'Open Orca over HTTPS or use the desktop app to approve this request.'
      )
    case 'busy':
    case 'unavailable':
      return translate(
        'components.native-chat.secretUse.unavailable',
        'The server could not use that credential.'
      )
    case 'unknown':
      return translate(
        'components.native-chat.secretUse.unknown',
        'The result could not be confirmed. Check the server before trying again.'
      )
    case 'unconfirmed':
      return translate(
        'projectAssistant.secretUnconfirmed',
        'The credential request could not be checked. Wait for the connection to recover.'
      )
  }
}
