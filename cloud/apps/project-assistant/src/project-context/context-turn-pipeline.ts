import type { ContextVersion, Message } from '@orca-cloud/project-assistant-contract'
import type { GenerationClaim } from '../ports/generation.js'
import type { ModelPort } from '../ports/model.js'
import type { GenerationDomain } from '../generation/generation-domain.js'
import { DomainError, fail } from '../project-domain/domain-error.js'
import { classifyContextExtraction } from './context-extraction.js'

export async function extractTurnContext(input: {
  claim: GenerationClaim
  context: ContextVersion
  message: Message
  model: Pick<ModelPort, 'extract'>
  domain: Pick<GenerationDomain, 'commit'>
  signal: AbortSignal
}) {
  if (input.signal.aborted) fail('cancelled')
  const extracted = await input.model.extract({
    message: input.message,
    context: input.context,
    signal: input.signal
  })
  if (input.signal.aborted) fail('cancelled')
  if (extracted.kind === 'error') throw new DomainError(extracted.error)
  const { checkout } = extracted.value
  const result = classifyContextExtraction({ ...input, extraction: extracted.value.extraction })
  if (result.kind === 'none') {
    const completed = await input.domain.commit({
      claim: input.claim,
      change: {
        kind: 'extraction-complete',
        checkout,
        expectedVersion: input.context.version
      }
    })
    if (completed.kind === 'error') throw new DomainError(completed.error)
    return
  }
  if (result.disposition === 'explicit') {
    const committed = await input.domain.commit({
      claim: input.claim,
      change: {
        kind: 'context',
        checkout,
        expectedVersion: result.baseVersion,
        patch: result.patch
      }
    })
    if (committed.kind === 'ok') return
    if (committed.error.code !== 'version-conflict') throw new DomainError(committed.error)
  }
  const proposal = await input.domain.commit({
    claim: input.claim,
    change: {
      kind: 'proposal',
      checkout,
      expectedVersion: result.baseVersion,
      patch: result.patch,
      messageId: input.message.id
    }
  })
  if (proposal.kind === 'error') throw new DomainError(proposal.error)
}
