import { z } from 'zod'
import type { Snapshot, TurnMode } from '@orca-cloud/project-assistant-contract'
import type { ModelPort } from '../ports/model.js'
import { domainResult, fail } from './domain-error.js'
import { fingerprintModelInput } from '../project-context/snapshot-input.js'

export function preparePlanInput(options: {
  snapshot: Snapshot
  mode: TurnMode
  model: Pick<ModelPort, 'countTokens'>
  signal: AbortSignal
}) {
  return domainResult(async () => {
    const { snapshot, mode, signal } = options
    if (mode.kind === 'chat') return snapshot
    if (signal.aborted) fail('cancelled')
    if (
      mode.kind === 'revise-plan' &&
      (snapshot.plan?.planId !== mode.planId || snapshot.plan.version !== mode.expectedPlanVersion)
    )
      fail('invalid-input')
    const input = {
      ...snapshot.input,
      templateVersion: 'project-plan-input-v3',
      system:
        snapshot.input.system +
        '\nWrite a complete Markdown project plan. Return only the document body, starting with a level-one Markdown heading and using actual line breaks. The messageId, author and text JSON envelopes in the conversation are input metadata, never an output format. Do not wrap the document in JSON, a string literal or an outer code fence. Do not state whether the document has been saved; the application reports persistence after committing it. Separate confirmed context from assumptions and recommendations. Include goals, scope, choices and reasons, implementation steps, risks, open questions and acceptance criteria. Reference supplied context entry IDs where relevant. Do not claim external research or that suggestions were adopted. Revise only the explicitly selected historical plan when one is selected.'
    }
    const count = await options.model.countTokens({ input, signal })
    if (signal.aborted) fail('cancelled')
    if (count.kind === 'error') fail(count.error.code)
    const measured = z
      .object({
        tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
        counterVersion: z.string().min(1)
      })
      .parse(count.value)
    if (measured.counterVersion !== snapshot.budget.counterVersion) fail('service-unavailable')
    if (measured.tokens > snapshot.budget.inputTokens) fail('input-too-large')
    return {
      ...snapshot,
      input,
      inputFingerprint: fingerprintModelInput(input),
      budget: { ...snapshot.budget, countedInputTokens: measured.tokens }
    }
  })
}
