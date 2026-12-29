import { maskUrlText } from './permissions'

export const MAX_SUBSCRIPTION_URLS = 20

/**
 * 校验字符串是否为有效的 http 或 https URL
 */
export function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 将订阅链接字段（支持换行分隔字符串或字符串数组）解析为去重、保序的 URL 列表
 */
export function parseSubscriptionUrls(
  raw: string | readonly string[] | null | undefined
): string[] {
  if (!raw) return []

  const chunks = typeof raw === 'string' ? [raw] : raw
  const seen = new Set<string>()
  const result: string[] = []

  for (const chunk of chunks) {
    if (typeof chunk !== 'string') continue
    for (const line of chunk.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (!trimmed || seen.has(trimmed)) continue
      seen.add(trimmed)
      result.push(trimmed)
    }
  }

  return result
}

/**
 * 将多条订阅链接序列化为数据库存储格式（\n 分隔）
 */
export function serializeSubscriptionUrls(urls: readonly string[]): string {
  return parseSubscriptionUrls(urls).join('\n')
}

/**
 * 判断订阅链接字段是否至少包含一条有效非空链接
 */
export function hasSubscriptionUrls(
  raw: string | readonly string[] | null | undefined
): boolean {
  return parseSubscriptionUrls(raw).length > 0
}

export type ValidateSubscriptionUrlsResult =
  | {
      ok: true
      provided: boolean
      urls: string[]
      serialized: string
    }
  | {
      ok: false
      error: string
    }

/**
 * 校验 API 入参中的订阅链接（同时兼容 urls: string[] 与 url: string，urls 优先）
 */
export function validateSubscriptionUrlsInput(input: {
  url?: unknown
  urls?: unknown
}): ValidateSubscriptionUrlsResult {
  const candidates: string[] = []

  if (input.urls !== undefined) {
    if (!Array.isArray(input.urls) || !input.urls.every((item) => typeof item === 'string')) {
      return { ok: false, error: '订阅链接列表格式无效' }
    }
    for (const entry of input.urls) {
      for (const line of entry.split(/\r?\n/)) {
        const trimmed = line.trim()
        if (trimmed) candidates.push(trimmed)
      }
    }
  } else if (input.url !== undefined && input.url !== null) {
    if (typeof input.url !== 'string') {
      return { ok: false, error: '订阅链接格式无效' }
    }
    for (const line of input.url.split(/\r?\n/)) {
      const trimmed = line.trim()
      if (trimmed) candidates.push(trimmed)
    }
  } else {
    return {
      ok: true,
      provided: false,
      urls: [],
      serialized: '',
    }
  }

  for (let i = 0; i < candidates.length; i += 1) {
    if (!isValidHttpUrl(candidates[i])) {
      return {
        ok: false,
        error:
          candidates.length === 1
            ? '订阅链接必须为有效的 http 或 https URL'
            : `第 ${i + 1} 条订阅链接必须为有效的 http 或 https URL`,
      }
    }
  }

  const seen = new Set<string>()
  const deduped: string[] = []
  for (const item of candidates) {
    if (seen.has(item)) continue
    seen.add(item)
    deduped.push(item)
  }

  if (deduped.length > MAX_SUBSCRIPTION_URLS) {
    return {
      ok: false,
      error: `单条订阅最多支持 ${MAX_SUBSCRIPTION_URLS} 个链接`,
    }
  }

  return {
    ok: true,
    provided: true,
    urls: deduped,
    serialized: deduped.join('\n'),
  }
}

/**
 * 逐条脱敏订阅链接列表
 */
export function maskSubscriptionUrls(
  raw: string | readonly string[] | null | undefined
): string[] {
  return parseSubscriptionUrls(raw).map((url) => maskUrlText(url))
}

/**
 * 返回换行拼接的脱敏订阅链接字符串
 */
export function serializeMaskedSubscriptionUrls(
  raw: string | readonly string[] | null | undefined
): string {
  return maskSubscriptionUrls(raw).join('\n')
}
