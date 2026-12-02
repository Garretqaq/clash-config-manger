import { NO_VALUE_TYPES, parseRulesList, serializeRules, type RuleItem } from './clash-rules'
import { ruleProviderRecordToItem, type RuleProviderItem } from './clash-rule-providers'
import type { RuleProviderRecord, RuleSnippetRecord } from './types'

/**
 * 把规则片段的规则合并进当前规则：
 * - 完全重复的规则跳过
 * - 当前已有 MATCH/FINAL 时，片段里的终端规则跳过（避免两条兜底）
 * - 新规则插到当前 MATCH/FINAL 之前，保持兜底规则在末尾
 */
export function applySnippetRules(
  current: RuleItem[],
  snippetRules: string[]
): { rules: RuleItem[]; added: number; skipped: number } {
  const incoming = parseRulesList(snippetRules)
  const existingKeys = new Set(serializeRules(current))
  const hasTerminal = current.some((rule) => NO_VALUE_TYPES.has(rule.type))

  const additions: RuleItem[] = []
  // 片段中的 MATCH/FINAL 单独收集，只在结果末尾保留一条
  const terminalAdditions: RuleItem[] = []
  let skipped = 0

  for (const rule of incoming) {
    const isTerminal = NO_VALUE_TYPES.has(rule.type)
    const key = serializeRules([rule])[0] ?? ''
    if (existingKeys.has(key)) {
      skipped += 1
      continue
    }
    if (isTerminal) {
      // 当前已有兜底规则，或片段内已有另一条兜底：丢弃
      if (hasTerminal || terminalAdditions.length > 0) {
        skipped += 1
        continue
      }
      terminalAdditions.push(rule)
    } else {
      additions.push(rule)
    }
    existingKeys.add(key)
  }

  const merged = [...additions, ...terminalAdditions]
  const firstTerminal = current.findIndex((rule) => NO_VALUE_TYPES.has(rule.type))
  const rules =
    firstTerminal === -1
      ? [...current, ...merged]
      : [...current.slice(0, firstTerminal), ...merged, ...current.slice(firstTerminal)]

  return { rules, added: merged.length, skipped }
}

/**
 * 把规则片段依赖的规则集加入当前引用列表（按 ID 去重，保留原有顺序）
 */
export function applySnippetProviders(
  current: RuleProviderItem[],
  snippet: RuleSnippetRecord,
  library: RuleProviderRecord[]
): { providers: RuleProviderItem[]; missing: string[] } {
  const byId = new Map(library.map((record) => [record.id, record]))
  const selected = new Set(
    current.map((item) => item.id).filter((id): id is string => Boolean(id))
  )

  const providers = [...current]
  const missing: string[] = []

  for (const id of snippet.providerIds) {
    if (selected.has(id)) continue
    const record = byId.get(id)
    if (!record) {
      missing.push(id)
      continue
    }
    providers.push(ruleProviderRecordToItem(record))
    selected.add(id)
  }

  return { providers, missing }
}
