import {
  MAX_CHAIN_HOPS,
  type ProxyChainHop,
  type ProxyChannelProtocol,
  type ProxyChannelStrategy,
  type ProxyGatewaySettings,
  type ProxyLoadBalanceStrategy,
} from '../types'

/**
 * 代理网关输入校验。API 层只做鉴权与落库，规则集中在这里，便于单测。
 * @author sgz
 * @since 2026-12-04
 */

const ACCESS_MODES = new Set(['gateway', 'standalone'])
const PROTOCOLS = new Set<ProxyChannelProtocol>(['http', 'socks5', 'mixed'])
const STRATEGIES = new Set<ProxyChannelStrategy>([
  'manual',
  'failover',
  'least-latency',
  'load-balance',
])
const LOAD_BALANCE_STRATEGIES = new Set<ProxyLoadBalanceStrategy>([
  'round-robin',
  'consistent-hashing',
  'sticky-sessions',
])

export const CHANNEL_USERNAME_REGEX = /^[a-zA-Z0-9._-]{1,64}$/
const VALID_HASH_KEYS = new Set(['in-user'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isValidPort(value: number): boolean {
  return Number.isInteger(value) && value >= 1 && value <= 65535
}

function asStringArray(raw: unknown, field: string): { ok: true; value: string[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: [] }
  if (!Array.isArray(raw) || !raw.every((item): item is string => typeof item === 'string')) {
    return { ok: false, error: `${field} 必须是字符串数组` }
  }
  return { ok: true, value: Array.from(new Set(raw.map((item) => item.trim()).filter(Boolean))) }
}

function validateRegex(raw: unknown, field: string): { ok: true; value: string } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: '' }
  if (typeof raw !== 'string') return { ok: false, error: `${field} 必须是字符串` }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: '' }
  if (trimmed.length > 512) return { ok: false, error: `${field} 过长` }
  try {
    new RegExp(trimmed)
  } catch {
    return { ok: false, error: `${field} 不是合法的正则表达式` }
  }
  return { ok: true, value: trimmed }
}

function validateHops(raw: unknown): { ok: true; value: ProxyChainHop[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) return { ok: true, value: [] }
  if (!Array.isArray(raw)) return { ok: false, error: '前置跳板链必须是数组' }
  if (raw.length > MAX_CHAIN_HOPS) {
    return { ok: false, error: `前置跳板链最多 ${MAX_CHAIN_HOPS} 跳` }
  }

  const hops: ProxyChainHop[] = []
  for (let index = 0; index < raw.length; index += 1) {
    const item = raw[index]
    if (!isPlainObject(item)) {
      return { ok: false, error: `第 ${index + 1} 跳格式无效` }
    }
    const nodeId = typeof item.nodeId === 'string' ? item.nodeId.trim() : ''
    const groupId = typeof item.groupId === 'string' ? item.groupId.trim() : ''
    if (!nodeId && !groupId) {
      return { ok: false, error: `第 ${index + 1} 跳必须选择节点或节点池分组` }
    }
    const filter = validateRegex(item.filter, `第 ${index + 1} 跳筛选正则`)
    if (!filter.ok) return { ok: false, error: filter.error }
    const excludeFilter = validateRegex(item.excludeFilter, `第 ${index + 1} 跳排除正则`)
    if (!excludeFilter.ok) return { ok: false, error: excludeFilter.error }
    hops.push({
      ...(nodeId ? { nodeId } : {}),
      ...(groupId ? { groupId } : {}),
      ...(filter.value ? { filter: filter.value } : {}),
      ...(excludeFilter.value ? { excludeFilter: excludeFilter.value } : {}),
    })
  }
  return { ok: true, value: hops }
}

export interface ProxyChannelInput {
  name: string
  enabled: boolean
  remark: string
  sortOrder?: number
  accessMode: 'gateway' | 'standalone'
  username: string
  /** undefined 表示不修改（更新场景）；网关模式下创建/整体替换时必填 */
  password?: string
  listenAddress: string
  listenPort: number | null
  protocol: ProxyChannelProtocol
  nodeIds: string[]
  groupIds: string[]
  filter: string
  excludeFilter: string
  blockedNodeIds: string[]
  strategy: ProxyChannelStrategy
  loadBalanceStrategy: ProxyLoadBalanceStrategy
  hashKey: string
  /** 仅在请求显式传入 activeNodeId 时存在；未传则保留已有值 */
  activeNodeId?: string | null
  chainHops: ProxyChainHop[]
  probeUrl: string
  probeInterval: number
}

/**
 * @param raw 请求体
 * @param options.requirePassword 网关模式是否必须提供密码（创建时为 true，更新时可留空沿用旧密码）
 */
export function validateProxyChannelInput(
  raw: unknown,
  options: { requirePassword: boolean }
): { ok: true; value: ProxyChannelInput } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: '请求体必须是对象' }

  const name = typeof raw.name === 'string' ? raw.name.trim() : ''
  if (!name) return { ok: false, error: '通道名称不能为空' }
  if (name.length > 64) return { ok: false, error: '通道名称不能超过 64 个字符' }

  const accessMode = raw.accessMode === 'standalone' ? 'standalone' : raw.accessMode === 'gateway' ? 'gateway' : null
  if (!accessMode || !ACCESS_MODES.has(accessMode)) {
    return { ok: false, error: '接入方式必须为 gateway 或 standalone' }
  }

  const username = typeof raw.username === 'string' ? raw.username.trim() : ''
  if (accessMode === 'gateway' && !username) {
    return { ok: false, error: '共享网关模式必须填写代理账号' }
  }
  if (username && !CHANNEL_USERNAME_REGEX.test(username)) {
    return { ok: false, error: '代理账号只能包含字母、数字、点、下划线、短横线（1-64 位）' }
  }

  const rawPassword = typeof raw.password === 'string' ? raw.password : undefined
  if (accessMode === 'gateway' && options.requirePassword && !rawPassword) {
    return { ok: false, error: '共享网关模式必须填写代理密码' }
  }
  if (accessMode === 'standalone' && username && options.requirePassword && !rawPassword) {
    return { ok: false, error: '配置代理账号时必须同时填写代理密码' }
  }
  if (rawPassword !== undefined && rawPassword.length > 128) {
    return { ok: false, error: '代理密码不能超过 128 个字符' }
  }
  if (rawPassword && /[\r\n]/.test(rawPassword)) {
    return { ok: false, error: '代理密码不能包含换行' }
  }
  // 独立端口未设置账号时显式清空密码，避免残留认证凭据
  const effectivePassword = accessMode === 'standalone' && !username ? '' : rawPassword

  const protocol =
    typeof raw.protocol === 'string' && PROTOCOLS.has(raw.protocol as ProxyChannelProtocol)
      ? (raw.protocol as ProxyChannelProtocol)
      : 'mixed'

  const strategy =
    typeof raw.strategy === 'string' && STRATEGIES.has(raw.strategy as ProxyChannelStrategy)
      ? (raw.strategy as ProxyChannelStrategy)
      : null
  if (!strategy) return { ok: false, error: '无效的路由策略' }

  const loadBalanceStrategy =
    typeof raw.loadBalanceStrategy === 'string' &&
    LOAD_BALANCE_STRATEGIES.has(raw.loadBalanceStrategy as ProxyLoadBalanceStrategy)
      ? (raw.loadBalanceStrategy as ProxyLoadBalanceStrategy)
      : 'round-robin'

  let hashKey = typeof raw.hashKey === 'string' ? raw.hashKey.trim() : ''
  if (strategy !== 'load-balance') {
    hashKey = ''
  } else if (hashKey) {
    if (loadBalanceStrategy === 'round-robin') {
      return { ok: false, error: '轮询策略不支持设置 hash-key，仅一致性哈希和会话保持支持' }
    }
    if (!VALID_HASH_KEYS.has(hashKey)) {
      return { ok: false, error: 'hash-key 仅支持留空或 in-user' }
    }
  }

  let listenPort: number | null = null
  let listenAddress = typeof raw.listenAddress === 'string' ? raw.listenAddress.trim() : ''
  if (accessMode === 'standalone') {
    const portNum =
      typeof raw.listenPort === 'number'
        ? raw.listenPort
        : typeof raw.listenPort === 'string' && /^\d+$/.test(raw.listenPort.trim())
          ? Number(raw.listenPort.trim())
          : NaN
    if (!isValidPort(portNum)) {
      return { ok: false, error: '独立端口必须为 1-65535 的整数' }
    }
    listenPort = portNum
    if (!listenAddress) listenAddress = '127.0.0.1'
    if (/[\s/]/.test(listenAddress)) {
      return { ok: false, error: '监听地址不能包含空白或斜杠' }
    }
  }

  const nodeIds = asStringArray(raw.nodeIds, '出口节点')
  if (!nodeIds.ok) return { ok: false, error: nodeIds.error }
  const groupIds = asStringArray(raw.groupIds, '出口分组')
  if (!groupIds.ok) return { ok: false, error: groupIds.error }
  const blockedNodeIds = asStringArray(raw.blockedNodeIds, '屏蔽节点')
  if (!blockedNodeIds.ok) return { ok: false, error: blockedNodeIds.error }

  const filter = validateRegex(raw.filter, '节点筛选正则')
  if (!filter.ok) return { ok: false, error: filter.error }
  const excludeFilter = validateRegex(raw.excludeFilter, '节点排除正则')
  if (!excludeFilter.ok) return { ok: false, error: excludeFilter.error }

  const hops = validateHops(raw.chainHops)
  if (!hops.ok) return { ok: false, error: hops.error }

  const probeUrl = typeof raw.probeUrl === 'string' ? raw.probeUrl.trim() : ''
  if (probeUrl) {
    let parsed: URL
    try {
      parsed = new URL(probeUrl)
    } catch {
      return { ok: false, error: '健康探测地址不是合法 URL' }
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return { ok: false, error: '健康探测地址必须为 http 或 https' }
    }
  }

  const probeIntervalRaw =
    typeof raw.probeInterval === 'number'
      ? raw.probeInterval
      : typeof raw.probeInterval === 'string' && /^\d+$/.test(raw.probeInterval.trim())
        ? Number(raw.probeInterval.trim())
        : 300
  const probeInterval = Math.min(86400, Math.max(30, Math.trunc(probeIntervalRaw)))

  const hasActiveNodeId = Object.prototype.hasOwnProperty.call(raw, 'activeNodeId')
  const activeNodeId =
    typeof raw.activeNodeId === 'string' && raw.activeNodeId.trim() ? raw.activeNodeId.trim() : null

  const enabled = raw.enabled !== false

  return {
    ok: true,
    value: {
      name,
      enabled,
      remark: typeof raw.remark === 'string' ? raw.remark.trim().slice(0, 512) : '',
      sortOrder: typeof raw.sortOrder === 'number' ? Math.trunc(raw.sortOrder) : undefined,
      accessMode,
      username,
      ...(effectivePassword !== undefined ? { password: effectivePassword } : {}),
      listenAddress,
      listenPort,
      protocol,
      nodeIds: nodeIds.value,
      groupIds: groupIds.value,
      filter: filter.value,
      excludeFilter: excludeFilter.value,
      blockedNodeIds: blockedNodeIds.value,
      strategy,
      loadBalanceStrategy,
      hashKey,
      ...(hasActiveNodeId ? { activeNodeId } : {}),
      chainHops: hops.value,
      probeUrl: probeUrl || 'https://www.gstatic.com/generate_204',
      probeInterval,
    },
  }
}

export function validateGatewaySettingsInput(
  raw: unknown
): { ok: true; value: ProxyGatewaySettings } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: '请求体必须是对象' }

  const listenAddress = typeof raw.listenAddress === 'string' ? raw.listenAddress.trim() : ''
  if (!listenAddress) return { ok: false, error: '监听地址不能为空' }
  if (/[\s/]/.test(listenAddress)) {
    return { ok: false, error: '监听地址不能包含空白或斜杠' }
  }

  const portNum =
    typeof raw.listenPort === 'number'
      ? raw.listenPort
      : typeof raw.listenPort === 'string' && /^\d+$/.test(raw.listenPort.trim())
        ? Number(raw.listenPort.trim())
        : NaN
  if (!isValidPort(portNum)) {
    return { ok: false, error: '网关端口必须为 1-65535 的整数' }
  }

  const protocol =
    typeof raw.protocol === 'string' && PROTOCOLS.has(raw.protocol as ProxyChannelProtocol)
      ? (raw.protocol as ProxyChannelProtocol)
      : null
  if (!protocol) return { ok: false, error: '无效的网关协议' }

  return {
    ok: true,
    value: {
      enabled: raw.enabled === true,
      listenAddress,
      listenPort: portNum,
      protocol,
    },
  }
}

/** 端口冲突：网关与独立端口之间、并与 Web 端口互斥 */
export function findPortConflicts(
  gateway: { listenPort: number; enabled: boolean },
  channels: Array<{ id?: string; name: string; enabled: boolean; listenPort: number | null; accessMode: string }>,
  webPort: number
): string[] {
  const conflicts: string[] = []
  const used = new Map<number, string>()

  if (gateway.enabled) {
    used.set(gateway.listenPort, '共享网关')
  }

  for (const channel of channels) {
    if (!channel.enabled || channel.accessMode !== 'standalone' || !channel.listenPort) continue
    const owner = used.get(channel.listenPort)
    if (owner) {
      conflicts.push(`端口 ${channel.listenPort} 已被「${owner}」占用（通道「${channel.name}」）`)
    } else {
      used.set(channel.listenPort, `通道「${channel.name}」`)
    }
  }

  if (webPort > 0 && used.has(webPort)) {
    conflicts.push(`端口 ${webPort} 是 Web 服务端口，代理监听不能占用`)
  }

  return conflicts
}
