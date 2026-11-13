import type { ContextVersion, Message } from '@orca-cloud/project-assistant-contract'
import { checkedExtraction } from '../conversation-agent/context-extraction.js'
import type { Extraction } from '../ports/model.js'

const explicitIntent =
  /记住|确定|决定|改为|改成|删除|去掉|不再|采用|remember|decided|confirm|replace|remove|delete|adopt/iu
const tentativeIntent =
  /也许|可能|或许|考虑|建议|试试|假如|如果|要不要|是否|不确定|未确定|没确定|没有决定|不要记住|别记住|maybe|perhaps|suggest|could|might|what if|not sure|not decided|do not remember/iu
const globalWithdrawal =
  /不要(?:保存|记住)|别(?:保存|记住)|假如|如果|假设|do not (?:save|remember)|don't (?:save|remember)|what if|hypothetical|suppose/iu
const priorDecisionReference =
  /以上|上述|前面|这些|刚才|整体|全部|所有|决定|决策|\b(?:above|all|these|that|this|decision|decisions|choice|choices|everything)\b/iu

function explicitFragment(text: string, fragment: string): boolean {
  const start = text.indexOf(fragment)
  if (start < 0 || text.indexOf(fragment, start + 1) >= 0 || globalWithdrawal.test(text))
    return false
  const boundaries = [
    0,
    ...Array.from(text.matchAll(/[。！？!?；;\n]|\.(?=\s|$)/gu), (match) => match.index + 1),
    text.length
  ]
  const sentences = boundaries.slice(1).map((end, index) => text.slice(boundaries[index], end))
  if (
    sentences.some(
      (sentence) => tentativeIntent.test(sentence) && priorDecisionReference.test(sentence)
    )
  )
    return false
  const from = boundaries.findLast((boundary) => boundary <= start) ?? 0
  const to = boundaries.find((boundary) => boundary >= start + fragment.length) ?? text.length
  const decision = text.slice(from, to)
  return explicitIntent.test(decision) && !tentativeIntent.test(decision)
}

// Automatic saves require both model intent and a verifiable fragment of the new message.
export function classifyContextExtraction(input: {
  extraction: Extraction
  message: Message
  context: ContextVersion
}): Extraction {
  const result = checkedExtraction(input.extraction, input.message, input.context)
  if (result.kind === 'none') return result
  const text = input.message.text
  const confirmed = result.patch.every((change) => {
    const fragment =
      change.kind === 'remove'
        ? input.context.entries.find((entry) => entry.id === change.entryId)?.text
        : change.text
    return fragment !== undefined && explicitFragment(text, fragment)
  })
  return {
    ...result,
    disposition: result.disposition === 'explicit' && confirmed ? 'explicit' : 'proposal'
  }
}
