// @protected-copy scope=file
import { officeProvider, type Provider, type Scope } from './office-connector-form'
import type { GoogleSource } from '@orca-cloud/project-assistant-contract'

type Settings = {
  selected?: Provider
  source?: GoogleSource
  scope: Scope
  workspaceName?: string
  filter: string
  question: string
  questions: boolean
}

export function personalConnectorLabels(
  t: (key: string, fallback: string) => string,
  { selected, source, scope, workspaceName, filter, question, questions }: Settings
) {
  const workspace = scope === 'workspace'
  const names = {
    qq: t('projectAssistant.connectorQQ', 'QQ Mail'),
    '163': t('projectAssistant.connector163', 'NetEase 163 Mail'),
    '126': t('projectAssistant.connector126', 'NetEase 126 Mail'),
    google: 'Google Workspace',
    dingtalk: t('projectAssistant.connectorDing', 'DingTalk'),
    feishu: t('projectAssistant.connectorFeishu', 'Feishu'),
    wecom: t('projectAssistant.connectorWecom', 'WeCom'),
    gmail: 'Gmail',
    calendar: t('projectAssistant.connectorCalendar', 'Calendar'),
    drive: t('projectAssistant.connectorDrive', 'Drive')
  }
  return {
    names,
    tabs: [
      { value: 'personal' as const, label: t('projectAssistant.connectorPersonal', 'Personal') },
      { value: 'workspace' as const, label: t('projectAssistant.connectorWorkspace', 'Workspace') }
    ],
    questionLabel: t('projectAssistant.connectorQuestion', 'Ask about these results (optional)'),
    back: t('projectAssistant.connectorBack', 'Back'),
    cancel: t('projectAssistant.connectorCancel', 'Cancel'),
    working: t('projectAssistant.connectorWorking', 'Working…'),
    title: selected ? names[selected] : t('projectAssistant.connectorTitle', 'Connectors'),
    privacy: workspace
      ? [
          workspaceName,
          t(
            'projectAssistant.connectorWorkspacePrivacy',
            'The owner manages connections. Members can search the shared directory. Results stay out of chat and project memory.'
          )
        ]
          .filter(Boolean)
          .join(' · ')
      : t(
          'projectAssistant.connectorPrivacy',
          'Only you see these queries and results. They stay out of shared chats and project memory. Closing clears this view.'
        ),
    filterLabel: workspace
      ? t('projectAssistant.connectorNameSearch', 'Name · first 100 department members')
      : (selected && officeProvider(selected)) || source === 'calendar'
        ? t('projectAssistant.connectorEvents', 'Event keywords · next 7 days')
        : selected === 'google'
          ? source === 'gmail'
            ? t('projectAssistant.connectorGmailSearch', 'Gmail search')
            : t('projectAssistant.connectorFileSearch', 'Drive search')
          : t(
              'projectAssistant.connectorHeaderSearch',
              'Subject or sender · last 100 inbox messages'
            ),
    readLabel: question.trim()
      ? t('projectAssistant.connectorAsk', 'Ask privately')
      : filter.trim()
        ? t('projectAssistant.connectorFind', 'Search')
        : t('projectAssistant.connectorRecent', 'Show results'),
    notice: !questions
      ? t('projectAssistant.connectorLimit', 'Up to 10 results.')
      : t(
          'projectAssistant.connectorNotice',
          'Up to 10 results. Asking a question sends the question and these results to the cloud model. Searching alone does not.'
        ),
    remove: t('projectAssistant.connectorDisconnect', 'Disconnect'),
    removeHint: workspace
      ? t(
          'projectAssistant.connectorWorkspaceRemove',
          'Disconnect this directory for everyone in this workspace? Personal connections will stay active.'
        )
      : t(
          'projectAssistant.connectorRemoveHint',
          'Remove this saved connection on all your devices? You can reconnect later.'
        ),
    disabled: t('projectAssistant.connectorDisabled', 'Not configured on this server.'),
    empty: t('projectAssistant.connectorEmpty', 'No matching results.'),
    answerFailed: t(
      'projectAssistant.connectorAnswerFailed',
      'The assistant could not answer. Your search results are below.'
    )
  }
}
