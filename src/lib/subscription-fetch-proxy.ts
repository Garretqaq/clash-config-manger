import type { ProxyTarget } from './proxy-agent'

/** 订阅拉取代理模式：inherit 沿用全局配置，direct 强制直连，custom 使用订阅自己的代理 */
export type SubscriptionFetchProxyMode = 'inherit' | 'direct' | 'custom'

/**
 * 订阅级拉取代理配置（以 JSON 存于 Subscription.fetchProxy）
 * @author sgz
 * @since 2026-12-03
 */
export interface SubscriptionFetchProxyConfig {
  mode: SubscriptionFetchProxyMode
  type: 'http' | 'socks5'
  host: string
  port: number
  username?: string
  password?: string
}

export const DEFAULT_FETCH_PROXY_PORT = 7890

export function defaultFetchProxyConfig(): SubscriptionFetchProxyConfig {
  return { mode: 'inherit', type: 'http', host: '', port: DEFAULT_FETCH_PROXY_PORT }
}

function isValidPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

/** 解析数据库里的 JSON 字段（损坏或为空时按「沿用全局」处理） */
export function parseFetchProxy(raw: string | null | undefined): SubscriptionFetchProxyConfig {
  if (!raw) return defaultFetchProxyConfig()

  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    return defaultFetchProxyConfig()
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return defaultFetchProxyConfig()
  }

  const data = parsed as Record<string, unknown>
  const mode =
    data.mode === 'direct' || data.mode === 'custom' ? data.mode : 'inherit'
  const port = Number(data.port)

  return {
    mode,
    type: data.type === 'socks5' ? 'socks5' : 'http',
    host: typeof data.host === 'string' ? data.host.trim() : '',
    port: isValidPort(port) ? port : DEFAULT_FETCH_PROXY_PORT,
    ...(typeof data.username === 'string' && data.username ? { username: data.username } : {}),
    ...(typeof data.password === 'string' && data.password ? { password: data.password } : {}),
  }
}

/** 校验前端提交的代理配置 */
export function validateFetchProxyInput(
  input: unknown
): { ok: true; value: SubscriptionFetchProxyConfig } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: '拉取代理配置格式无效' }
  }

  const data = input as Record<string, unknown>
  const mode = data.mode
  if (mode !== 'inherit' && mode !== 'direct' && mode !== 'custom') {
    return { ok: false, error: '拉取代理模式必须为 inherit、direct 或 custom' }
  }
  if (mode !== 'custom') {
    return { ok: true, value: { ...defaultFetchProxyConfig(), mode } }
  }

  const type = data.type
  if (type !== 'http' && type !== 'socks5') {
    return { ok: false, error: '代理类型必须为 http 或 socks5' }
  }

  const host = typeof data.host === 'string' ? data.host.trim() : ''
  if (!host) {
    return { ok: false, error: '自定义代理必须填写主机地址' }
  }
  if (/[\s/]/.test(host)) {
    return { ok: false, error: '代理主机地址不能包含空白或斜杠' }
  }

  const port = Number(data.port)
  if (!isValidPort(port)) {
    return { ok: false, error: '代理端口必须为 1-65535 的整数' }
  }

  const username = typeof data.username === 'string' ? data.username.trim() : ''
  const password = typeof data.password === 'string' ? data.password : ''

  return {
    ok: true,
    value: {
      mode: 'custom',
      type,
      host,
      port,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    },
  }
}

/** 序列化到数据库字段 */
export function serializeFetchProxy(config: SubscriptionFetchProxyConfig): string {
  return JSON.stringify(config)
}

/** 回传前端的脱敏结构（不含密码） */
export function toFetchProxyPayload(config: SubscriptionFetchProxyConfig) {
  return {
    mode: config.mode,
    type: config.type,
    host: config.host,
    port: config.port,
    username: config.username ?? '',
    hasPassword: Boolean(config.password),
  }
}

/**
 * 计算本次拉取要用的代理：
 * - null    → 显式直连
 * - undefined → 交给全局配置（data/config.json 的 subscriptionProxy）
 */
export function resolveFetchProxy(
  config: SubscriptionFetchProxyConfig
): ProxyTarget | null | undefined {
  if (config.mode === 'direct') return null
  if (config.mode === 'inherit') return undefined

  return {
    type: config.type,
    host: config.host,
    port: config.port,
    ...(config.username ? { username: config.username } : {}),
    ...(config.password ? { password: config.password } : {}),
  }
}
