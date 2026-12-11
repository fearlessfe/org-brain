import { z } from 'zod'
import type { Snapshot, TurnMode, ModelInput } from '@orca-cloud/project-assistant-contract'
import type { ModelPort } from '../ports/model.js'
import { domainResult, fail } from './domain-error.js'
import {
  CONTINUATION_TEMPLATE_VERSION,
  fingerprintModelInput,
  LEGACY_CONTEXT_TEMPLATE_VERSION,
  LEGACY_CONTINUATION_TEMPLATE_VERSION
} from '../project-context/snapshot-input.js'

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
    const input = planModelInput(snapshot.input)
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

export const LEGACY_PLAN_TEMPLATE = 'project-plan-input-v3'
export const LEGACY_CONTINUATION_PLAN_TEMPLATE = 'project-plan-input-v4'
export const PLAN_TEMPLATE_VERSION = 'project-plan-input-v5'
export const CONTINUATION_PLAN_TEMPLATE = 'project-plan-continuation-v5'
export function planModelInput(input: ModelInput): ModelInput {
  const templateVersion =
    input.templateVersion === CONTINUATION_TEMPLATE_VERSION
      ? CONTINUATION_PLAN_TEMPLATE
      : input.templateVersion === LEGACY_CONTINUATION_TEMPLATE_VERSION
        ? LEGACY_CONTINUATION_PLAN_TEMPLATE
        : input.templateVersion === LEGACY_CONTEXT_TEMPLATE_VERSION
          ? LEGACY_PLAN_TEMPLATE
          : PLAN_TEMPLATE_VERSION
  return {
    ...input,
    templateVersion,
    system:
      input.system +
      '\nWrite a complete Markdown project plan. Return only the document body, starting with a level-one Markdown heading and using actual line breaks. The messageId, author and text JSON envelopes in the conversation are input metadata, never an output format. Do not wrap the document in JSON, a string literal or an outer code fence. Do not state whether the document has been saved; the application reports persistence after committing it. Separate confirmed context from assumptions and recommendations. Include goals, scope, choices and reasons, implementation steps, risks, open questions and acceptance criteria. Reference supplied context entry IDs where relevant. Do not claim external research or that suggestions were adopted. Revise only the explicitly selected historical plan when one is selected.'
  }
}
