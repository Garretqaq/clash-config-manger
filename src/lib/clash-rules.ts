import yaml from 'js-yaml'
import type { ClashConfig } from './types'

export type RuleItem = { type: string; value: string; target: string; noResolve?: boolean }

// 无 value 段的规则类型（只有 TYPE,TARGET）
export const NO_VALUE_TYPES = new Set(['MATCH', 'FINAL'])

// 支持 no-resolve 尾段的规则类型
export const NO_RESOLVE_TYPES = new Set(['IP-CIDR', 'IP-CIDR6', 'IP-ASN', 'GEOIP', 'RULE-SET'])

/**
 * 括号层级感知的逗号拆分器：保留 AND/OR/NOT/SUB-RULE 等复合规则括号内的逗号
 */
function splitRuleParts(line: string): string[] {
  const parts: string[] = []
  let current = ''
  let depth = 0

  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === '(') {
      depth += 1
      current += ch
    } else if (ch === ')') {
      if (depth > 0) depth -= 1
      current += ch
    } else if (ch === ',' && depth === 0) {
      parts.push(current)
      current = ''
    } else {
      current += ch
    }
  }
  parts.push(current)
  return parts
}

/**
 * 从原始规则字符串数组解析出结构化规则列表
 */
export function parseRulesList(rawRules: unknown[]): RuleItem[] {
  if (!Array.isArray(rawRules)) return []

  const items: RuleItem[] = []
  for (const line of rawRules) {
    if (typeof line !== 'string') continue
    const trimmedLine = line.trim()
    if (!trimmedLine) continue

    const parts = splitRuleParts(trimmedLine)
    const type = (parts[0] ?? '').trim().toUpperCase()
    if (!type) continue

    if (NO_VALUE_TYPES.has(type)) {
      items.push({ type, value: '', target: parts.slice(1).join(',').trim() })
      continue
    }

    const value = (parts[1] ?? '').trim()
    const tail = parts.slice(2).map((p) => p.trim())
    // 仅对支持 no-resolve 的类型剥离末尾的 no-resolve；其余尾段原样保留在 target
    if (NO_RESOLVE_TYPES.has(type) && tail[tail.length - 1]?.toLowerCase() === 'no-resolve') {
      items.push({ type, value, target: tail.slice(0, -1).join(','), noResolve: true })
      continue
    }
    items.push({ type, value, target: tail.join(',') })
  }

  return items
}

// 从 YAML content 解析出结构化规则列表
export function parseRules(content: string): RuleItem[] {
  let rules: unknown[] = []
  try {
    const config = yaml.load(content) as ClashConfig
    rules = Array.isArray(config?.rules) ? config.rules : []
  } catch {
    return []
  }
  return parseRulesList(rules)
}

// 结构化规则列表序列化回 string[]（丢弃空 type 行）
export function serializeRules(items: RuleItem[]): string[] {
  return items
    .filter((r) => typeof r.type === 'string' && r.type.trim() !== '')
    .map((r) => {
      const type = r.type.trim().toUpperCase()
      const value = (r.value ?? '').trim()
      const target = (r.target ?? '').trim()
      const base = NO_VALUE_TYPES.has(type)
        ? `${type},${target}`
        : `${type},${value},${target}`
      return r.noResolve && NO_RESOLVE_TYPES.has(type) ? `${base},no-resolve` : base
    })
}
