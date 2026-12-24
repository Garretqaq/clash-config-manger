import yaml from 'js-yaml'
import type { ClashConfig } from './types'
import { validateRules, type RuleItem } from './clash-rules'
import {
  dumpYamlSection,
  formatYamlParseError,
  isYamlPlainObject,
  unwrapSingleSectionKey,
} from './clash-yaml-utils'

export type RuleProviderItem = {
  id?: string // 规则集库 ID；来自库的条目才有
  name: string // YAML 中的键名，必须唯一
  type: string // 'http' | 'file'
  behavior: string // 'domain' | 'ipcidr' | 'classical'
  format?: string // 'yaml' | 'text' | 'mrs'；yaml 为默认值时不输出
  url: string // type=http 时必填
  path: string
  interval: string // 存字符串方便 UI；序列化时 Number() 转 YAML 数字
  proxyMode?: 'direct' | 'relay'
  relayToken?: string | null
  relayUrl?: string
  extra?: Record<string, unknown> // 仅存在未知透传字段时附加（proxy/size-limit 等）
}

/** 构造规则集本地中转 URL */
export function buildRuleProviderRelayUrl(baseUrl: string, token: string): string {
  const normalizedBase = baseUrl.trim().replace(/\/+$/, '')
  const trimmedToken = token.trim()
  return normalizedBase
    ? `${normalizedBase}/api/rule-provider/${trimmedToken}`
    : `/api/rule-provider/${trimmedToken}`
}

/** 校验是否为合法的 http / https URL */
export function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/** 以字面字符串替换规则集 URL（避免正则转义问题） */
export function applyRuleProviderUrlReplace(
  url: string,
  search: string,
  replace: string
): { changed: boolean; url: string } {
  if (!search || !url.includes(search)) {
    return { changed: false, url }
  }
  const nextUrl = url.split(search).join(replace)
  return { changed: nextUrl !== url, url: nextUrl }
}

/** 规则集库记录 → 编辑器条目（保留未知透传键与中转元信息） */
export function ruleProviderRecordToItem(record: {
  id: string
  name: string
  type: string
  behavior: string
  format: string
  url: string
  path: string
  interval: number
  proxyMode?: string
  relayToken?: string | null
  relayUrl?: string
  extra?: Record<string, unknown>
}): RuleProviderItem {
  const item: RuleProviderItem = {
    id: record.id,
    name: record.name,
    type: record.type,
    behavior: record.behavior,
    format: record.format,
    url: record.url,
    path: record.path,
    interval: String(record.interval),
  }
  if (record.proxyMode === 'relay' || record.proxyMode === 'direct') {
    item.proxyMode = record.proxyMode
  }
  if (record.relayToken !== undefined) {
    item.relayToken = record.relayToken
  }
  if (record.relayUrl) {
    item.relayUrl = record.relayUrl
  }
  if (record.extra && Object.keys(record.extra).length > 0) {
    item.extra = record.extra
  }
  return item
}

/** 所有条目都来自规则集库（带 id）时才可按引用 ID 提交 */
export function hasCompleteProviderIds(providers: RuleProviderItem[]): boolean {
  return providers.every((p) => typeof p.id === 'string' && p.id.length > 0)
}

const KNOWN_PROVIDER_KEYS = new Set(['type', 'behavior', 'format', 'url', 'path', 'interval'])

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
    // 未显式声明 format 时不带该字段，保持旧数据往返形状不变
    const format = String(p.format ?? '').trim()
    if (format !== '') {
      item.format = format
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

export interface SerializeRuleProvidersOptions {
  /** 仅在产出最终 Clash YAML 时传入，用于把 relay 模式规则集的 url 改写为中转链接 */
  baseUrl?: string
  /** 若为 true，即使未传 baseUrl 也尝试按 relayUrl / relayToken 解析中转地址 */
  resolveRelay?: boolean
}

// 结构化 provider 列表序列化回对象（丢弃空 name 项，保留未知透传字段）
export function serializeRuleProviders(
  items: RuleProviderItem[],
  options?: SerializeRuleProvidersOptions
): Record<string, object> {
  const shouldResolveRelay =
    options !== undefined && (options.baseUrl !== undefined || options.resolveRelay === true)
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

    // format 只在非默认（yaml）时输出，保持生成 YAML 精简
    const format = typeof item.format === 'string' ? item.format.trim() : ''
    if (format !== '' && format !== 'yaml') {
      entry.format = format
    }

    // type=file 或 url 为空时不输出 url 键
    if (item.type !== 'file') {
      let outputUrl = item.url
      if (shouldResolveRelay && item.type === 'http' && item.proxyMode === 'relay') {
        if (item.relayUrl && item.relayUrl.trim()) {
          outputUrl = item.relayUrl.trim()
        } else if (item.relayToken && item.relayToken.trim()) {
          outputUrl = buildRuleProviderRelayUrl(options?.baseUrl ?? '', item.relayToken)
        }
      }
      if (outputUrl !== '') {
        entry.url = outputUrl
      }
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

  // 1. provider trim 后名称非空且唯一；校验 type=http / type=file / interval / format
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

    const format = typeof p.format === 'string' ? p.format.trim() : ''
    if (format !== '' && !['yaml', 'text', 'mrs'].includes(format)) {
      errors.push(`provider「${label}」format 必须为 yaml、text 或 mrs`)
    }

    const intervalStr = typeof p.interval === 'string' ? p.interval.trim() : String(p.interval ?? '').trim()
    if (intervalStr !== '') {
      const intervalNum = Number(intervalStr)
      if (!Number.isFinite(intervalNum) || intervalNum <= 0) {
        errors.push(`provider「${label}」interval 必须为正数`)
      }
    }
  })

  // 2. RULE-SET 引用校验复用 validateRules 的规则语义校验
  const ruleResult = validateRules(rules, { providerNames: Array.from(seen) })
  for (const message of ruleResult.errors) {
    if (message.includes('规则集')) errors.push(message)
  }

  return { ok: errors.length === 0, errors }
}

function canonicalizeExtra(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeExtra)
  }
  if (isPlainObject(value)) {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const v = value[key]
      if (v !== undefined) {
        sorted[key] = canonicalizeExtra(v)
      }
    }
    return sorted
  }
  return value
}

/**
 * 构造规则集定义的规范化指纹（与入库收养逻辑对齐），用于识别 YAML 项是否匹配已有库记录
 */
export function providerDefinitionFingerprint(def: {
  name: string
  type: string
  behavior: string
  format?: string
  url: string
  path: string
  interval: string | number
  extra?: Record<string, unknown>
}): string {
  const intervalNum = Number(String(def.interval ?? '').trim())
  const normalizedInterval =
    Number.isFinite(intervalNum) && intervalNum > 0 ? intervalNum : 86400
  const extraObj =
    def.extra && isPlainObject(def.extra) && Object.keys(def.extra).length > 0
      ? (canonicalizeExtra(def.extra) as Record<string, unknown>)
      : {}
  return JSON.stringify({
    name: (def.name || '').trim(),
    type: (def.type || 'http').trim() || 'http',
    behavior: (def.behavior || 'domain').trim() || 'domain',
    format: (def.format || 'yaml').trim() || 'yaml',
    url: (def.url || '').trim(),
    path: (def.path || '').trim(),
    interval: normalizedInterval,
    extra: extraObj,
  })
}

/**
 * 将结构化规则集列表序列化为区块 YAML 文本
 */
export function serializeRuleProvidersYaml(items: RuleProviderItem[]): string {
  const serialized = serializeRuleProviders(items)
  if (Object.keys(serialized).length === 0) return ''
  return dumpYamlSection(serialized)
}

export interface ParseRuleProvidersYamlOptions {
  library?: Array<{
    id: string
    name: string
    type: string
    behavior: string
    format: string
    url: string
    path: string
    interval: number
    extra?: Record<string, unknown>
  }>
  currentProviders?: RuleProviderItem[]
}

/**
 * 解析规则集区块 YAML 文本（支持名称映射对象或 `rule-providers:` 顶层键包装）
 */
export function parseRuleProvidersYaml(
  text: string,
  options: ParseRuleProvidersYamlOptions = {}
): { ok: true; value: RuleProviderItem[] } | { ok: false; error: string } {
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

  const { unwrapped, value: maybeProviders } = unwrapSingleSectionKey(doc, 'rule-providers')
  if (unwrapped && (maybeProviders === undefined || maybeProviders === null)) {
    return { ok: true, value: [] }
  }

  if (!isYamlPlainObject(maybeProviders)) {
    return { ok: false, error: '规则集 YAML 必须是名称到定义对象的映射' }
  }

  for (const [name, def] of Object.entries(maybeProviders)) {
    if (!name.trim()) {
      return { ok: false, error: '规则集名称不能为空' }
    }
    if (!isYamlPlainObject(def)) {
      return { ok: false, error: `规则集「${name}」的定义必须是对象` }
    }
  }

  const idByFingerprint = new Map<string, string>()
  if (options.library) {
    for (const record of options.library) {
      const fp = providerDefinitionFingerprint(record)
      if (!idByFingerprint.has(fp)) {
        idByFingerprint.set(fp, record.id)
      }
    }
  }
  if (options.currentProviders) {
    for (const item of options.currentProviders) {
      if (typeof item.id === 'string' && item.id) {
        // 当前已绑定项优先于同定义库记录，避免同定义重复记录导致 ID 跳变产生脏状态
        idByFingerprint.set(providerDefinitionFingerprint(item), item.id)
      }
    }
  }

  const parsed = parseRuleProvidersMap(maybeProviders).map((item) => {
    const matchedId = idByFingerprint.get(providerDefinitionFingerprint(item))
    return matchedId ? { ...item, id: matchedId } : item
  })

  return { ok: true, value: parsed }
}
