export type ProxyType = 'ss' | 'ssr' | 'vmess' | 'vless' | 'trojan' | 'socks5' | 'http' | 'hysteria' | 'hysteria2' | 'anytls' | 'trusttunnel' | 'openvpn' | 'tailscale' | 'gost-relay' | 'ssh' | 'tuic'

export type NodeTestStatus = 'connected' | 'failed' | 'unsupported'
export type NodeTestMethod = 'tcp' | 'tls' | 'quic' | 'proxy' | 'unsupported'
export type NodeTestMode = 'smart' | 'tcp'

export interface NodeTestResultInfo {
  status: NodeTestStatus
  connected: boolean
  latency: number | null
  port: number
  method: NodeTestMethod
  error?: string | null
  testedAt?: string | null
}

export const CONNECTION_STATUS_COLORS: Record<'connected' | 'disconnected' | 'testing', string> = {
  connected: 'text-[hsl(var(--success))]',
  disconnected: 'text-destructive',
  testing: 'text-[hsl(var(--warning))]',
}

export const CONNECTION_STATUS_BG_COLORS: Record<'connected' | 'disconnected' | 'testing', string> = {
  connected: 'bg-success-soft',
  disconnected: 'bg-destructive-soft',
  testing: 'bg-warning-soft',
}

export interface ProxyNode {
  id: string
  name: string
  type: ProxyType | string
  server: string
  port: number
  config: Record<string, unknown>
  lastTestStatus?: NodeTestStatus | string | null
  lastLatency?: number | null
  lastTestPort?: number | null
  lastTestMethod?: NodeTestMethod | string | null
  lastTestError?: string | null
  lastTestedAt?: Date | string | null
  groupId?: string | null
  subscriptionId?: string | null
  createdAt: Date
  updatedAt: Date
}

export interface Group {
  id: string
  name: string
  type: 'select' | 'url-test' | 'fallback' | 'load-balance'
  sortOrder: number
  subscriptionId?: string | null
  nodes?: ProxyNode[]
  createdAt: Date
  updatedAt: Date
}

export interface Template {
  id: string
  name: string
  description?: string | null
  content: string
  isDefault: boolean
  createdAt: Date
  updatedAt: Date
}

export interface Subscription {
  id: string
  name: string
  url: string
  urls?: string[]
  urlMasked?: boolean
  enabled: boolean
  providerToken?: string | null
  proxyMode?: 'direct' | 'relay' | string
  interval?: number
  namePrefix?: string
  filter?: string
  excludeFilter?: string
  autoSync?: boolean
  syncInterval?: number
  lastSyncStatus?: 'success' | 'failed' | null
  lastSyncError?: string | null
  nextSyncAt?: Date | string | null
  relayUrl?: string
  /** 拉取代理（服务端下发时已脱敏，不含密码） */
  fetchProxy?: {
    mode: 'inherit' | 'direct' | 'custom'
    type: 'http' | 'socks5'
    host: string
    port: number
    username: string
    hasPassword: boolean
  }
  nodes?: ProxyNode[]
  lastSyncAt?: Date | null
  createdAt: Date
  updatedAt: Date
}

// 节点映射项:可以是节点ID、YAML 分组引用、节点池分组整组引用，或远程订阅代理集
export type NodeMappingItem =
  | string                              // 节点ID
  | { type: 'group'; name: string }     // 分组引用（YAML proxy-group 嵌套）
  | { type: 'nodeGroup'; id: string }   // 节点池分组整组引用（展开为该分组的全部节点）
  | { type: 'subscription'; id: string } // 远程订阅（作为 Mihomo proxy-provider，进入 group.use）

// 前端状态管理使用的增强类型（nodeGroup/subscription 携带展示所需的名称与元信息）
export type NodeMappingValue =
  | ProxyNode                        // 普通节点
  | { type: 'group'; name: string }  // 分组引用
  | NodeGroupMount                   // 节点池分组整组引用
  | SubscriptionProviderMount        // 远程订阅代理集

export interface NodeGroupMount {
  type: 'nodeGroup'
  id: string
  name: string
  nodes: ProxyNode[]
}

export interface SubscriptionProviderMount {
  type: 'subscription'
  id: string
  name: string
  proxyMode: 'direct' | 'relay'
  enabled?: boolean
  namePrefix?: string
}

export interface SharedUserSummary {
  id: string
  username: string
}

export interface Config {
  id: string
  name: string
  templateId: string
  nodeMapping: Record<string, NodeMappingItem[]>  // 支持混合节点ID和分组引用
  ruleProviderIds: string[]  // 引用规则集库的 ID（有序）
  content: string
  ownerId?: string | null
  ownerName?: string | null
  sharedUsers?: SharedUserSummary[]
  createdAt: Date
  updatedAt: Date
}

export interface RuleProviderFetchProxyInfo {
  mode: 'direct' | 'node' | 'manual' | 'channel'
  nodeId: string
  nodeName: string
  nodeType: string
  nodeServer: string
  channelId: string
  channelName: string
  type: 'http' | 'socks5'
  host: string
  port: number
  username: string
  hasPassword: boolean
}

export interface RuleProviderCacheInfo {
  cached: boolean
  fetchedAt: string | null
  size: number | null
  urlMatches: boolean
}

export interface RuleProviderRecord {
  id: string
  name: string
  type: string
  behavior: string
  format: string
  url: string
  path: string
  interval: number
  proxyMode?: 'direct' | 'relay'
  relayToken?: string | null
  relayUrl?: string
  fetchProxy?: RuleProviderFetchProxyInfo
  cache?: RuleProviderCacheInfo
  extra?: Record<string, unknown>
  isPreset: boolean
  presetTag: string | null
  usageCount?: number
  createdAt?: string
  updatedAt?: string
}

export interface HostedRuleSetRecord {
  id: string
  name: string
  behavior: string
  format: string
  content: string
  token: string
  url?: string
  createdAt?: string
  updatedAt?: string
}

export interface RuleSnippetRecord {
  id: string
  name: string
  description: string | null
  rules: string[]
  providerIds: string[]
  createdAt?: string
  updatedAt?: string
}

// Clash 原始配置类型
export interface ClashProxyConfig {
  name: string
  type: string
  server?: string
  port?: number
  [key: string]: unknown
}

export interface ClashProxyGroup {
  name: string
  type: string
  proxies?: string[]
  use?: string[]
  url?: string
  interval?: number
  tolerance?: number
  strategy?: string
  filter?: string
  'exclude-filter'?: string
  [key: string]: unknown
}

export interface ClashConfig {
  proxies?: ClashProxyConfig[]
  'proxy-groups'?: ClashProxyGroup[]
  'proxy-providers'?: Record<string, unknown>
  rules?: string[]
  'rule-providers'?: Record<string, unknown>
  dns?: Record<string, unknown>
  [key: string]: unknown
}

export interface ShareLink {
  id: string
  shareId: string
  configId?: string | null
  configName?: string | null
  title?: string | null
  description?: string | null
  expiresAt?: string | null
  views: number
  isDynamic: boolean
  ownerId?: string | null
  ownerName?: string | null
  createdAt: string
}

// ---------------------------------------------------------------------------
// 代理网关（Mihomo 运行时）
// ---------------------------------------------------------------------------

export type ProxyAccessMode = 'gateway' | 'standalone'
export type ProxyChannelProtocol = 'http' | 'socks5' | 'mixed'
export type ProxyChannelStrategy = 'manual' | 'failover' | 'least-latency' | 'load-balance'
export type ProxyLoadBalanceStrategy = 'round-robin' | 'consistent-hashing' | 'sticky-sessions'

export const PROXY_STRATEGY_LABELS: Record<ProxyChannelStrategy, string> = {
  manual: '手动选择',
  failover: '故障转移',
  'least-latency': '最低延迟',
  'load-balance': '负载均衡',
}

export const PROXY_CHANNEL_PROTOCOL_LABELS: Record<ProxyChannelProtocol, string> = {
  mixed: 'HTTP + SOCKS5',
  http: 'HTTP',
  socks5: 'SOCKS5',
}

export interface ProxyGatewaySettings {
  enabled: boolean
  listenAddress: string
  listenPort: number
  protocol: ProxyChannelProtocol
}

/** 通道出口里代表「本机直连」的保留节点 id：流量不经节点，直接从运行网关的这台机器出网 */
export const PROXY_DIRECT_NODE_ID = '__direct__'
export const PROXY_DIRECT_NODE_NAME = '本机直连'

/** 前置跳板链最大跳数（校验器与通道编辑弹窗共用） */
export const MAX_CHAIN_HOPS = 5

export interface ProxyChainHop {
  nodeId?: string
  groupId?: string
  filter?: string
  excludeFilter?: string
}

export interface ProxyChannel {
  id: string
  name: string
  enabled: boolean
  remark: string
  sortOrder: number
  accessMode: ProxyAccessMode
  username: string
  /** 仅鉴权后的管理端接口返回，用于查看与同步复制 */
  password?: string
  hasPassword?: boolean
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
  activeNodeId: string | null
  chainHops: ProxyChainHop[]
  probeUrl: string
  probeInterval: number
  createdAt?: Date | string
  updatedAt?: Date | string
}

export type ProxyNodeTestState = 'ok' | 'failed' | 'untested'

export interface ProxyChannelNodeStatus {
  nodeId: string
  nodeName: string
  latency?: number | null
  testStatus?: ProxyNodeTestState
  testError?: string | null
}

export interface ProxyChannelRuntimeStatus {
  channelId: string
  running: boolean
  nodeCount: number
  /** 当前可用的出口节点（用于手动切换与展示测速结果） */
  nodes: ProxyChannelNodeStatus[]
  /** 当前出口节点在 Mihomo 中的 tag */
  proxyTag: string
  activeNodeId: string | null
  activeNodeName: string | null
  activeLatency?: number | null
  activeTestStatus?: ProxyNodeTestState
  activeTestError?: string | null
  connections: number
  tcpConnections: number
  udpConnections: number
  /** 通道本次内核运行期累计上行/下行字节数 */
  upload: number
  download: number
  /** 通道实时上行/下行速率（字节/秒） */
  uploadSpeed: number
  downloadSpeed: number
  peakUploadSpeed: number
  peakUploadAt: string | null
  peakDownloadSpeed: number
  peakDownloadAt: string | null
  lastError?: string | null
}

export interface ProxyChannelHistoryMetrics {
  uploadSpeed: number
  downloadSpeed: number
  connections: number
}

export interface ProxyRuntimeHistoryPoint {
  at: string
  uploadSpeed: number
  downloadSpeed: number
  connections: number
  memory: number
  /** 按 channelId 稀疏记录该采样点有活动的通道指标 */
  channels?: Record<string, ProxyChannelHistoryMetrics>
}

export interface ProxyConnectionItem {
  id: string
  host: string
  destinationIP: string
  destinationPort: string
  network: string
  inboundType: string
  channelId: string | null
  channelName: string | null
  outboundName: string
  rule: string
  upload: number
  download: number
  start: string
}

export interface ProxyRuntimeStatus {
  installed: boolean
  version: string | null
  running: boolean
  gatewayEnabled: boolean
  channels: ProxyChannelRuntimeStatus[]
  buildErrors: Array<{ channelId: string; channelName: string; error: string }>
  /** 内核本次运行期累计总流量（字节） */
  uploadTotal: number
  downloadTotal: number
  /** 内核当前实时总速率（字节/秒） */
  uploadSpeed: number
  downloadSpeed: number
  /** 内核进程常驻内存占用（字节，RSS） */
  memory: number
  pid: number | null
  startedAt: string | null
  binaryPath: string | null
  tcpConnections: number
  udpConnections: number
  peakUploadSpeed: number
  peakUploadAt: string | null
  peakDownloadSpeed: number
  peakDownloadAt: string | null
  history: ProxyRuntimeHistoryPoint[]
  updatedAt: string | null
  lastError: string | null
}

export interface MihomoUpdateInfo {
  installed: boolean
  currentVersion: string | null
  latestVersion: string
  hasUpdate: boolean
  releaseUrl: string
  publishedAt: string | null
  assetName: string | null
  canAutoUpdate: boolean
  cannotUpdateReason: string | null
}

export interface ProxyProbeResult {
  ok: boolean
  latency: number | null
  status: number | null
  error: string | null
}

export interface ProxyEgressInfo extends ProxyProbeResult {
  ip: string | null
  country: string | null
  city: string | null
  isp: string | null
  source: string | null
}
