import type { OperationOutput, ParallelPlan } from '@orca-cloud/project-assistant-contract'

const ordinal = ['一', '二', '三', '四', '五', '六']
const synthesis =
  /汇总|综合前|整合|合并|基于前|根据前|结合前|依赖前|summari[sz]e|consolidate|combine|synthesi[sz]e/i
const dependency = /依赖|基于|根据|待.+?完成后|depends on|based on/i

function references(text: string) {
  return Array.from(
    text.matchAll(/(?:第\s*([1-6一二三四五六])\s*(?:节|部分|项)|(?:section\s+|#)([1-6])\b)/gi),
    (match) => {
      const n = match[1] ?? match[2]
      return Number(n) ? Number(n) - 1 : ordinal.indexOf(n)
    }
  )
}

export function splitSections(criteria: string[], markdown: string): ParallelPlan['sections'] {
  const rules = markdown.split(/[。；;\n]/).flatMap((line) => {
    const part = line.slice(0, 500)
    const start = part.search(dependency)
    if (start < 0) {
      return []
    }
    const subject = references(part.slice(0, start)).at(-1)
    return subject === undefined ? [] : [{ subject, text: part.slice(start) }]
  })
  return criteria.map((criterion, i) => {
    const instructions = [
      criterion,
      ...rules.filter((rule) => rule.subject === i).map((rule) => rule.text)
    ]
    const all = instructions.some((line) => synthesis.test(line))
    const required = new Set(
      instructions.filter((line) => dependency.test(line)).flatMap(references)
    )
    const dependsOn = criteria
      .slice(0, i)
      .map((_, n) => n)
      .filter((n) => all || required.has(n))
    return { agent: i % 2 === 0 ? 'codex' : 'claude', dependsOn }
  })
}

export function supportsParallelDelivery(
  host: OperationOutput<'listExecutionHosts'>['hosts'][number]
) {
  return (
    host.supportsParallel &&
    host.supportsVerification &&
    host.capabilities?.agents.includes('codex') &&
    host.capabilities.agents.includes('claude')
  )
}
