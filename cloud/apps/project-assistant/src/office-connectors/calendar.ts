import { createHash, randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { PersonalConnectorItem } from '@orca-cloud/project-assistant-contract'
import { ding, lark, wecom, token, feishuResponse, type RequestVendor } from './http.js'

export const Bot = z.object({ botId: token, secret: token })
const week = 7 * 86400 * 1000
const field = z.string().optional()
function record(title = '', start = '', location = ''): PersonalConnectorItem {
  return {
    title: title.slice(0, 320),
    detail: [start, location].filter(Boolean).join(' · ').slice(0, 400),
    excerpt: ''
  }
}
export function matches(items: PersonalConnectorItem[], filter: string) {
  return items
    .filter((item) => (item.title + ' ' + item.detail).toLowerCase().includes(filter.toLowerCase()))
    .sort((a, b) => a.detail.localeCompare(b.detail))
    .slice(0, 10)
}

export async function dingCalendar(access: string, request: RequestVendor) {
  const headers = { 'x-acs-dingtalk-access-token': access }
  const user = z
    .object({ unionId: token, nick: field })
    .parse(await request(ding + '/contact/users/me', undefined, headers))
  const now = Date.now()
  const params = new URLSearchParams({
    timeMin: new Date(now).toISOString(),
    timeMax: new Date(now + week).toISOString(),
    maxResults: '100',
    showDeleted: 'false'
  })
  const event = z.object({
    summary: field,
    status: field,
    start: z.object({ dateTime: field, date: field }).optional(),
    location: z.object({ displayName: field }).optional()
  })
  const data = await request(
    ding +
      '/calendar/users/' +
      encodeURIComponent(user.unionId) +
      '/calendars/primary/events?' +
      params,
    undefined,
    headers
  )
  const { events } = z.object({ events: z.array(event).default([]) }).parse(data)
  return {
    label: (user.nick ?? '').slice(0, 200),
    items: events
      .filter((e) => !e.status?.toLowerCase().startsWith('cancel'))
      .map((e) => record(e.summary, e.start?.dateTime ?? e.start?.date, e.location?.displayName))
  }
}

export async function feishuCalendar(access: string, request: RequestVendor) {
  const now = Date.now()
  const params = new URLSearchParams({
    start_time: String(Math.floor(now / 1000)),
    end_time: String(Math.floor((now + week) / 1000))
  })
  const data = await request(
    lark + '/calendar/v4/calendars/primary/events/instance_view?' + params,
    undefined,
    { Authorization: 'Bearer ' + access }
  )
  const event = z.object({
    status: field,
    summary: field,
    start_time: z.object({ timestamp: field, date: field }).optional(),
    location: z.object({ name: field }).optional()
  })
  const { items } = z
    .object({ items: z.array(event).default([]) })
    .parse(feishuResponse.parse(data).data)
  return {
    label: '',
    items: items
      .filter((e) => e.status !== 'cancelled')
      .map((e) => {
        const time = e.start_time
        return record(
          e.summary,
          time?.timestamp ? new Date(Number(time.timestamp) * 1000).toISOString() : time?.date,
          e.location?.name
        )
      })
  }
}

// The WeCom CLI gateway accepts local date strings in the bot's China time zone.
function chinaTime(ms: number) {
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

export async function wecomCalendar(bot: z.infer<typeof Bot>, request: RequestVendor) {
  const now = Date.now()
  const time = Math.floor(now / 1000)
  const nonce = 'cli_' + now + '_' + randomBytes(8).toString('hex')
  const signature = createHash('sha256')
    .update(bot.secret + bot.botId + time + nonce)
    .digest('hex')
  const auth = await request(wecom + '/cgi-bin/aibot/cli/get_cli_config', {
    bot_id: bot.botId,
    time,
    nonce,
    signature,
    bind_source: 1
  })
  const { token: access } = z.object({ errcode: z.literal(0), token }).parse(auth)
  const payload = JSON.stringify({ begin_time: chinaTime(now), end_time: chinaTime(now + week) })
  const data = await request(
    wecom + '/cli/calendar/schedules/list',
    { payload },
    { Authorization: 'Bearer ' + access }
  )
  const outer = z.object({ errcode: z.literal(0), results_json: z.string() }).parse(data)
  const inner = z
    .object({ result: z.string(), error: z.null().optional() })
    .parse(JSON.parse(outer.results_json))
  const schedule = z.object({ subject: field, begin_time: field, location: field })
  const { schedule_list } = z
    .object({ schedule_list: z.array(schedule).default([]) })
    .parse(JSON.parse(inner.result))
  return schedule_list.map((s) => record(s.subject, s.begin_time, s.location))
}
