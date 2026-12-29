import { maskUrlText } from './permissions'
import { hasSubscriptionUrls } from './subscription-urls'

export const DEFAULT_AUTO_SYNC_INTERVAL = 21600 // 6 小时
export const MIN_AUTO_SYNC_INTERVAL = 300 // 5 分钟
export const MAX_AUTO_SYNC_INTERVAL = 604800 // 7 天

export const AUTO_SYNC_INTERVAL_PRESETS = [
  { label: '1 小时', value: '3600' },
  { label: '6 小时', value: '21600' },
  { label: '12 小时', value: '43200' },
  { label: '24 小时', value: '86400' },
] as const

const SAFE_SYNC_ERROR_HINTS = [
  'URL',
  '协议',
  '内网',
  '保留地址',
  '重定向',
  '超时',
  '体积超过限制',
  '解析 YAML 失败',
  'YAML 根节点',
  '无法解析主机',
  '目标主机',
  'SOCKS5',
  '代理',
  '出网',
  'HTTP ',
  '同步中止',
] as const

const MAX_SYNC_ERROR_LENGTH = 300
const URL_IN_TEXT_REGEX = /https?:\/\/[^\s"'<>()[\]]+/gi

export interface ParsedAutoSyncOptions {
  autoSync?: boolean
  syncInterval?: number
}

/**
 * 校验服务端自动同步配置参数（前后端纯逻辑共用，无 Node/Prisma 依赖）
 */
export function validateAutoSyncOptions(
  data: Record<string, unknown>,
  options: { partial?: boolean; hasUrl: boolean }
): { ok: true; value: ParsedAutoSyncOptions } | { ok: false; error: string } {
  const partial = options.partial === true
  const value: ParsedAutoSyncOptions = {}

  if (data.autoSync !== undefined) {
    if (typeof data.autoSync !== 'boolean') {
      return { ok: false, error: 'autoSync 必须为布尔值' }
    }
    value.autoSync = options.hasUrl ? data.autoSync : false
  } else if (!partial) {
    // 新建远程订阅默认开启自动同步，纯本地 YAML 强制关闭
    value.autoSync = options.hasUrl
  }

  if (data.syncInterval !== undefined) {
    const raw = data.syncInterval
    const iv =
      typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && raw.trim()
          ? Number(raw.trim())
          : NaN
    if (!Number.isInteger(iv) || iv < MIN_AUTO_SYNC_INTERVAL || iv > MAX_AUTO_SYNC_INTERVAL) {
      return {
        ok: false,
        error: `自动同步周期必须为 ${MIN_AUTO_SYNC_INTERVAL}-${MAX_AUTO_SYNC_INTERVAL} 之间的整数（秒）`,
      }
    }
    value.syncInterval = iv
  } else if (!partial) {
    value.syncInterval = DEFAULT_AUTO_SYNC_INTERVAL
  }

  return { ok: true, value }
}

/**
 * 计算下一次计划同步时间；未开启、已禁用或无远程 URL 时返回 null
 */
export function computeNextSyncAt(params: {
  autoSync: boolean
  enabled: boolean
  hasUrl: boolean
  syncInterval: number
  now?: Date
}): Date | null {
  if (!params.autoSync || !params.enabled || !params.hasUrl) {
    return null
  }
  const now = params.now ?? new Date()
  const intervalSeconds =
    Number.isInteger(params.syncInterval) && params.syncInterval > 0
      ? params.syncInterval
      : DEFAULT_AUTO_SYNC_INTERVAL
  return new Date(now.getTime() + intervalSeconds * 1000)
}

/**
 * 判断订阅是否已到服务端定时同步时间
 */
export function isSubscriptionDueForAutoSync(
  sub: {
    enabled: boolean
    autoSync: boolean
    url: string
    syncInterval: number
    lastSyncAt: Date | null
    nextSyncAt: Date | null
  },
  now: Date = new Date()
): boolean {
  if (!sub.enabled || !sub.autoSync || !hasSubscriptionUrls(sub.url)) {
    return false
  }
  if (sub.nextSyncAt) {
    return sub.nextSyncAt.getTime() <= now.getTime()
  }
  if (!sub.lastSyncAt) {
    return true
  }
  return sub.lastSyncAt.getTime() + sub.syncInterval * 1000 <= now.getTime()
}

/**
 * 对错误文本中的所有 http(s) URL 进行脱敏处理
 */
export function maskUrlsInText(text: string): string {
  return text.replace(URL_IN_TEXT_REGEX, (match) => maskUrlText(match))
}

/**
 * 将同步异常整理为安全、可落库/可回传的错误摘要，避免泄露堆栈与机场原始链接
 */
export function formatSyncErrorMessage(error: unknown): string {
  const rawMessage = error instanceof Error ? error.message.trim() : ''
  const isSafe =
    rawMessage.length > 0 && SAFE_SYNC_ERROR_HINTS.some((hint) => rawMessage.includes(hint))
  const safeMessage = isSafe ? rawMessage : '拉取或解析订阅失败，请检查订阅链接'
  return maskUrlsInText(safeMessage).slice(0, MAX_SYNC_ERROR_LENGTH)
}

/**
 * 将自动同步周期秒数格式化为紧凑标签（如 5m / 1h / 6h / 24h）
 */
export function formatAutoSyncIntervalLabel(seconds: number | undefined): string {
  const value = seconds && seconds > 0 ? seconds : DEFAULT_AUTO_SYNC_INTERVAL
  if (value % 3600 === 0) return `${value / 3600}h`
  if (value % 60 === 0) return `${value / 60}m`
  return `${value}s`
}

/**
 * 以受控并发度按索引顺序处理任务列表，返回与输入等长的结果数组
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return []
  const limit = Math.max(1, Math.min(concurrency, items.length))
  const results = new Array<R>(items.length)
  let nextIndex = 0

  const runWorker = async () => {
    while (true) {
      const idx = nextIndex
      nextIndex += 1
      if (idx >= items.length) break
      results[idx] = await worker(items[idx], idx)
    }
  }

  await Promise.all(Array.from({ length: limit }, () => runWorker()))
  return results
}
