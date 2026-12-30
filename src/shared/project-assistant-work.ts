import type {
  PersonalWorkItem,
  WorkGroup,
  OperationOutput
} from '@orca-cloud/project-assistant-contract'

type Translate = (key: string, fallback: string, values?: Record<string, string | number>) => string

export const workGroups: WorkGroup[] = ['action', 'attention', 'following', 'later']
export function workGroupNames(t: Translate) {
  return {
    action: t('projectAssistant.workAction', 'Needs my action'),
    attention: t('projectAssistant.workAttention', 'Needs attention'),
    following: t('projectAssistant.workFollowing', 'In progress'),
    later: t('projectAssistant.workLater', 'Later')
  }
}

function statusLabel(item: PersonalWorkItem, t: Translate) {
  switch (item.kind) {
    case 'inspect-submission':
      return t('projectAssistant.workPending', 'Awaiting review')
    case 'rework':
      return t('projectAssistant.workReturned', 'Needs rework')
    case 'create-task':
      return t('projectAssistant.workCreate', 'Create task')
    case 'start':
      return t('projectAssistant.workStart', 'Ready to start')
    case 'in-progress':
      if (item.risk === 'execution-failed') {
        return t('projectAssistant.workRunFailed', 'Run failed')
      }
      if (item.risk === 'unverified') {
        return t('projectAssistant.workRunUnknown', 'Run status unknown')
      }
      return t('projectAssistant.workFollowing', 'In progress')
    case 'review-plan':
      return t('projectAssistant.workReview', 'Review plan')
    case 'check-version':
      return t('projectAssistant.workCheckVersion', 'Check the new plan version')
    case 'awaiting-confirmation':
      return t('projectAssistant.workConfirm', 'Confirm dispatch')
    case 'awaiting-input':
      return t('projectAssistant.workInput', 'Session needs input')
    case 'awaiting-approval':
      return t('projectAssistant.workApproval', 'Session needs approval')
    case 'recovery-pending':
      return t('projectAssistant.workRecovery', 'Dispatch recovery pending')
    case 'question':
      return t('projectAssistant.workQuestion', 'A conversation needs your reply')
    case 'credential':
      return t('projectAssistant.workCredential', 'Secure confirmation required')
  }
}

function riskLabel(item: PersonalWorkItem, t: Translate) {
  switch (item.risk) {
    case undefined:
      return undefined
    case 'execution-failed':
      return t(
        'projectAssistant.workFailed',
        'The latest run failed. Check its report before retrying.'
      )
    case 'unverified':
      return t(
        'projectAssistant.workUnverified',
        'Unable to verify the run for 5 minutes or more. Check the host.'
      )
    case 'recovering':
      return t('projectAssistant.workRecovering', 'Check the original session before retrying.')
    case 'long-wait':
      return t('projectAssistant.workLongWait', 'Waiting for review for at least 24 hours.')
    case 'returned-twice':
      return item.repeatedChecks?.length
        ? t('projectAssistant.workRepeated', 'Failed twice in a row on checks {{checks}}.', {
            checks: item.repeatedChecks.join(', ')
          })
        : t('projectAssistant.workTwice', 'Returned twice in a row. Review the feedback.')
  }
}

export function workLabels(item: PersonalWorkItem, t: Translate, locale?: string) {
  const date = (at: string) =>
    new Date(at).toLocaleString(locale, { dateStyle: 'medium', timeStyle: 'short' })
  const status = statusLabel(item, t)
  const title = 'title' in item ? item.title : status
  const version =
    'currentVersion' in item
      ? [
          item.target.submission
            ? t('projectAssistant.workSubmission', 'v{{version}} · Submission #{{revision}}', {
                version: item.target.version,
                revision: item.target.submission
              })
            : `v${item.target.version}`,
          item.currentVersion !== item.target.version
            ? t('projectAssistant.workLatest', 'Latest version is v{{version}}', {
                version: item.currentVersion
              })
            : null
        ]
          .filter(Boolean)
          .join(' · ')
      : null
  const time =
    'expiresAt' in item
      ? t('projectAssistant.workExpires', 'Expires {{time}}', {
          time: new Date(item.expiresAt).toLocaleTimeString(locale)
        })
      : item.snoozedUntil
        ? t('projectAssistant.workWake', 'Returns {{time}}', { time: date(item.snoozedUntil) })
        : date(item.enteredAt)
  const verified = item.lastVerifiedAt
    ? t('projectAssistant.workVerified', 'Last verified {{time}}', {
        time: date(item.lastVerifiedAt)
      })
    : null
  return {
    status,
    title,
    details: [version, time, verified].filter(Boolean).join(' · '),
    risk: riskLabel(item, t)
  }
}

export function tomorrowMorning() {
  const date = new Date()
  date.setDate(date.getDate() + 1)
  date.setHours(9, 0, 0, 0)
  return date.toISOString()
}

export function customSnooze(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})$/.exec(value)
  if (!match) {
    return
  }
  const date = new Date(value.replace(' ', 'T'))
  if (!(date.getTime() > Date.now())) {
    return
  }
  const parts = [
    date.getFullYear(),
    date.getMonth() + 1,
    date.getDate(),
    date.getHours(),
    date.getMinutes()
  ]
  return parts.every((part, i) => part === Number(match[i + 1])) ? date.toISOString() : undefined
}

export function workRefreshDelay(page?: OperationOutput<'listMyWork'>) {
  let delay = 15000
  if (page) {
    const now = Date.parse(page.serverTime)
    for (const item of page.items) {
      const deadline = 'expiresAt' in item ? item.expiresAt : item.snoozedUntil
      if (deadline) {
        delay = Math.min(delay, Math.max(100, Date.parse(deadline) - now))
      }
    }
  }
  return delay
}
