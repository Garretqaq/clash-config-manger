import yaml from 'js-yaml'
import type { ClashConfig } from './types'
import {
  dumpYamlSection,
  formatYamlParseError,
  unwrapSingleSectionKey,
} from './clash-yaml-utils'

export type RuleItem = { type: string; value: string; target: string; noResolve?: boolean }

// 无 value 段的规则类型（只有 TYPE,TARGET）
export const NO_VALUE_TYPES = new Set(['MATCH', 'FINAL'])

// 支持 no-resolve 尾段的规则类型
export const NO_RESOLVE_TYPES = new Set(['IP-CIDR', 'IP-CIDR6', 'IP-ASN', 'GEOIP', 'RULE-SET'])

// payload 内可以出现逗号（括号分组或正则）的类型：target 固定取最后一节
export const COMMA_PAYLOAD_TYPES = new Set([
  'NOT',
  'OR',
  'AND',
  'SUB-RULE',
  'DOMAIN-REGEX',
  'PROCESS-NAME-REGEX',
  'PROCESS-PATH-REGEX',
])

// mihomo 支持的规则类型（与内核 rules/parser.go 对齐）
export const MIHOMO_RULE_TYPES = new Set([
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'DOMAIN-WILDCARD',
  'GEOSITE',
  'GEOIP',
  'SRC-GEOIP',
  'IP-ASN',
  'SRC-IP-ASN',
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'IP-SUFFIX',
  'SRC-IP-SUFFIX',
  'SRC-PORT',
  'DST-PORT',
  'IN-PORT',
  'DSCP',
  'PROCESS-NAME',
  'PROCESS-PATH',
  'PROCESS-NAME-REGEX',
  'PROCESS-PATH-REGEX',
  'PROCESS-NAME-WILDCARD',
  'PROCESS-PATH-WILDCARD',
  'NETWORK',
  'UID',
  'IN-TYPE',
  'IN-USER',
  'IN-NAME',
  'SUB-RULE',
  'AND',
  'OR',
  'NOT',
  'RULE-SET',
  'MATCH',
  'FINAL',
])

// 编辑器下拉选项（常用类型在前）
export const RULE_TYPE_OPTIONS = [
  'DOMAIN',
  'DOMAIN-SUFFIX',
  'DOMAIN-KEYWORD',
  'DOMAIN-REGEX',
  'DOMAIN-WILDCARD',
  'GEOSITE',
  'GEOIP',
  'SRC-GEOIP',
  'IP-CIDR',
  'IP-CIDR6',
  'SRC-IP-CIDR',
  'IP-SUFFIX',
  'IP-ASN',
  'SRC-PORT',
  'DST-PORT',
  'PROCESS-NAME',
  'PROCESS-PATH',
  'RULE-SET',
  'AND',
  'OR',
  'NOT',
  'SUB-RULE',
  'MATCH',
  'FINAL',
]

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

    // 复合/正则类型：中间各节合并为 value，最后一节是 target（与 mihomo 解析一致）
    if (COMMA_PAYLOAD_TYPES.has(type) && parts.length >= 3) {
      const target = parts[parts.length - 1].trim()
      const value = parts
        .slice(1, -1)
        .map((p) => p.trim())
        .join(',')
      items.push({ type, value, target })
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

/**
 * 将结构化规则列表序列化为区块 YAML 文本
 */
export function serializeRulesYaml(items: RuleItem[]): string {
  const serialized = serializeRules(items)
  if (serialized.length === 0) return ''
  return dumpYamlSection(serialized)
}

/**
 * 解析规则区块 YAML 文本（支持纯字符串列表或 `rules:` 顶层键包装）
 */
export function parseRulesYaml(
  text: string
): { ok: true; value: RuleItem[] } | { ok: false; error: string } {
  if (!text.trim()) {
    return { ok: true, value: [] }
  }

  let doc: unknown
  try {
    doc = yaml.load(text)
  } catch (error) {
    return { ok: false, error: formatYamlParseError(error) }
  }

  if (doc === undefined || doc === null) {
    return { ok: true, value: [] }
  }

  const { unwrapped, value: maybeRules } = unwrapSingleSectionKey(doc, 'rules')
  if (unwrapped && (maybeRules === undefined || maybeRules === null)) {
    return { ok: true, value: [] }
  }

  if (!Array.isArray(maybeRules)) {
    return { ok: false, error: '规则 YAML 必须是字符串数组（或 rules: 列表）' }
  }

  for (let i = 0; i < maybeRules.length; i++) {
    if (typeof maybeRules[i] !== 'string') {
      return { ok: false, error: `第 ${i + 1} 条规则必须是字符串` }
    }
  }

  return { ok: true, value: parseRulesList(maybeRules) }
}

export interface ValidateRulesOptions {
  /** 可用的目标策略集合（内置策略 + 已存在的分组）；未传则不校验目标 */
  targets?: Iterable<string>
  /** 已存在的规则集名称；未传则不校验 RULE-SET 引用 */
  providerNames?: Iterable<string>
}

export interface ValidateRulesResult {
  ok: boolean
  errors: string[]
}

/**
 * 校验规则完整性与语义：
 * - 类型必须在 mihomo 支持列表中
 * - 需要的 value / target 不能为空
 * - MATCH / FINAL 必须是最后一条
 * - RULE-SET 引用的规则集必须存在（传入 providerNames 时）
 * - 目标必须是内置策略或已存在的分组（传入 targets 时）
 */
export function validateRules(
  items: RuleItem[],
  options: ValidateRulesOptions = {}
): ValidateRulesResult {
  const errors: string[] = []
  const targets = options.targets ? new Set(Array.from(options.targets)) : null
  const providerNames = options.providerNames
    ? new Set(Array.from(options.providerNames).map((n) => n.trim()).filter(Boolean))
    : null

  items.forEach((r, index) => {
    const label = `第 ${index + 1} 条规则`
    const type = (r.type ?? '').trim().toUpperCase()
    const value = (r.value ?? '').trim()
    const target = (r.target ?? '').trim()

    if (!type) {
      errors.push(`${label}缺少类型`)
      return
    }
    if (!MIHOMO_RULE_TYPES.has(type)) {
      errors.push(`${label}类型不受支持：${type}`)
    }
    if (!target) {
      errors.push(`${label}缺少目标`)
    }

    if (NO_VALUE_TYPES.has(type)) {
      if (index !== items.length - 1) {
        errors.push(`${label}为 ${type}，必须位于规则末尾`)
      }
    } else if (!value) {
      errors.push(`${label}缺少值`)
    }

    if (type === 'RULE-SET' && providerNames) {
      if (!value) {
        errors.push(`${label}引用的规则集名称为空`)
      } else if (!providerNames.has(value)) {
        errors.push(`${label}引用了不存在的规则集：${value}`)
      }
    }

    if (target && targets && !targets.has(target)) {
      errors.push(`${label}目标不存在：${target}`)
    }
  })

  return { ok: errors.length === 0, errors }
}
