import yaml from 'js-yaml'
import type { ClashConfig } from './types'
import { maskUrlText } from './permissions'
import { parseSubscriptionUrls } from './subscription-urls'

export const PROXY_GROUP_TYPES = ['select', 'url-test', 'fallback', 'load-balance'] as const
export type ProxyGroupType = (typeof PROXY_GROUP_TYPES)[number]

export const DEFAULT_HEALTH_CHECK_URL = 'https://www.gstatic.com/generate_204'
export const DEFAULT_HEALTH_CHECK_INTERVAL = 300
export const DEFAULT_PROVIDER_INTERVAL = 3600
export const DEFAULT_SUBSCRIPTION_UA = 'clash-verge/v2.0.3'
export const DEFAULT_EXCLUDE_FILTER =
  '(?i)剩余|流量|到期|过期|重置|官网|套餐|距离|测试|地址|群组|频道'

export const RESERVED_POLICY_NAMES = new Set(['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS'])

export const KNOWN_PROXY_GROUP_KEYS = new Set([
  'name',
  'type',
  'proxies',
  'use',
  'url',
  'interval',
  'tolerance',
  'strategy',
  'filter',
  'exclude-filter',
])

const PROXY_GROUP_TYPE_SET = new Set<string>(PROXY_GROUP_TYPES)

export interface ProxyGroupMeta {
  type: ProxyGroupType
  url?: string
  interval?: number
  tolerance?: number
  strategy?: string
  filter?: string
  excludeFilter?: string
  extra?: Record<string, unknown>
}

export interface SubscriptionProviderInput {
  id: string
  name: string
  url: string
  enabled: boolean
  providerToken?: string | null
  relayUrl?: string
  proxyMode: string
  interval: number
  namePrefix: string
  filter: string
  excludeFilter: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 兼容 Clash/Mihomo 常见 Go 内联正则标志（如 (?i) / (?im) / (?s)）
 */
export function compileClashRegex(
  pattern: string
): { ok: true; regex: RegExp } | { ok: false; error: string } {
  const inlineFlagMatch = pattern.match(/^\(\?([ims]+)\)/)
  let flags = ''
  let body = pattern
  if (inlineFlagMatch) {
    flags = Array.from(new Set(inlineFlagMatch[1].split(''))).join('')
    body = pattern.slice(inlineFlagMatch[0].length)
  }

  try {
    return { ok: true, regex: new RegExp(body, flags) }
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : '无效的正则表达式',
    }
  }
}

/**
 * 对节点列表套用包含/排除正则、名称前缀与（可选）内部重名消歧
 * 注意：namePrefix 不做 trim，以保留用户刻意填的尾随空格（如 "[机场A] "）
 */
export function applyProxyFiltersAndPrefix<T extends { name: string }>(
  proxies: T[],
  options: {
    filter?: string
    excludeFilter?: string
    namePrefix?: string
    dedupeNames?: boolean
  }
): T[] {
  const includePattern = options.filter?.trim() ?? ''
  const excludePattern = options.excludeFilter?.trim() ?? ''
  const includeCompiled = includePattern ? compileClashRegex(includePattern) : null
  const excludeCompiled = excludePattern ? compileClashRegex(excludePattern) : null

  const includeRegex = includeCompiled && includeCompiled.ok ? includeCompiled.regex : null
  const excludeRegex = excludeCompiled && excludeCompiled.ok ? excludeCompiled.regex : null
  const prefix = options.namePrefix ?? ''

  const filtered = proxies.filter((proxy) => {
    if (includeRegex && !includeRegex.test(proxy.name)) {
      return false
    }
    if (excludeRegex && excludeRegex.test(proxy.name)) {
      return false
    }
    return true
  })

  const prefixed = prefix.length > 0
    ? filtered.map((proxy) => ({ ...proxy, name: `${prefix}${proxy.name}` }))
    : filtered.map((proxy) => ({ ...proxy }))

  if (!options.dedupeNames) {
    return prefixed
  }

  const used = new Set<string>()
  return prefixed.map((proxy) => {
    const baseName = proxy.name
    if (!used.has(baseName)) {
      used.add(baseName)
      return proxy
    }
    let suffix = 2
    while (used.has(`${baseName} ${suffix}`)) {
      suffix += 1
    }
    const uniqueName = `${baseName} ${suffix}`
    used.add(uniqueName)
    return { ...proxy, name: uniqueName }
  })
}

/**
 * 从 YAML proxy-groups 读取每个分组的策略元数据（type/测速参数/筛选正则）
 */
export function parseProxyGroupMeta(content: string): Record<string, ProxyGroupMeta> {
  const result: Record<string, ProxyGroupMeta> = {}
  try {
    const parsed = yaml.load(content) as ClashConfig
    const groups = parsed?.['proxy-groups']
    if (!Array.isArray(groups)) return result

    for (const rawGroup of groups) {
      if (!isPlainObject(rawGroup)) continue
      const rawName = rawGroup.name
      const name =
        typeof rawName === 'string' || typeof rawName === 'number'
          ? String(rawName).trim()
          : ''
      if (!name) continue

      const rawType = typeof rawGroup.type === 'string' ? rawGroup.type.trim() : ''
      const type: ProxyGroupType = PROXY_GROUP_TYPE_SET.has(rawType)
        ? (rawType as ProxyGroupType)
        : 'select'

      const meta: ProxyGroupMeta = { type }

      if (typeof rawGroup.url === 'string' && rawGroup.url.trim()) {
        meta.url = rawGroup.url.trim()
      }
      if (typeof rawGroup.interval === 'number' && Number.isFinite(rawGroup.interval) && rawGroup.interval > 0) {
        meta.interval = Math.floor(rawGroup.interval)
      }
      if (typeof rawGroup.tolerance === 'number' && Number.isFinite(rawGroup.tolerance) && rawGroup.tolerance >= 0) {
        meta.tolerance = Math.floor(rawGroup.tolerance)
      }
      if (typeof rawGroup.strategy === 'string' && rawGroup.strategy.trim()) {
        meta.strategy = rawGroup.strategy.trim()
      }
      if (typeof rawGroup.filter === 'string' && rawGroup.filter.trim()) {
        meta.filter = rawGroup.filter.trim()
      }
      if (typeof rawGroup['exclude-filter'] === 'string' && rawGroup['exclude-filter'].trim()) {
        meta.excludeFilter = rawGroup['exclude-filter'].trim()
      }

      const extra: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rawGroup)) {
        if (!KNOWN_PROXY_GROUP_KEYS.has(k) && v !== undefined) {
          extra[k] = v
        }
      }
      if (Object.keys(extra).length > 0) {
        meta.extra = extra
      }

      result[name] = meta
    }
  } catch {
    return {}
  }

  return result
}

/**
 * 校验客户端或接口提交的 groupMeta 映射
 */
export function validateProxyGroupMeta(
  raw: unknown
): { ok: true; value: Record<string, ProxyGroupMeta> } | { ok: false; error: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, error: 'groupMeta 必须是对象' }
  }

  const result: Record<string, ProxyGroupMeta> = {}

  for (const [rawGroupName, rawMeta] of Object.entries(raw)) {
    const groupName = rawGroupName.trim()
    if (!groupName) {
      return { ok: false, error: 'groupMeta 包含空分组名' }
    }
    if (!isPlainObject(rawMeta)) {
      return { ok: false, error: `分组「${groupName}」的元数据必须是对象` }
    }

    const rawType = typeof rawMeta.type === 'string' ? rawMeta.type.trim() : 'select'
    if (!PROXY_GROUP_TYPE_SET.has(rawType)) {
      return { ok: false, error: `分组「${groupName}」的类型无效：${rawType}` }
    }

    const meta: ProxyGroupMeta = { type: rawType as ProxyGroupType }

    if (rawMeta.url !== undefined && rawMeta.url !== null && String(rawMeta.url).trim() !== '') {
      const urlStr = String(rawMeta.url).trim()
      try {
        const parsedUrl = new URL(urlStr)
        if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
          return { ok: false, error: `分组「${groupName}」的测速 url 必须为 http 或 https` }
        }
      } catch {
        return { ok: false, error: `分组「${groupName}」的测速 url 格式无效` }
      }
      meta.url = urlStr
    }

    if (rawMeta.interval !== undefined && rawMeta.interval !== null && rawMeta.interval !== '') {
      const iv = Number(rawMeta.interval)
      if (!Number.isInteger(iv) || iv <= 0) {
        return { ok: false, error: `分组「${groupName}」的 interval 必须为正整数` }
      }
      meta.interval = iv
    }

    if (rawMeta.tolerance !== undefined && rawMeta.tolerance !== null && rawMeta.tolerance !== '') {
      const tol = Number(rawMeta.tolerance)
      if (!Number.isInteger(tol) || tol < 0) {
        return { ok: false, error: `分组「${groupName}」的 tolerance 必须为非负整数` }
      }
      meta.tolerance = tol
    }

    if (typeof rawMeta.strategy === 'string' && rawMeta.strategy.trim()) {
      meta.strategy = rawMeta.strategy.trim()
    }

    if (typeof rawMeta.filter === 'string' && rawMeta.filter.trim()) {
      const pattern = rawMeta.filter.trim()
      const compiled = compileClashRegex(pattern)
      if (!compiled.ok) {
        return { ok: false, error: `分组「${groupName}」的筛选正则无效：${compiled.error}` }
      }
      meta.filter = pattern
    }

    if (typeof rawMeta.excludeFilter === 'string' && rawMeta.excludeFilter.trim()) {
      const pattern = rawMeta.excludeFilter.trim()
      const compiled = compileClashRegex(pattern)
      if (!compiled.ok) {
        return { ok: false, error: `分组「${groupName}」的排除正则无效：${compiled.error}` }
      }
      meta.excludeFilter = pattern
    }

    if (rawMeta.extra !== undefined && rawMeta.extra !== null) {
      if (!isPlainObject(rawMeta.extra)) {
        return { ok: false, error: `分组「${groupName}」的扩展属性必须是对象` }
      }
      const cleanExtra: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(rawMeta.extra)) {
        if (!KNOWN_PROXY_GROUP_KEYS.has(k) && v !== undefined) {
          cleanExtra[k] = v
        }
      }
      if (Object.keys(cleanExtra).length > 0) {
        meta.extra = cleanExtra
      }
    }

    result[groupName] = meta
  }

  return { ok: true, value: result }
}

/**
 * 清洗并生成安全的 proxy_providers 缓存文件名
 */
export function sanitizeProviderPathName(name: string, fallbackId: string): string {
  const safe = name.replace(/[\\/:*?"<>|\s.]+/g, '_').replace(/^_+|_+$/g, '')
  return safe || `provider_${fallbackId.slice(-6)}`
}

/**
 * 从已有配置 YAML 的 proxy-providers / rule-providers 段反解本系统中转 origin，供无 request 上下文的联动重生成兜底使用
 */
export function extractRelayBaseUrlFromContent(content: string | undefined): string | null {
  if (!content || !content.trim()) return null
  try {
    const parsed = yaml.load(content) as ClashConfig
    const sections: Array<{ data: unknown; prefix: string }> = [
      { data: parsed?.['proxy-providers'], prefix: '/api/proxy-provider/' },
      { data: parsed?.['rule-providers'], prefix: '/api/rule-provider/' },
    ]

    for (const section of sections) {
      if (!isPlainObject(section.data)) continue
      for (const rawEntry of Object.values(section.data)) {
        if (!isPlainObject(rawEntry) || typeof rawEntry.url !== 'string') continue
        try {
          const parsedUrl = new URL(rawEntry.url)
          if (parsedUrl.pathname.startsWith(section.prefix)) {
            return parsedUrl.origin
          }
        } catch {
          // 忽略非法 URL
        }
      }
    }
  } catch {
    return null
  }
  return null
}

/** 找出被不同节点重复使用的 name */
export function findDuplicateProxyNames(proxies: Array<{ name: string }>): string[] {
  const counts = new Map<string, number>()
  for (const proxy of proxies) {
    counts.set(proxy.name, (counts.get(proxy.name) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([name]) => name)
}

/**
 * 找出与策略组名或内置策略名冲突的节点名称（在 Clash 中节点名与分组/内置策略同名会导致路由歧义）
 */
export function findConflictingProxyNames(
  proxies: Array<{ name: string }>,
  groupNames: Iterable<string>
): string[] {
  const forbidden = new Set<string>(Array.from(RESERVED_POLICY_NAMES))
  for (const name of Array.from(groupNames)) {
    const trimmed = name.trim()
    if (trimmed) forbidden.add(trimmed)
  }

  const seen = new Set<string>()
  const conflicts: string[] = []
  for (const proxy of proxies) {
    if (forbidden.has(proxy.name) && !seen.has(proxy.name)) {
      seen.add(proxy.name)
      conflicts.push(proxy.name)
    }
  }
  return conflicts
}

/**
 * 根据被配置引用的订阅记录构造 Mihomo proxy-providers 对象及 subscriptionId -> providerKey 映射
 */
export function buildProxyProvidersMap(
  subs: SubscriptionProviderInput[],
  options: { baseUrl?: string; userAgent?: string; forceRelay?: boolean } = {}
): {
  proxyProviders: Record<string, object>
  providerKeyBySubId: Map<string, string>
  providerKeysBySubId: Map<string, string[]>
} {
  const proxyProviders: Record<string, object> = {}
  const providerKeyBySubId = new Map<string, string>()
  const providerKeysBySubId = new Map<string, string[]>()
  const usedKeys = new Set<string>()
  const usedPaths = new Set<string>()

  const normalizedBaseUrl = options.baseUrl ? options.baseUrl.replace(/\/+$/, '') : ''
  const effectiveUa = options.userAgent?.trim() || DEFAULT_SUBSCRIPTION_UA

  const allocateKey = (candidateBase: string, fallbackSuffix: string): string => {
    let key = candidateBase
    if (usedKeys.has(key)) {
      key = `${candidateBase}-${fallbackSuffix}`
      let counter = 2
      while (usedKeys.has(key)) {
        key = `${candidateBase}-${fallbackSuffix}-${counter}`
        counter += 1
      }
    }
    usedKeys.add(key)
    return key
  }

  const allocatePathName = (key: string, subId: string): string => {
    const basePathName = sanitizeProviderPathName(key, subId)
    let pathName = basePathName
    let pathCounter = 2
    while (usedPaths.has(pathName)) {
      pathName = `${basePathName}_${pathCounter}`
      pathCounter += 1
    }
    usedPaths.add(pathName)
    return pathName
  }

  for (const sub of subs) {
    if (!sub.enabled) continue

    const urls = parseSubscriptionUrls(sub.url)
    const hasUrls = urls.length > 0
    const effectiveMode =
      options.forceRelay || sub.proxyMode === 'relay' || !hasUrls ? 'relay' : 'direct'
    const baseKey = sub.name.trim() || `sub-${sub.id.slice(-4)}`
    const interval =
      Number.isInteger(sub.interval) && sub.interval > 0
        ? sub.interval
        : DEFAULT_PROVIDER_INTERVAL

    if (effectiveMode === 'relay') {
      let url = ''
      if (sub.relayUrl && sub.relayUrl.trim()) {
        url = sub.relayUrl.trim()
      } else if (sub.providerToken && sub.providerToken.trim()) {
        const token = sub.providerToken.trim()
        url = normalizedBaseUrl
          ? `${normalizedBaseUrl}/api/proxy-provider/${token}`
          : `/api/proxy-provider/${token}`
      } else {
        continue
      }

      const key = allocateKey(baseKey, sub.id.slice(-4))
      const pathName = allocatePathName(key, sub.id)
      proxyProviders[key] = {
        type: 'http',
        url,
        interval,
        path: `./proxy_providers/${pathName}.yaml`,
        'health-check': {
          enable: true,
          url: DEFAULT_HEALTH_CHECK_URL,
          interval: DEFAULT_HEALTH_CHECK_INTERVAL,
        },
      }
      providerKeyBySubId.set(sub.id, key)
      providerKeysBySubId.set(sub.id, [key])
      continue
    }

    const keys: string[] = []
    const isMulti = urls.length > 1
    for (let idx = 0; idx < urls.length; idx += 1) {
      const targetUrl = urls[idx]
      const keyBase = isMulti ? `${baseKey}-${idx + 1}` : baseKey
      const key = allocateKey(keyBase, sub.id.slice(-4))
      const pathName = allocatePathName(key, sub.id)

      const entry: Record<string, unknown> = {
        type: 'http',
        url: targetUrl,
        interval,
        path: `./proxy_providers/${pathName}.yaml`,
        header: { 'User-Agent': [effectiveUa] },
      }
      if (sub.namePrefix.length > 0) {
        entry.override = { 'additional-prefix': sub.namePrefix }
      }
      if (sub.filter.trim()) {
        entry.filter = sub.filter.trim()
      }
      if (sub.excludeFilter.trim()) {
        entry['exclude-filter'] = sub.excludeFilter.trim()
      }
      entry['health-check'] = {
        enable: true,
        url: DEFAULT_HEALTH_CHECK_URL,
        interval: DEFAULT_HEALTH_CHECK_INTERVAL,
      }

      proxyProviders[key] = entry
      keys.push(key)
    }

    if (keys.length > 0) {
      providerKeyBySubId.set(sub.id, keys[0])
      providerKeysBySubId.set(sub.id, keys)
    }
  }

  return { proxyProviders, providerKeyBySubId, providerKeysBySubId }
}

/**
 * 将配置 YAML 的 proxy-providers 中暴露的直连机场 URL 替换为本系统中转链接（未匹配到的外部 URL 做掩码脱敏）。
 * 多链接直连分片会合并回单个中转条目，并同步重写/去重 proxy-groups[].use 引用。
 */
export function sanitizeProxyProvidersInYaml(
  content: string,
  subscriptions: Array<{ id: string; name: string; url: string; providerToken?: string | null }>,
  baseUrl?: string
): string {
  if (!content || !content.includes('proxy-providers')) return content
  try {
    const parsed = yaml.load(content)
    if (!isPlainObject(parsed) || !isPlainObject(parsed['proxy-providers'])) {
      return content
    }

    const normalizedBaseUrl = baseUrl ? baseUrl.replace(/\/+$/, '') : ''
    const byUrl = new Map<string, { subId: string; relayUrl: string }>()
    const byName = new Map<string, { subId: string; relayUrl: string }>()

    for (const sub of subscriptions) {
      const token = sub.providerToken?.trim()
      if (!token) continue
      const relayUrl = normalizedBaseUrl
        ? `${normalizedBaseUrl}/api/proxy-provider/${token}`
        : `/api/proxy-provider/${token}`
      const meta = { subId: sub.id, relayUrl }
      for (const singleUrl of parseSubscriptionUrls(sub.url)) {
        byUrl.set(singleUrl, meta)
      }
      if (sub.name.trim()) {
        byName.set(sub.name.trim(), meta)
      }
    }

    let changed = false
    const providers = parsed['proxy-providers'] as Record<string, unknown>
    const keptKeyBySubId = new Map<string, string>()
    const removedKeyRedirect = new Map<string, string>()

    for (const [key, rawEntry] of Object.entries(providers)) {
      if (!isPlainObject(rawEntry)) continue
      const rawUrl = typeof rawEntry.url === 'string' ? rawEntry.url.trim() : ''
      if (!rawUrl) continue
      if (rawUrl.includes('/api/proxy-provider/')) continue

      const matched = byUrl.get(rawUrl) ?? byName.get(key.trim())
      if (matched) {
        const keptKey = keptKeyBySubId.get(matched.subId)
        if (!keptKey) {
          rawEntry.url = matched.relayUrl
          delete rawEntry.header
          delete rawEntry.override
          delete rawEntry.filter
          delete rawEntry['exclude-filter']
          keptKeyBySubId.set(matched.subId, key)
        } else {
          delete providers[key]
          removedKeyRedirect.set(key, keptKey)
        }
      } else {
        rawEntry.url = maskUrlText(rawUrl)
      }
      changed = true
    }

    if (removedKeyRedirect.size > 0 && Array.isArray(parsed['proxy-groups'])) {
      for (const rawGroup of parsed['proxy-groups']) {
        if (!isPlainObject(rawGroup) || !Array.isArray(rawGroup.use)) continue
        const nextUse: string[] = []
        const seen = new Set<string>()
        for (const item of rawGroup.use) {
          if (typeof item !== 'string') continue
          const mapped = removedKeyRedirect.get(item) ?? item
          if (seen.has(mapped)) continue
          seen.add(mapped)
          nextUse.push(mapped)
        }
        rawGroup.use = nextUse
      }
    }

    if (!changed) return content
    return yaml.dump(parsed, { lineWidth: -1, noRefs: true })
  } catch {
    return content
  }
}
