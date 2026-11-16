import type { ResponsePart } from '@orca-cloud/project-assistant-contract'

export function clientResponseParts(
  parts: ResponsePart[] | undefined,
  userRequests: string | undefined
) {
  if (userRequests === '1') return parts
  return parts?.map((part) => {
    if (part.kind !== 'tool') return part
    const { question: _question, answer: _answer, ...activity } = part
    return activity
  })
}
