import type { ResponsePart } from '@orca-cloud/project-assistant-contract'

export function clientResponseParts(
  parts: ResponsePart[] | undefined,
  userRequests: string | undefined,
  localDispatches?: string | undefined
) {
  const allowUserRequests = userRequests === '1'
  const allowLocalDispatches = localDispatches === '1'
  if (allowUserRequests && allowLocalDispatches) return parts
  return parts?.map((part) => {
    if (part.kind !== 'tool') return part
    const {
      question,
      answer,
      localDispatch,
      ...activity
    } = part
    return {
      ...activity,
      ...(allowUserRequests && question !== undefined ? { question } : {}),
      ...(allowUserRequests && answer !== undefined ? { answer } : {}),
      ...(allowLocalDispatches && localDispatch !== undefined ? { localDispatch } : {})
    }
  })
}
