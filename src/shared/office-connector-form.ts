// @protected-copy scope=file
import type {
  GoogleSource,
  OfficeConnectorInput,
  OfficeConnectorResult,
  OfficeProvider,
  PersonalConnectorAction,
  PersonalConnectorResult,
  PersonalProvider
} from '@orca-cloud/project-assistant-contract'

export type Scope = OfficeConnectorInput['scope']
export type Provider = PersonalProvider | OfficeProvider
export type Translate = (key: string, fallback: string) => string
export type Accounts = {
  personal?: Extract<PersonalConnectorResult, { kind: 'catalog' }>
  office?: Extract<OfficeConnectorResult, { kind: 'officeCatalog' }>
}

export type Command =
  | { personal: PersonalConnectorAction }
  | {
      office:
        | Omit<Extract<OfficeConnectorInput, { scope: 'personal' }>, 'conversationId' | 'subject'>
        | Omit<Extract<OfficeConnectorInput, { scope: 'workspace' }>, 'conversationId' | 'subject'>
    }

export type Details = { identifier: string; secret: string; department: string }
type Field = {
  key: keyof Details
  label: string
  type: 'text' | 'password' | 'email'
  maxLength: number
  pin?: boolean
}

export function officeProvider(id: Provider): id is OfficeProvider {
  return id === 'dingtalk' || id === 'feishu' || id === 'wecom'
}

export function connectorForm(
  t: Translate,
  scope: Scope,
  id: Provider | undefined,
  pending: boolean,
  details: Details
) {
  const fields: Field[] = []
  const identifier = details.identifier.trim()
  const secret = details.secret.trim()
  const department = details.department.trim()
  const pinLabel = t('projectAssistant.connectorConfirmCode', 'Confirmation code')
  const connect = t('projectAssistant.connectorConnect', 'Connect')
  const confirm = t(
    'projectAssistant.connectorPin',
    'Enter the 8-digit code shown in your browser within 3 minutes.'
  )
  let command: Command | undefined
  if (!id) {
    return { fields, command, setup: '', connectLabel: connect }
  }
  if (officeProvider(id) && scope === 'workspace') {
    const appLabel = id === 'wecom' ? 'Corp ID' : id === 'dingtalk' ? 'Client ID' : 'App ID'
    const secretLabel =
      id === 'wecom' ? 'Secret' : id === 'dingtalk' ? 'Client Secret' : 'App Secret'
    fields.push(
      { key: 'identifier', label: appLabel, type: 'text', maxLength: 160 },
      {
        key: 'department',
        label: t('projectAssistant.connectorDepartment', 'Department ID'),
        type: 'text',
        maxLength: 160
      },
      { key: 'secret', label: secretLabel, type: 'password', maxLength: 512 }
    )
    if (identifier && secret && department) {
      command = {
        office: {
          scope,
          action: { kind: 'connectDirectory', provider: id, appId: identifier, secret, department }
        }
      }
    }
    return {
      fields,
      command,
      setup: t(
        'projectAssistant.connectorSetupDirectory',
        'Use a dedicated enterprise app with read access to one department. Current and future workspace members can look up names in that department.'
      ),
      connectLabel: t('projectAssistant.connectorShareDirectory', 'Connect for this workspace')
    }
  }
  if (id === 'wecom') {
    fields.push(
      { key: 'identifier', label: 'Bot ID', type: 'text', maxLength: 160 },
      { key: 'secret', label: 'Secret', type: 'password', maxLength: 512 }
    )
    if (identifier && secret) {
      command = {
        office: {
          scope: 'personal',
          action: { kind: 'connectBot', provider: id, botId: identifier, secret }
        }
      }
    }
    return {
      fields,
      command,
      setup: t(
        'projectAssistant.connectorSetupWecom',
        'Use your own WeCom AI bot with calendar access. Enter its Bot ID and Secret, never an enterprise app secret.'
      ),
      connectLabel: connect
    }
  }
  if (id === 'google' || id === 'dingtalk' || id === 'feishu') {
    if (pending) {
      fields.push({ key: 'secret', type: 'password', label: pinLabel, maxLength: 8, pin: true })
    }
    if (!pending || /^\d{8}$/.test(secret)) {
      command =
        id === 'google'
          ? { personal: pending ? { kind: 'finishGoogle', code: secret } : { kind: 'startGoogle' } }
          : {
              office: {
                scope: 'personal',
                action: pending
                  ? { kind: 'confirm', provider: id, pin: secret }
                  : { kind: 'authorize', provider: id }
              }
            }
    }
    return {
      fields,
      command,
      setup: pending
        ? confirm
        : id === 'google'
          ? t(
              'projectAssistant.connectorGoogleSetup',
              'Choose which services to allow in Google. Return here with the confirmation code.'
            )
          : t(
              'projectAssistant.connectorSetupOffice',
              'Authorize your calendar in the browser, then return here with the confirmation code.'
            ),
      connectLabel: pending
        ? connect
        : id === 'google'
          ? t('projectAssistant.connectorSignIn', 'Continue with Google')
          : t('projectAssistant.connectorAuthorize', 'Authorize in browser')
    }
  }
  fields.push(
    {
      key: 'identifier',
      type: 'email',
      label: t('projectAssistant.connectorEmail', 'Email address'),
      maxLength: 254
    },
    {
      key: 'secret',
      type: 'password',
      label: t('projectAssistant.connectorAuthCode', 'IMAP authorization code'),
      maxLength: 256
    }
  )
  if (secret && identifier.toLowerCase().endsWith(`@${id}.com`)) {
    command = { personal: { kind: 'connectMail', provider: id, email: identifier, code: secret } }
  }
  return {
    fields,
    command,
    setup: t(
      'projectAssistant.connectorMailSetup',
      'Enable IMAP in webmail settings and generate an authorization code. Use that code here, never your account password.'
    ),
    connectLabel: connect
  }
}

export function connectorRows(t: Translate, scope: Scope, catalog: Accounts | undefined) {
  const workspace = scope === 'workspace'
  const personal = catalog?.personal
  const office = catalog?.office
  const ids: Provider[] = workspace
    ? ['dingtalk', 'wecom', 'feishu']
    : ['qq', '163', '126', 'google', 'dingtalk', 'wecom', 'feishu']
  const calendar = t('projectAssistant.connectorSchedule', 'Personal calendar')
  const directory = t('projectAssistant.connectorDirectory', 'Department members')
  const connected = t('projectAssistant.connectorConnected', 'Connected')
  return ids.map((id) => {
    const isOffice = officeProvider(id)
    const entry = isOffice
      ? office?.accounts.find((a) => a.provider === id)
      : personal?.accounts.find((a) => a.provider === id)
    const unavailable = isOffice
      ? !office?.available.includes(id)
      : !personal || (id === 'google' && !personal.google)
    const manage = isOffice ? !!office?.manage : true
    const detail = entry
      ? 'email' in entry
        ? entry.email
        : workspace
          ? `${directory} · ${entry.label}`
          : `${calendar} · ${entry.label || connected}`
      : unavailable
        ? t('projectAssistant.connectorDisabled', 'Not configured on this server.')
        : !manage
          ? t('projectAssistant.connectorOwnerOnly', 'Waiting for the workspace owner to connect.')
          : workspace
            ? directory
            : isOffice
              ? calendar
              : ''
    const sources: GoogleSource[] = entry && 'sources' in entry ? entry.sources : []
    return {
      id,
      detail,
      manage,
      unavailable,
      revision: entry?.revision,
      sources,
      mail: !isOffice && id !== 'google',
      disabled: !entry && (unavailable || !manage)
    }
  })
}
