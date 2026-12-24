import { z } from 'zod'
import type { OfficeProvider, PersonalConnectorItem } from '@orca-cloud/project-assistant-contract'
import { ding, lark, wecom, feishuResponse, token, type RequestVendor } from './http.js'

export const Directory = z.object({ appId: token, secret: token, department: token })
type Settings = z.infer<typeof Directory>
const people = z.array(z.object({ name: z.string().min(1) }))
const ok = z.object({ errcode: z.literal(0) })
const numeric = z.string().regex(/^[1-9]\d{0,14}$/)

async function names(
  provider: OfficeProvider,
  { appId, secret, department }: Settings,
  request: RequestVendor
) {
  if (provider === 'wecom') {
    numeric.parse(department)
    const auth = await request(
      wecom + '/cgi-bin/gettoken?' + new URLSearchParams({ corpid: appId, corpsecret: secret })
    )
    const access_token = ok.extend({ access_token: token }).parse(auth).access_token
    const list = await request(
      wecom +
        '/cgi-bin/user/simplelist?' +
        new URLSearchParams({
          access_token,
          department_id: department,
          fetch_child: '0'
        })
    )
    return ok.extend({ userlist: people }).parse(list).userlist.slice(0, 100)
  }
  if (provider === 'dingtalk') {
    numeric.parse(department)
    const auth = await request(ding + '/oauth2/accessToken', { appKey: appId, appSecret: secret })
    const { accessToken } = z.object({ accessToken: token }).parse(auth)
    const list = await request(
      'https://oapi.dingtalk.com/topapi/user/listsimple?access_token=' +
        encodeURIComponent(accessToken),
      {
        dept_id: Number(department),
        cursor: 0,
        size: 100
      }
    )
    return ok.extend({ result: z.object({ list: people }) }).parse(list).result.list
  }
  const auth = await request(lark + '/auth/v3/tenant_access_token/internal', {
    app_id: appId,
    app_secret: secret
  })
  const access = z
    .object({ code: z.literal(0), tenant_access_token: token })
    .parse(auth).tenant_access_token
  const params = new URLSearchParams({
    department_id: department,
    department_id_type: department.startsWith('od-') ? 'open_department_id' : 'department_id',
    page_size: '50'
  })
  const members: z.infer<typeof people> = []
  for (let page = 0; page < 2; page++) {
    const result = await request(
      lark + '/contact/v3/users/find_by_department?' + params,
      undefined,
      { Authorization: 'Bearer ' + access }
    )
    const data = z
      .object({
        items: people.default([]),
        has_more: z.boolean().optional(),
        page_token: z.string().optional()
      })
      .parse(feishuResponse.parse(result).data)
    members.push(...data.items)
    if (!data.has_more || !data.page_token) break
    params.set('page_token', data.page_token)
  }
  return members
}

export async function directoryMembers(
  provider: OfficeProvider,
  settings: Settings,
  request: RequestVendor,
  filter = ''
): Promise<PersonalConnectorItem[]> {
  const members = await names(provider, settings, request)
  return members
    .slice(0, 100)
    .filter(({ name }) => name.toLowerCase().includes(filter.toLowerCase()))
    .slice(0, 10)
    .map(({ name }) => ({ title: name.slice(0, 320), detail: '', excerpt: '' }))
}
