import yaml from 'js-yaml'
import type { ClashConfig } from './types'
import type { RuleItem } from './clash-rules'

export type RuleProviderItem = {
  name: string // YAML 中的键名，必须唯一
  type: string // 'http' | 'file'
  behavior: string // 'domain' | 'ipcidr' | 'classical'
  url: string // type=http 时必填
  path: string
  interval: string // 存字符串方便 UI；序列化时 Number() 转 YAML 数字
  extra?: Record<string, unknown> // 仅存在未知透传字段时附加（format/proxy/size-limit 等）
}

const KNOWN_PROVIDER_KEYS = new Set(['type', 'behavior', 'url', 'path', 'interval'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 从 rule-providers 映射对象解析结构化列表
 */
export function parseRuleProvidersMap(providers: Record<string, unknown>): RuleProviderItem[] {
  if (!isPlainObject(providers)) return []

  return Object.entries(providers).map(([name, raw]) => {
    const p = isPlainObject(raw) ? raw : {}
    const extra: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(p)) {
      if (!KNOWN_PROVIDER_KEYS.has(k) && v !== undefined) {
        extra[k] = v
      }
    }

    const item: RuleProviderItem = {
      name,
      type: String(p.type ?? ''),
      behavior: String(p.behavior ?? ''),
      url: String(p.url ?? ''),
      path: String(p.path ?? ''),
      interval: String(p.interval ?? ''),
    }
    if (Object.keys(extra).length > 0) {
      item.extra = extra
    }
    return item
  })
}

// 从 YAML content 解析出结构化 provider 列表，保留键顺序
export function parseRuleProviders(content: string): RuleProviderItem[] {
  let providers: Record<string, unknown> = {}
  try {
    const config = yaml.load(content) as ClashConfig
    const rp = config?.['rule-providers']
    if (isPlainObject(rp)) {
      providers = rp
    }
  } catch {
    return []
  }
  return parseRuleProvidersMap(providers)
}

// 结构化 provider 列表序列化回对象（丢弃空 name 项，保留未知透传字段）
export function serializeRuleProviders(items: RuleProviderItem[]): Record<string, object> {
  const result: Record<string, object> = {}
  for (const item of items) {
    const name = typeof item.name === 'string' ? item.name.trim() : ''
    if (!name) continue

    const entry: Record<string, unknown> = {}
    if (isPlainObject(item.extra)) {
      for (const [k, v] of Object.entries(item.extra)) {
        if (!KNOWN_PROVIDER_KEYS.has(k) && v !== undefined) {
          entry[k] = v
        }
      }
    }

    entry.type = item.type
    entry.behavior = item.behavior

    // type=file 或 url 为空时不输出 url 键
    if (item.type !== 'file' && item.url !== '') {
      entry.url = item.url
    }
    // path 为空时不输出 path: ''
    if (item.path !== '') {
      entry.path = item.path
    }
    if (item.interval !== '') {
      const iv = String(item.interval).trim()
      if (iv !== '') {
        const n = Number(iv)
        if (Number.isFinite(n) && n > 0) {
          entry.interval = n
        }
      }
    }

    result[name] = entry
  }
  return result
}

// 校验 provider 列表自身 + 与 rules 的 RULE-SET 引用一致性
export function validateRuleProviders(
  rules: RuleItem[],
  providers: RuleProviderItem[],
): { ok: boolean; errors: string[] } {
  const errors: string[] = []

  // 1. provider trim 后名称非空且唯一；校验 type=http / type=file / interval
  const seen = new Set<string>()
  providers.forEach((p, i) => {
    const trimmedName = typeof p.name === 'string' ? p.name.trim() : ''
    const label = trimmedName || `第 ${i + 1} 个`

    if (!trimmedName) {
      errors.push(`第 ${i + 1} 个 provider 名称为空`)
    } else if (seen.has(trimmedName)) {
      errors.push(`provider 名称重复：${trimmedName}`)
    } else {
      seen.add(trimmedName)
    }

    const url = typeof p.url === 'string' ? p.url.trim() : ''
    const path = typeof p.path === 'string' ? p.path.trim() : ''

    if (p.type === 'http') {
      if (!url) {
        errors.push(`provider「${label}」类型为 http 但 url 为空`)
      } else {
        try {
          const parsedUrl = new URL(url)
          if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
            errors.push(`provider「${label}」url 协议必须为 http 或 https`)
          }
        } catch {
          errors.push(`provider「${label}」url 格式无效`)
        }
      }
    }

    if (p.type === 'file' && !path) {
      errors.push(`provider「${label}」类型为 file 但 path 为空`)
    }

    const intervalStr = typeof p.interval === 'string' ? p.interval.trim() : String(p.interval ?? '').trim()
    if (intervalStr !== '') {
      const intervalNum = Number(intervalStr)
      if (!Number.isFinite(intervalNum) || intervalNum <= 0) {
        errors.push(`provider「${label}」interval 必须为正数`)
      }
    }
  })

  // 2. rules 中 RULE-SET 引用值不能为空且必须存在于 provider name 集合
  rules.forEach((r, i) => {
    if (r.type === 'RULE-SET') {
      const refName = typeof r.value === 'string' ? r.value.trim() : ''
      if (!refName) {
        errors.push(`第 ${i + 1} 条 RULE-SET 规则值不能为空`)
      } else if (!seen.has(refName)) {
        errors.push(`第 ${i + 1} 条规则引用了不存在的规则集：${refName}`)
      }
    }
  })

  return { ok: errors.length === 0, errors }
}
