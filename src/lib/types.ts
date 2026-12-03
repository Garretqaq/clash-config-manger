export type ProxyType = 'ss' | 'ssr' | 'vmess' | 'vless' | 'trojan' | 'socks5' | 'http' | 'hysteria' | 'hysteria2' | 'anytls' | 'trusttunnel' | 'openvpn' | 'tailscale' | 'gost-relay'

export type NodeTestStatus = 'connected' | 'failed' | 'unsupported'
export type NodeTestMethod = 'tcp' | 'tls' | 'quic' | 'unsupported'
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
  enabled: boolean
  providerToken?: string | null
  proxyMode?: 'direct' | 'relay' | string
  interval?: number
  namePrefix?: string
  filter?: string
  excludeFilter?: string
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

export interface Config {
  id: string
  name: string
  templateId: string
  nodeMapping: Record<string, NodeMappingItem[]>  // 支持混合节点ID和分组引用
  ruleProviderIds: string[]  // 引用规则集库的 ID（有序）
  content: string
  createdAt: Date
  updatedAt: Date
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
  createdAt: string
}
