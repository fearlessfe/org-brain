// @protected-copy scope=file
import type * as React from 'react'
import type {
  ConversationId,
  GoogleSource,
  PersonalConnectorResult,
  ProjectAssistantBridge
} from '@orca-cloud/project-assistant-contract'
import { createNonSecureContextUuid } from './identifiers/non-secure-context-uuid'
import { personalConnectorLabels } from './personal-connector-labels'
import {
  connectorForm,
  connectorRows,
  officeProvider,
  type Accounts,
  type Command,
  type Details,
  type Provider,
  type Scope,
  type Translate
} from './office-connector-form'

type Search = Extract<PersonalConnectorResult, { kind: 'results' }>
type Results = Omit<Search, 'items'> & { items: (Search['items'][number] & { id: string })[] }
const clear: Details = { identifier: '', secret: '', department: '' }
export type PersonalConnectorProps = {
  subject: string
  conversationId: ConversationId
  request: ProjectAssistantBridge['personalConnector']
  officeRequest: ProjectAssistantBridge['officeConnector']
  openAuthorization: (url: string) => Promise<unknown>
}

export function createPersonalConnectorsHook({
  useEffect,
  useRef,
  useState
}: Pick<typeof React, 'useEffect' | 'useRef' | 'useState'>) {
  return function usePersonalConnectors(props: PersonalConnectorProps, scope: Scope, t: Translate) {
    const { subject, conversationId, request, officeRequest, openAuthorization } = props
    const [catalog, setCatalog] = useState<Accounts>()
    const [selected, setSelected] = useState<Provider>()
    const [service, setService] = useState<GoogleSource>()
    const [details, setDetails] = useState(clear)
    const [pending, setPending] = useState(false)
    const [filter, setFilter] = useState('')
    const [question, setQuestion] = useState('')
    const [results, setResults] = useState<Results>()
    const [confirm, setConfirm] = useState(false)
    const [busy, setBusy] = useState(true)
    const [error, setError] = useState('')
    const locked = useRef(false)
    const mounted = useRef(false)
    const providers = connectorRows(t, scope, catalog)
    const row = providers.find((p) => p.id === selected)
    const account = row?.revision ? row : undefined
    const google = selected === 'google'
    const source = service ?? account?.sources[0]
    const questions = Boolean(
      selected && officeProvider(selected)
        ? catalog?.office?.questions
        : catalog?.personal?.questions
    )
    const loadFailed = t(
      'projectAssistant.connectorLoadError',
      'Connectors are unavailable. Check the server configuration or try again.'
    )
    useEffect(() => {
      mounted.current = true
      let current = true
      async function load() {
        const context = { subject, conversationId }
        const [legacy, office] = await Promise.all([
          scope === 'personal'
            ? request({ ...context, action: { kind: 'list' } }).catch(() => undefined)
            : undefined,
          officeRequest({ ...context, scope, action: { kind: 'list' } }).catch(() => undefined)
        ])
        if (!current) {
          return
        }
        const accounts: Accounts = {
          personal:
            legacy?.kind === 'ok' && legacy.value.kind === 'catalog' ? legacy.value : undefined,
          office:
            office?.kind === 'ok' && office.value.kind === 'officeCatalog'
              ? office.value
              : undefined
        }
        if (accounts.personal || accounts.office) {
          setCatalog(accounts)
        } else {
          setError(loadFailed)
        }
        setBusy(false)
      }
      void load()
      return () => {
        mounted.current = false
        current = false
      }
    }, [subject, conversationId, scope, request, officeRequest, loadFailed])

    function chooseSource(next?: GoogleSource) {
      setService(next)
      setFilter('')
      setQuestion('')
      setResults(undefined)
      setError('')
    }
    function select(next?: Provider) {
      setSelected(next)
      setPending(false)
      setConfirm(false)
      setDetails(clear)
      chooseSource()
    }
    async function run(command: Command) {
      if (locked.current) {
        return
      }
      locked.current = true
      setBusy(true)
      setError('')
      setDetails((previous) => ({ ...previous, secret: '' }))
      setResults(undefined)
      const action = 'personal' in command ? command.personal : command.office.action
      try {
        const context = { subject, conversationId }
        const response =
          'office' in command
            ? await officeRequest({ ...context, ...command.office })
            : await request({ ...context, action: command.personal })
        if (!mounted.current) {
          return
        }
        if (response.kind === 'error') {
          if (response.error.code === 'attempt-conflict') {
            setError(
              t(
                'projectAssistant.connectorChanged',
                'Connection changed. Close and reopen connectors.'
              )
            )
            return
          }
          throw new Error('Connector unavailable')
        }
        const data = response.value
        if (data.kind === 'officeAuthorize' || data.kind === 'authorize') {
          await openAuthorization(data.url)
          setPending(true)
        } else if (data.kind === 'results') {
          setResults({
            ...data,
            items: data.items.map((item) => ({ ...item, id: createNonSecureContextUuid() }))
          })
        } else {
          setCatalog({
            ...catalog,
            ...(data.kind === 'officeCatalog' ? { office: data } : { personal: data })
          })
          select(action.kind === 'disconnect' ? undefined : selected)
        }
      } catch {
        if (action.kind === 'confirm' || action.kind === 'finishGoogle') {
          setPending(false)
        }
        setError(
          action.kind === 'connectMail'
            ? t(
                'projectAssistant.connectorMailError',
                'Check the address and authorization code, and make sure IMAP is enabled.'
              )
            : action.kind === 'read'
              ? t(
                  'projectAssistant.connectorReadError',
                  'Could not read this account. Retry or reconnect the account.'
                )
              : action.kind === 'connectDirectory' || action.kind === 'connectBot'
                ? t(
                    'projectAssistant.connectorAppError',
                    'Verify the credentials, access permissions and allowed server IP addresses.'
                  )
                : t(
                    'projectAssistant.connectorChangeError',
                    'Could not confirm the change. Reopen connectors to check and try again.'
                  )
        )
      } finally {
        locked.current = false
        setBusy(false)
      }
    }

    const form = connectorForm(t, scope, selected, pending, details)
    function connect() {
      if (form.command) {
        void run(form.command)
      }
    }
    function read() {
      if (!selected || !account?.revision || account.unavailable) {
        return
      }
      const input = {
        kind: 'read' as const,
        revision: account.revision,
        filter: filter.trim(),
        ...(question.trim() && { question: question.trim() })
      }
      if (officeProvider(selected)) {
        void run({ office: { scope, action: { ...input, provider: selected } } })
      } else {
        const target = selected === 'google' ? source : selected
        if (target) {
          void run({ personal: { ...input, source: target } })
        }
      }
    }
    function disconnect() {
      if (!selected || !account?.revision || !account.manage) {
        return
      }
      if (!confirm) {
        setConfirm(true)
        return
      }
      const { revision } = account
      void run(
        officeProvider(selected)
          ? { office: { scope, action: { kind: 'disconnect', provider: selected, revision } } }
          : { personal: { kind: 'disconnect', provider: selected, revision } }
      )
    }
    return {
      catalog,
      account,
      providers,
      selected,
      select,
      google,
      source,
      chooseSource,
      questions,
      filter,
      question,
      fields: form.fields,
      setup: form.setup,
      connectLabel: form.connectLabel,
      valid: !!form.command,
      details,
      update(key: keyof Details, value: string) {
        setDetails((previous) => ({ ...previous, [key]: value }))
      },
      setFilter(value: string) {
        setFilter(value)
        setResults(undefined)
      },
      setQuestion(value: string) {
        setQuestion(value)
        setResults(undefined)
      },
      confirm,
      setConfirm,
      busy,
      results,
      error,
      connect,
      read,
      disconnect,
      ...personalConnectorLabels(t, {
        scope,
        selected,
        source,
        filter,
        question,
        questions,
        workspaceName: catalog?.office?.workspaceName
      })
    }
  }
}
