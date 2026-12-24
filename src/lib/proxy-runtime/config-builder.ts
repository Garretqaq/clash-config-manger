import yaml from 'js-yaml'
import {
  PROXY_DIRECT_NODE_ID,
  PROXY_DIRECT_NODE_NAME,
  type ProxyChainHop,
  type ProxyChannelProtocol,
  type ProxyChannelStrategy,
  type ProxyGatewaySettings,
  type ProxyLoadBalanceStrategy,
} from '../types'

/**
 * 代理运行时配置生成：把节点池与代理通道拼成一份 Mihomo 配置。
 * 纯函数，不读写数据库，便于单测。
 * @author sgz
 * @since 2026-12-04
 */

export interface RuntimeNode {
  id: string
  name: string
  type: string
  server: string
  port: number
  config: Record<string, unknown>
}

export interface RuntimeGroup {
  id: string
  name: string
  /** 分组内节点 id，按节点池当前顺序 */
  nodeIds: string[]
}

export interface RuntimeChannel {
  id: string
  name: string
  enabled: boolean
  accessMode: 'gateway' | 'standalone'
  username: string
  password: string
  listenAddress: string
  listenPort: number | null
  protocol: ProxyChannelProtocol
  strategy: ProxyChannelStrategy
  loadBalanceStrategy: ProxyLoadBalanceStrategy
  hashKey: string
  nodeIds: string[]
  groupIds: string[]
  filter: string
  excludeFilter: string
  blockedNodeIds: string[]
  chainHops: ProxyChainHop[]
  probeUrl: string
  probeInterval: number
  activeNodeId: string | null
}

export interface InternalFetchConfig {
  port: number
  password: string
  userPrefix: string
  nodeIds: string[]
}

export interface BuildRuntimeInput {
  gateway: ProxyGatewaySettings
  channels: RuntimeChannel[]
  nodes: RuntimeNode[]
  groups: RuntimeGroup[]
  /** Mihomo external-controller 端口与密钥（本机回环） */
  apiPort: number
  apiSecret: string
  /** 可选：免建通道直选任意协议单节点时的内部回环转发配置 */
  internalFetch?: InternalFetchConfig
}

export interface BuiltChannelNode {
  nodeId: string
  nodeName: string
  tag: string
  dialerProxy: string | null
}

export interface BuiltChannel {
  channelId: string
  channelName: string
  accessMode: 'gateway' | 'standalone'
  /** 共享网关的入站账号；独立端口可为空 */
  username: string
  strategy: ProxyChannelStrategy
  probeUrl: string
  /** 独立端口监听器名称（Mihomo listeners[].name） */
  listenerName: string | null
  /** Mihomo 中该通道出口策略组的 tag */
  proxyTag: string
  hopTags: string[]
  nodes: BuiltChannelNode[]
  /** manual 策略下保存的活跃节点对应的 Mihomo tag */
  activeTag: string | null
}

export interface BuildChannelError {
  channelId: string
  channelName: string
  error: string
}

export interface BuildResult {
  config: Record<string, unknown>
  yaml: string
  channels: BuiltChannel[]
  /** 本次成功注入内部回环转发的节点 id 列表（对代理网关页面透明） */
  internalFetchNodeIds: string[]
  errors: BuildChannelError[]
}

const PROTOCOL_TO_LISTENER_TYPE: Record<ProxyChannelProtocol, string> = {
  http: 'http',
  socks5: 'socks',
  mixed: 'mixed',
}

/** Mihomo 内核不支持的节点类型（仅用于 Clash 配置透传或独立服务） */
export const UNSUPPORTED_MIHOMO_NODE_TYPES = new Set(['gost-relay'])

/** 「本机直连」出口：生成 Mihomo direct 类型出站，不受正则筛选与跳板链影响 */
const DIRECT_RUNTIME_NODE: RuntimeNode = {
  id: PROXY_DIRECT_NODE_ID,
  name: PROXY_DIRECT_NODE_NAME,
  type: 'direct',
  server: '',
  port: 0,
  config: {},
}

function safeTagPart(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_-]/g, '_')
}

export function exitGroupTag(channelId: string): string {
  return `ch_${safeTagPart(channelId)}_exit`
}

export function exitNodeTag(channelId: string, nodeId: string): string {
  return `${exitGroupTag(channelId)}_n_${safeTagPart(nodeId)}`
}

export function hopGroupTag(channelId: string, index: number): string {
  return `ch_${safeTagPart(channelId)}_hop_${index}`
}

export function hopNodeTag(channelId: string, index: number, nodeId: string): string {
  return `${hopGroupTag(channelId, index)}_n_${safeTagPart(nodeId)}`
}

export function internalFetchUsername(userPrefix: string, nodeId: string): string {
  return `if_${safeTagPart(userPrefix)}_${safeTagPart(nodeId)}`
}

export function internalFetchNodeTag(nodeId: string): string {
  return `fetch_n_${safeTagPart(nodeId)}`
}

function compileFilter(raw: string): RegExp | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  try {
    return new RegExp(trimmed)
  } catch {
    return null
  }
}

interface ResolveContext {
  nodeById: Map<string, RuntimeNode>
  groupById: Map<string, RuntimeGroup>
}

/** 展开通道候选节点：显式节点 + 节点池分组，按加入顺序去重，再套用正则、拉黑与协议过滤 */
function resolveCandidateNodes(
  nodeIds: string[],
  groupIds: string[],
  filter: string,
  excludeFilter: string,
  blocked: Set<string>,
  ctx: ResolveContext
): { nodes: RuntimeNode[]; unsupportedCount: number } {
  const seen = new Set<string>()
  const result: RuntimeNode[] = []
  let unsupportedCount = 0

  const include = compileFilter(filter)
  const exclude = compileFilter(excludeFilter)

  const push = (node: RuntimeNode | undefined) => {
    if (!node || seen.has(node.id)) return
    seen.add(node.id)
    if (blocked.has(node.id)) return
    if (include && !include.test(node.name)) return
    if (exclude && exclude.test(node.name)) return
    if (UNSUPPORTED_MIHOMO_NODE_TYPES.has(node.type)) {
      unsupportedCount += 1
      return
    }
    result.push(node)
  }

  for (const id of nodeIds) {
    if (id === PROXY_DIRECT_NODE_ID) {
      // 显式勾选的直连出口不参与名称正则，保持在勾选顺序中的位置
      if (!seen.has(id)) {
        seen.add(id)
        result.push(DIRECT_RUNTIME_NODE)
      }
      continue
    }
    push(ctx.nodeById.get(id))
  }
  for (const groupId of groupIds) {
    const group = ctx.groupById.get(groupId)
    if (!group) continue
    for (const id of group.nodeIds) push(ctx.nodeById.get(id))
  }
  return { nodes: result, unsupportedCount }
}

function resolveHopNodes(
  hop: ProxyChainHop,
  blocked: Set<string>,
  ctx: ResolveContext
): RuntimeNode[] {
  const seen = new Set<string>()
  const result: RuntimeNode[] = []
  const include = compileFilter(hop.filter ?? '')
  const exclude = compileFilter(hop.excludeFilter ?? '')

  const push = (node: RuntimeNode | undefined) => {
    if (!node || seen.has(node.id)) return
    seen.add(node.id)
    if (blocked.has(node.id)) return
    if (include && !include.test(node.name)) return
    if (exclude && exclude.test(node.name)) return
    if (UNSUPPORTED_MIHOMO_NODE_TYPES.has(node.type)) return
    result.push(node)
  }

  if (hop.nodeId) push(ctx.nodeById.get(hop.nodeId))
  if (hop.groupId) {
    const group = ctx.groupById.get(hop.groupId)
    for (const id of group?.nodeIds ?? []) push(ctx.nodeById.get(id))
  }
  return result
}

function buildProxyEntry(node: RuntimeNode, tag: string, dialerProxy: string | null): Record<string, unknown> {
  if (node.id === PROXY_DIRECT_NODE_ID) {
    return { name: tag, type: 'direct', udp: true }
  }
  // 剔除节点原始配置里的 name 与外部 dialer-proxy，避免与通道跳板链或全局不存在的组冲突
  const { name: _dbName, 'dialer-proxy': _rawDialerProxy, ...rest } = node.config
  void _dbName
  void _rawDialerProxy
  const isTailscale = node.type === 'tailscale'
  return {
    ...rest,
    name: tag,
    type: node.type,
    ...(!isTailscale || node.server ? { server: node.server } : {}),
    ...(!isTailscale || node.port > 0 ? { port: node.port } : {}),
    ...(dialerProxy ? { 'dialer-proxy': dialerProxy } : {}),
  }
}

/** 通道级策略组：manual 为 select；其余三种对应 Mihomo 原生组型 */
function buildExitGroup(
  channel: RuntimeChannel,
  proxies: string[]
): Record<string, unknown> {
  const base: Record<string, unknown> = {
    name: exitGroupTag(channel.id),
    proxies,
  }
  const interval = Math.max(30, channel.probeInterval)

  switch (channel.strategy) {
    case 'failover':
      return { ...base, type: 'fallback', url: channel.probeUrl, interval }
    case 'least-latency':
      return { ...base, type: 'url-test', url: channel.probeUrl, interval, tolerance: 50 }
    case 'load-balance':
      return {
        ...base,
        type: 'load-balance',
        url: channel.probeUrl,
        interval,
        strategy: channel.loadBalanceStrategy,
        ...(channel.loadBalanceStrategy !== 'round-robin' && channel.hashKey.trim() === 'in-user'
          ? { 'hash-key': 'in-user' }
          : {}),
      }
    case 'manual':
    default:
      return { ...base, type: 'select' }
  }
}

/**
 * 生成 Mihomo 运行时配置。任何单个通道的问题只记入 errors，不影响其它通道。
 */
export function buildProxyRuntimeConfig(input: BuildRuntimeInput): BuildResult {
  const nodeById = new Map(input.nodes.map((node) => [node.id, node]))
  const groupById = new Map(input.groups.map((group) => [group.id, group]))
  const ctx: ResolveContext = { nodeById, groupById }

  const proxies: Array<Record<string, unknown>> = []
  const proxyGroups: Array<Record<string, unknown>> = []
  const listeners: Array<Record<string, unknown>> = []
  const rules: string[] = []
  const builtChannels: BuiltChannel[] = []
  const builtGatewayUsers: Array<{ username: string; password: string }> = []
  const errors: BuildChannelError[] = []

  const enabledChannels = [...input.channels]
    .filter((channel) => channel.enabled)
    .sort((a, b) => a.id.localeCompare(b.id))

  for (const channel of enabledChannels) {
    const fail = (error: string) => {
      errors.push({ channelId: channel.id, channelName: channel.name, error })
    }

    if (channel.accessMode === 'gateway') {
      // 共享网关关闭时不构建依赖网关的通道，避免启动无监听器空进程
      if (!input.gateway.enabled) continue
      if (!channel.username.trim() || !channel.password) {
        fail('共享网关通道缺少账号或密码')
        continue
      }
    } else {
      const port = channel.listenPort
      if (!port || port < 1 || port > 65535) {
        fail('独立端口通道缺少有效监听端口')
        continue
      }
    }

    let candidates: RuntimeNode[]
    let unsupportedCount = 0
    const blocked = new Set(channel.blockedNodeIds)
    try {
      const resolved = resolveCandidateNodes(
        channel.nodeIds,
        channel.groupIds,
        channel.filter,
        channel.excludeFilter,
        blocked,
        ctx
      )
      candidates = resolved.nodes
      unsupportedCount = resolved.unsupportedCount
    } catch (error) {
      fail(error instanceof Error ? error.message : '节点筛选失败')
      continue
    }
    if (candidates.length === 0) {
      fail(
        unsupportedCount > 0
          ? '通道所选节点协议暂不支持由 Mihomo 代理'
          : '通道没有可用节点'
      )
      continue
    }

    // 使用单通道局部数组暂存，校验全部通过后再原子提交到全局配置
    const channelProxies: Array<Record<string, unknown>> = []
    const channelProxyGroups: Array<Record<string, unknown>> = []

    // 前置跳板链：每跳一个 select 组，节点逐跳设置 dialer-proxy
    const hopTags: string[] = []
    const hopNodeInfos: BuiltChannelNode[] = []
    let hopBroken = false
    channel.chainHops.forEach((hop, index) => {
      const hopNodes = resolveHopNodes(hop, blocked, ctx)
      if (hopNodes.length === 0) {
        hopBroken = true
        return
      }
      const tag = hopGroupTag(channel.id, index)
      const previousTag = index > 0 ? hopGroupTag(channel.id, index - 1) : null
      const hopProxyTags = hopNodes.map((node) => {
        const nodeTag = hopNodeTag(channel.id, index, node.id)
        channelProxies.push(buildProxyEntry(node, nodeTag, previousTag))
        hopNodeInfos.push({
          nodeId: node.id,
          nodeName: node.name,
          tag: nodeTag,
          dialerProxy: previousTag,
        })
        return nodeTag
      })
      channelProxyGroups.push({ name: tag, type: 'select', proxies: hopProxyTags })
      hopTags.push(tag)
    })

    if (hopBroken) {
      // 跳板链有断点：丢弃局部数组，避免流量绕过预期链路或遗留无用节点
      fail('前置跳板链存在没有可用节点的跳点')
      continue
    }

    const lastHopTag = hopTags.length > 0 ? hopTags[hopTags.length - 1] : null
    // 直连出口不挂跳板链：经跳板再「直连」等同于直接用跳板出网，语义不清
    const exitDialer = (node: RuntimeNode) => (node.id === PROXY_DIRECT_NODE_ID ? null : lastHopTag)
    const exitTags = candidates.map((node) => {
      const tag = exitNodeTag(channel.id, node.id)
      channelProxies.push(buildProxyEntry(node, tag, exitDialer(node)))
      return tag
    })
    const exitTag = exitGroupTag(channel.id)
    channelProxyGroups.push(buildExitGroup(channel, exitTags))

    const activeTag =
      channel.activeNodeId && candidates.some((node) => node.id === channel.activeNodeId)
        ? exitNodeTag(channel.id, channel.activeNodeId)
        : null

    const exitNodeInfos: BuiltChannelNode[] = candidates.map((node) => ({
      nodeId: node.id,
      nodeName: node.name,
      tag: exitNodeTag(channel.id, node.id),
      dialerProxy: exitDialer(node),
    }))

    proxies.push(...channelProxies)
    proxyGroups.push(...channelProxyGroups)

    if (channel.accessMode === 'gateway') {
      rules.push(`IN-USER,${channel.username},${exitTag}`)
      builtGatewayUsers.push({ username: channel.username, password: channel.password })
    } else {
      const port = channel.listenPort!
      listeners.push({
        name: safeTagPart(channel.id),
        type: PROTOCOL_TO_LISTENER_TYPE[channel.protocol] ?? 'mixed',
        port,
        listen: channel.listenAddress || '127.0.0.1',
        ...(channel.protocol !== 'http' ? { udp: true } : {}),
        proxy: exitTag,
        ...(channel.username
          ? { users: [{ username: channel.username, password: channel.password }] }
          : {}),
      })
    }

    builtChannels.push({
      channelId: channel.id,
      channelName: channel.name,
      accessMode: channel.accessMode,
      username: channel.username,
      strategy: channel.strategy,
      probeUrl: channel.probeUrl,
      listenerName: channel.accessMode === 'standalone' ? safeTagPart(channel.id) : null,
      proxyTag: exitTag,
      hopTags,
      nodes: [...hopNodeInfos, ...exitNodeInfos],
      activeTag,
    })
  }

  // 共享网关监听器：仅接纳已成功构建的通道账号，避免孤立凭据或暴露无认证端口
  if (input.gateway.enabled && builtGatewayUsers.length > 0) {
    const users = [...builtGatewayUsers].sort((a, b) => a.username.localeCompare(b.username))

    listeners.unshift({
      name: 'gateway',
      type: PROTOCOL_TO_LISTENER_TYPE[input.gateway.protocol] ?? 'mixed',
      port: input.gateway.listenPort,
      listen: input.gateway.listenAddress,
      ...(input.gateway.protocol !== 'http' ? { udp: true } : {}),
      users,
    })
  }

  // 内部单节点回环转发：仅监听 127.0.0.1，不写入 builtChannels，对代理网关界面透明
  const builtInternalFetchNodeIds: string[] = []
  if (
    input.internalFetch &&
    input.internalFetch.port > 0 &&
    input.internalFetch.port <= 65535 &&
    input.internalFetch.password &&
    input.internalFetch.nodeIds.length > 0
  ) {
    const internalUsers: Array<{ username: string; password: string }> = []
    const uniqueNodeIds = Array.from(
      new Set(input.internalFetch.nodeIds.map((id) => id.trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b))

    for (const nodeId of uniqueNodeIds) {
      const node = nodeById.get(nodeId)
      if (!node || UNSUPPORTED_MIHOMO_NODE_TYPES.has(node.type)) continue
      const tag = internalFetchNodeTag(node.id)
      const username = internalFetchUsername(input.internalFetch.userPrefix, node.id)
      proxies.push(buildProxyEntry(node, tag, null))
      rules.push(`IN-USER,${username},${tag}`)
      internalUsers.push({ username, password: input.internalFetch.password })
      builtInternalFetchNodeIds.push(node.id)
    }

    if (builtInternalFetchNodeIds.length > 0) {
      listeners.push({
        name: 'internal_fetch',
        type: 'socks',
        port: input.internalFetch.port,
        listen: '127.0.0.1',
        udp: true,
        users: internalUsers,
      })
    }
  }

  rules.push('MATCH,REJECT')

  const config: Record<string, unknown> = {
    'mixed-port': 0,
    'allow-lan': false,
    mode: 'rule',
    'log-level': 'warning',
    ipv6: true,
    'external-controller': `127.0.0.1:${input.apiPort}`,
    secret: input.apiSecret,
    'geodata-mode': false,
    'geo-auto-update': false,
    profile: { 'store-selected': false, 'store-fake-ip': false },
    'unified-delay': true,
    proxies,
    'proxy-groups': proxyGroups,
    ...(listeners.length > 0 ? { listeners } : {}),
    rules,
  }

  const yamlText = yaml.dump(config, { noRefs: true, lineWidth: -1 })

  return {
    config,
    yaml: yamlText,
    channels: builtChannels,
    internalFetchNodeIds: builtInternalFetchNodeIds,
    errors,
  }
}

/** 数据库 JSON 字符串字段的安全解析 */
export function parseJsonStringArray(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === 'string') : []
  } catch {
    return []
  }
}

export function parseJsonHops(raw: string | null | undefined): ProxyChainHop[] {
  if (!raw) return []
  try {
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed
      .filter((item): item is Record<string, unknown> => !!item && typeof item === 'object')
      .map((item) => ({
        ...(typeof item.nodeId === 'string' && item.nodeId ? { nodeId: item.nodeId } : {}),
        ...(typeof item.groupId === 'string' && item.groupId ? { groupId: item.groupId } : {}),
        ...(typeof item.filter === 'string' && item.filter ? { filter: item.filter } : {}),
        ...(typeof item.excludeFilter === 'string' && item.excludeFilter
          ? { excludeFilter: item.excludeFilter }
          : {}),
      }))
  } catch {
    return []
  }
}

/** 兼容 MySQL Json 列（可能已是对象）与 SQLite Text 列（JSON 字符串）的节点配置解析 */
export function parseNodeConfig(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/** 生成通道在运行态统计与断开连接时的唯一匹配键 */
export function channelMatchKey(
  channel: Pick<BuiltChannel, 'accessMode' | 'username' | 'listenerName'>
): string {
  if (channel.accessMode === 'gateway') {
    return channel.username ? `gateway:${channel.username}` : ''
  }
  return channel.listenerName ? `standalone:${channel.listenerName}` : ''
}

/** 从 Mihomo 连接元数据提取匹配键，避免带认证的独立端口误匹配 */
export function connectionMatchKey(metadata?: {
  inboundUser?: string
  inboundName?: string
}): string {
  if (metadata?.inboundName === 'gateway') {
    return metadata.inboundUser ? `gateway:${metadata.inboundUser}` : ''
  }
  if (metadata?.inboundName) {
    return `standalone:${metadata.inboundName}`
  }
  return metadata?.inboundUser ? `gateway:${metadata.inboundUser}` : ''
}
