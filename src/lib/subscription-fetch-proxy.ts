import { prisma } from './db'
import type { ProxyTarget } from './proxy-agent'
import { UNSUPPORTED_MIHOMO_NODE_TYPES } from './proxy-runtime/config-builder'
import { getGatewaySettings } from './proxy-runtime/store'
import { resolveChannelProxyTarget } from './proxy-runtime/probe'

/**
 * 拉取代理模式：direct 直连（默认）、node 用节点管理里的节点、manual 直接填代理地址、
 * channel 走代理网关里的通道（真代理，可承载任意协议）
 * @author sgz
 * @since 2026-12-03
 */
export type SubscriptionFetchProxyMode = 'direct' | 'node' | 'manual' | 'channel'

/**
 * 订阅级拉取代理配置（以 JSON 存于 Subscription.fetchProxy）
 * @author sgz
 * @since 2026-12-03
 */
export interface SubscriptionFetchProxyConfig {
  mode: SubscriptionFetchProxyMode
  nodeId?: string
  /** channel 模式：代理网关通道 id */
  channelId?: string
  /** manual 模式：直接指定的 http / socks5 代理（如容器访问宿主机的 172.17.0.1:7890） */
  type?: 'http' | 'socks5'
  host?: string
  port?: number
  username?: string
  password?: string
}

/** 能直接由 Node.js 建立代理隧道的节点协议（其余支持协议自动经内置 Mihomo 回环转发） */
export const FETCH_PROXY_NODE_TYPES = new Set(['http', 'socks5'])

export function defaultFetchProxyConfig(): SubscriptionFetchProxyConfig {
  return { mode: 'direct' }
}

function isValidPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

/** 解析数据库里的 JSON 字段（损坏、为空或历史数据一律按直连处理） */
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

  if (data.mode === 'manual') {
    const type = data.type === 'socks5' ? 'socks5' : 'http'
    const host = typeof data.host === 'string' ? data.host.trim() : ''
    const port = Number(data.port)
    if (!host || !isValidPort(port)) return defaultFetchProxyConfig()
    return {
      mode: 'manual',
      type,
      host,
      port,
      ...(typeof data.username === 'string' && data.username ? { username: data.username } : {}),
      ...(typeof data.password === 'string' && data.password ? { password: data.password } : {}),
    }
  }

  const nodeId = typeof data.nodeId === 'string' ? data.nodeId.trim() : ''
  if (data.mode === 'channel') {
    const channelId = typeof data.channelId === 'string' ? data.channelId.trim() : ''
    if (!channelId) return defaultFetchProxyConfig()
    return { mode: 'channel', channelId }
  }
  // 历史版本的 inherit/direct/custom 统一退化为直连
  if (data.mode !== 'node' || !nodeId) return defaultFetchProxyConfig()

  return { mode: 'node', nodeId }
}

/** 校验前端提交的配置 */
export function validateFetchProxyInput(
  input: unknown
): { ok: true; value: SubscriptionFetchProxyConfig } | { ok: false; error: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: '拉取代理配置格式无效' }
  }

  const data = input as Record<string, unknown>
  if (data.mode === 'direct') {
    return { ok: true, value: { mode: 'direct' } }
  }
  if (data.mode === 'manual') {
    const type = data.type
    if (type !== 'http' && type !== 'socks5') {
      return { ok: false, error: '代理类型必须为 http 或 socks5' }
    }
    const host = typeof data.host === 'string' ? data.host.trim() : ''
    if (!host) return { ok: false, error: '必须填写代理主机地址' }
    if (/[\s/]/.test(host)) return { ok: false, error: '代理主机地址不能包含空白或斜杠' }
    const port = Number(data.port)
    if (!isValidPort(port)) return { ok: false, error: '代理端口必须为 1-65535 的整数' }
    const username = typeof data.username === 'string' ? data.username.trim() : ''
    const password = typeof data.password === 'string' ? data.password : ''
    return {
      ok: true,
      value: {
        mode: 'manual',
        type,
        host,
        port,
        ...(username ? { username } : {}),
        ...(password ? { password } : {}),
      },
    }
  }

  if (data.mode === 'channel') {
    const channelId = typeof data.channelId === 'string' ? data.channelId.trim() : ''
    if (!channelId) {
      return { ok: false, error: '选择代理网关通道时必须指定通道' }
    }
    return { ok: true, value: { mode: 'channel', channelId } }
  }

  if (data.mode !== 'node') {
    return { ok: false, error: '拉取代理模式必须为 direct、node、manual 或 channel' }
  }

  const nodeId = typeof data.nodeId === 'string' ? data.nodeId.trim() : ''
  if (!nodeId) {
    return { ok: false, error: '选择节点代理时必须指定节点' }
  }

  return { ok: true, value: { mode: 'node', nodeId } }
}

/** 校验所选节点存在且协议受支持（http/socks5 直连，其余协议交由内置 Mihomo 转发） */
export async function assertFetchProxyNodeUsable(
  nodeId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const node = await prisma.proxyNode.findUnique({
    where: { id: nodeId },
    select: { id: true, type: true },
  })
  if (!node) {
    return { ok: false, error: '所选节点不存在' }
  }
  if (UNSUPPORTED_MIHOMO_NODE_TYPES.has(node.type)) {
    return { ok: false, error: `节点协议 ${node.type} 暂不支持作为拉取代理` }
  }
  return { ok: true }
}

/** 校验所选通道存在且已启用 */
export async function assertFetchProxyChannelUsable(
  channelId: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const channel = await prisma.proxyChannel.findUnique({
    where: { id: channelId },
    select: { id: true, enabled: true },
  })
  if (!channel) {
    return { ok: false, error: '所选代理通道不存在' }
  }
  if (!channel.enabled) {
    return { ok: false, error: '所选代理通道未启用' }
  }
  return { ok: true }
}

/**
 * 更新 manual 代理时若未重新填写密码且协议/主机/端口/用户名未变，则保留既有密码
 */
export function mergeManualFetchProxyPassword(
  nextConfig: SubscriptionFetchProxyConfig,
  existingRaw: string | null
): SubscriptionFetchProxyConfig {
  if (nextConfig.mode !== 'manual' || nextConfig.password) {
    return nextConfig
  }
  const existing = parseFetchProxy(existingRaw)
  if (
    existing.mode === 'manual' &&
    existing.password &&
    existing.type === nextConfig.type &&
    existing.host === nextConfig.host &&
    existing.port === nextConfig.port &&
    (existing.username ?? '') === (nextConfig.username ?? '')
  ) {
    return { ...nextConfig, password: existing.password }
  }
  return nextConfig
}

/** 序列化到数据库字段 */
export function serializeFetchProxy(config: SubscriptionFetchProxyConfig): string {
  return JSON.stringify(config)
}

/** 回传前端的结构（附节点 / 通道摘要，便于列表回显） */
export function toFetchProxyPayload(
  config: SubscriptionFetchProxyConfig,
  node?: { name: string; type: string; server: string; port: number } | null,
  channel?: { name: string } | null
) {
  return {
    mode: config.mode,
    nodeId: config.nodeId ?? '',
    nodeName: node?.name ?? '',
    nodeType: node?.type ?? '',
    nodeServer: node ? `${node.server}:${node.port}` : '',
    channelId: config.channelId ?? '',
    channelName: channel?.name ?? '',
    type: config.type ?? 'http',
    host: config.host ?? '',
    port: config.port ?? 7890,
    username: config.username ?? '',
    hasPassword: Boolean(config.password),
  }
}

function safeParseConfig(raw: string | null): Record<string, unknown> {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * 把订阅级配置解析成实际可用的代理目标；返回 null 表示直连
 */
export async function resolveFetchProxy(
  config: SubscriptionFetchProxyConfig
): Promise<ProxyTarget | null> {
  if (config.mode === 'manual') {
    if (!config.host || !config.port) return null
    return {
      type: config.type === 'socks5' ? 'socks5' : 'http',
      host: config.host,
      port: config.port,
      ...(config.username ? { username: config.username } : {}),
      ...(config.password ? { password: config.password } : {}),
    }
  }

  if (config.mode === 'channel') {
    if (!config.channelId) return null
    const [channel, gateway] = await Promise.all([
      prisma.proxyChannel.findUnique({ where: { id: config.channelId } }),
      getGatewaySettings(),
    ])
    if (!channel) {
      console.warn(`[订阅拉取] 代理通道已不存在（${config.channelId}），本次直连`)
      return null
    }
    if (!channel.enabled) {
      console.warn(`[订阅拉取] 代理通道 ${channel.name} 未启用，本次直连`)
      return null
    }
    try {
      const { ensureProxyRuntimeStarted } = await import('./proxy-runtime/manager')
      await ensureProxyRuntimeStarted()
    } catch (error) {
      console.warn('[订阅拉取] 启动代理运行时失败，将尝试直连通道端口:', error)
    }
    const target = resolveChannelProxyTarget(channel, gateway)
    if (!target) {
      console.warn(`[订阅拉取] 代理通道 ${channel.name} 缺少监听端口，本次直连`)
      return null
    }
    return target
  }

  if (config.mode !== 'node' || !config.nodeId) return null

  const node = await prisma.proxyNode.findUnique({
    where: { id: config.nodeId },
    select: { id: true, name: true, type: true, server: true, port: true, config: true },
  })
  if (!node) {
    console.warn(`[拉取代理] 代理节点已不存在（${config.nodeId}），本次直连`)
    return null
  }
  if (UNSUPPORTED_MIHOMO_NODE_TYPES.has(node.type)) {
    console.warn(
      `[拉取代理] 节点 ${node.name} 的协议 ${node.type} 暂不支持作为代理出口，本次直连`
    )
    return null
  }

  if (!FETCH_PROXY_NODE_TYPES.has(node.type)) {
    const { resolveInternalNodeFetchProxy } = await import('./proxy-runtime/manager')
    return resolveInternalNodeFetchProxy(node.id)
  }

  const extra = safeParseConfig(node.config)
  const username = typeof extra.username === 'string' ? extra.username : undefined
  const password = typeof extra.password === 'string' ? extra.password : undefined

  return {
    type: node.type === 'http' ? 'http' : 'socks5',
    host: node.server,
    port: node.port,
    ...(username ? { username } : {}),
    ...(password ? { password } : {}),
  }
}

/** 读取订阅记录里的 fetchProxy 对应的通道摘要（用于回传前端） */
export async function findFetchProxyChannel(config: SubscriptionFetchProxyConfig) {
  if (config.mode !== 'channel' || !config.channelId) return null
  return prisma.proxyChannel.findUnique({
    where: { id: config.channelId },
    select: { name: true },
  })
}

/** 读取订阅记录里的 fetchProxy 对应的节点摘要（用于回传前端） */
export async function findFetchProxyNode(config: SubscriptionFetchProxyConfig) {
  if (config.mode !== 'node' || !config.nodeId) return null
  return prisma.proxyNode.findUnique({
    where: { id: config.nodeId },
    select: { name: true, type: true, server: true, port: true },
  })
}
