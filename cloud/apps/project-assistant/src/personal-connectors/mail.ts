import { ImapFlow } from 'imapflow'
import type {
  PersonalConnectorItem,
  PersonalProvider
} from '@orca-cloud/project-assistant-contract'
import { fail } from '../project-domain/domain-error.js'

type MailProvider = Exclude<PersonalProvider, 'google'>
const domains = { qq: 'qq.com', '163': '163.com', '126': '126.com' }

export async function readMailbox(
  provider: MailProvider,
  email: string,
  code: string,
  filter?: string
): Promise<PersonalConnectorItem[]> {
  const domain = domains[provider]
  if (!email.toLowerCase().endsWith('@' + domain)) fail('invalid-input')
  const client = new ImapFlow({
    host: 'imap.' + domain,
    port: 993,
    secure: true,
    auth: { user: email, pass: code },
    clientInfo: { name: 'Orca', version: '1.0', vendor: 'Orca' },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 6000,
    greetingTimeout: 6000,
    socketTimeout: 8000
  })
  const close = () => client.close()
  client.on('error', close)
  const timer = setTimeout(close, 12000)
  try {
    await client.connect()
    const inbox = await client.mailboxOpen('INBOX', { readOnly: true })
    if (filter === undefined || !inbox.exists) return []
    // Filter decoded headers locally so Chinese subjects work on servers without UTF-8 SEARCH.
    const range = Math.max(1, inbox.exists - 99) + ':*'
    const messages = await client.fetchAll(range, { envelope: true, internalDate: true })
    const items: PersonalConnectorItem[] = []
    for (const message of messages.sort((a, b) => b.seq - a.seq)) {
      const sender = message.envelope?.from?.[0]
      const title = message.envelope?.subject ?? ''
      const from = [sender?.name, sender?.address].filter(Boolean).join(' ')
      if (!(title + ' ' + from).toLowerCase().includes(filter.toLowerCase())) continue
      const date = message.envelope?.date ?? message.internalDate
      const time = date instanceof Date && Number.isFinite(date.getTime()) ? date.toISOString() : ''
      items.push({
        title: title.slice(0, 320),
        detail: [from, time].filter(Boolean).join(' · ').slice(0, 400),
        excerpt: ''
      })
      if (items.length === 10) break
    }
    return items
  } finally {
    clearTimeout(timer)
    close()
  }
}
