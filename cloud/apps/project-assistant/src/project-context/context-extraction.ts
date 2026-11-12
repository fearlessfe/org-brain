import type { ContextVersion, Message } from '@orca-cloud/project-assistant-contract'
import { checkedExtraction } from '../conversation-agent/context-extraction.js'
import type { Extraction } from '../ports/model.js'

// Automatic saves require both model intent and a verifiable fragment of the new message.
export function classifyContextExtraction(input: {
  extraction: Extraction
  message: Message
  context: ContextVersion
}): Extraction {
  const result = checkedExtraction(input.extraction, input.message, input.context)
  if (result.kind === 'none') return result
  const text = input.message.text
  const explicit =
    /记住|确定|决定|改为|改成|删除|去掉|不再|采用|remember|decided|confirm|replace|remove|delete|adopt/iu.test(
      text
    )
  const tentative =
    /也许|可能|或许|考虑|建议|试试|假如|如果|要不要|是否|不确定|未确定|没确定|没有决定|不要记住|别记住|maybe|perhaps|suggest|could|might|what if|not sure|not decided|do not remember/iu.test(
      text
    )
  const grounded = result.patch.every((change) => {
    const fragment =
      change.kind === 'remove'
        ? input.context.entries.find((entry) => entry.id === change.entryId)?.text
        : change.text
    return fragment !== undefined && text.includes(fragment)
  })
  return {
    ...result,
    disposition:
      result.disposition === 'explicit' && explicit && !tentative && grounded
        ? 'explicit'
        : 'proposal'
  }
}
