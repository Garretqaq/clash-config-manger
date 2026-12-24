import yaml from 'js-yaml'
import type { ProxyType } from './types'
import {
  dumpYamlSection,
  formatYamlParseError,
  isYamlPlainObject,
  unwrapSingleSectionKey,
} from './clash-yaml-utils'

export const NODE_TYPES: { value: ProxyType; label: string }[] = [
  { value: 'ss', label: 'Shadowsocks' },
  { value: 'ssr', label: 'ShadowsocksR' },
  { value: 'vmess', label: 'VMess' },
  { value: 'vless', label: 'VLESS' },
  { value: 'trojan', label: 'Trojan' },
  { value: 'socks5', label: 'SOCKS5' },
  { value: 'http', label: 'HTTP' },
  { value: 'hysteria', label: 'Hysteria' },
  { value: 'hysteria2', label: 'Hysteria2' },
  { value: 'anytls', label: 'AnyTLS' },
  { value: 'ssh', label: 'SSH' },
  { value: 'tuic', label: 'TUIC' },
  { value: 'trusttunnel', label: 'TrustTunnel' },
  { value: 'openvpn', label: 'OpenVPN' },
  { value: 'tailscale', label: 'Tailscale' },
  { value: 'gost-relay', label: 'GostRelay' },
]

export type NodeParamValueType = 'string' | 'number' | 'boolean' | 'string-array'

export interface NodeTypeParam {
  key: string
  label: string
  placeholder?: string
  valueType?: NodeParamValueType
}

// 各类型节点的额外配置字段
export const NODE_TYPE_PARAMS: Record<ProxyType, NodeTypeParam[]> = {
  ss: [
    { key: 'cipher', label: '加密方式', placeholder: 'aes-256-gcm' },
    { key: 'password', label: '密码', placeholder: '密码' },
  ],
  ssr: [
    { key: 'cipher', label: '加密方式', placeholder: 'aes-256-cfb' },
    { key: 'password', label: '密码', placeholder: '密码' },
    { key: 'protocol', label: '协议', placeholder: 'origin' },
    { key: 'obfs', label: '混淆', placeholder: 'plain' },
  ],
  vmess: [
    { key: 'uuid', label: 'UUID', placeholder: '7d1511d1-397f-4ffa-99a2-022a7cf20b83' },
    { key: 'alterId', label: 'Alter ID', placeholder: '0', valueType: 'number' },
    { key: 'cipher', label: '加密方式', placeholder: 'auto' },
    { key: 'network', label: '传输方式', placeholder: 'ws' },
    { key: 'servername', label: 'SNI/Host', placeholder: 'www.bing.com' },
    { key: 'ws-path', label: 'WebSocket 路径', placeholder: '/' },
    { key: 'tls', label: 'TLS', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'udp', label: 'UDP', placeholder: 'true/false', valueType: 'boolean' },
  ],
  vless: [
    { key: 'uuid', label: 'UUID', placeholder: '7d1511d1-397f-4ffa-99a2-022a7cf20b83' },
    { key: 'network', label: '传输方式', placeholder: 'ws' },
    { key: 'servername', label: 'SNI/Host', placeholder: 'www.bing.com' },
    { key: 'ws-path', label: 'WebSocket 路径', placeholder: '/' },
    { key: 'tls', label: 'TLS', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'flow', label: 'Flow', placeholder: 'xtls-rprx-vision' },
  ],
  trojan: [
    { key: 'password', label: '密码', placeholder: '密码' },
    { key: 'sni', label: 'SNI', placeholder: 'www.bing.com' },
    { key: 'network', label: '传输方式', placeholder: 'ws' },
    { key: 'ws-path', label: 'WebSocket 路径', placeholder: '/' },
    { key: 'tls', label: 'TLS', placeholder: 'true/false', valueType: 'boolean' },
  ],
  socks5: [
    { key: 'username', label: '用户名', placeholder: '用户名（可选）' },
    { key: 'password', label: '密码', placeholder: '密码（可选）' },
    { key: 'udp', label: 'UDP', placeholder: 'true/false', valueType: 'boolean' },
  ],
  http: [
    { key: 'username', label: '用户名', placeholder: '用户名（可选）' },
    { key: 'password', label: '密码', placeholder: '密码（可选）' },
  ],
  hysteria: [
    { key: 'auth', label: '认证字符串', placeholder: '认证字符串' },
    { key: 'upmbps', label: '上传带宽 (Mbps)', placeholder: '100', valueType: 'number' },
    { key: 'downmbps', label: '下载带宽 (Mbps)', placeholder: '100', valueType: 'number' },
    { key: 'sni', label: 'SNI', placeholder: 'www.bing.com' },
    { key: 'alpn', label: 'ALPN', placeholder: 'h3', valueType: 'string-array' },
  ],
  hysteria2: [
    { key: 'password', label: '密码', placeholder: '密码' },
    { key: 'upmbps', label: '上传带宽 (Mbps)', placeholder: '100', valueType: 'number' },
    { key: 'downmbps', label: '下载带宽 (Mbps)', placeholder: '100', valueType: 'number' },
    { key: 'sni', label: 'SNI', placeholder: 'www.bing.com' },
  ],
  anytls: [
    { key: 'password', label: '密码', placeholder: '密码' },
    { key: 'client-fingerprint', label: '客户端指纹', placeholder: 'chrome' },
    { key: 'sni', label: 'SNI', placeholder: 'www.bing.com' },
    { key: 'udp', label: 'UDP', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'skip-cert-verify', label: '跳过证书验证', placeholder: 'true/false', valueType: 'boolean' },
    {
      key: 'idle-session-check-interval',
      label: '空闲检查间隔(秒)',
      placeholder: '30',
      valueType: 'number',
    },
    {
      key: 'idle-session-timeout',
      label: '空闲超时(秒)',
      placeholder: '30',
      valueType: 'number',
    },
  ],
  ssh: [
    { key: 'username', label: '用户名', placeholder: 'root' },
    { key: 'password', label: '密码', placeholder: '密码（可选）' },
    { key: 'private-key', label: '私钥', placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----' },
    { key: 'private-key-passphrase', label: '私钥口令', placeholder: '口令（可选）' },
    { key: 'host-key', label: 'Host Key', placeholder: '可选' },
    {
      key: 'host-key-algorithms',
      label: 'Host Key 算法',
      placeholder: 'ssh-ed25519',
      valueType: 'string-array',
    },
  ],
  tuic: [
    { key: 'uuid', label: 'UUID', placeholder: 'UUID' },
    { key: 'password', label: '密码', placeholder: '密码' },
    { key: 'sni', label: 'SNI', placeholder: 'www.bing.com' },
    { key: 'alpn', label: 'ALPN', placeholder: 'h3', valueType: 'string-array' },
    { key: 'congestion-controller', label: '拥塞控制', placeholder: 'bbr' },
    { key: 'udp-relay-mode', label: 'UDP 中继模式', placeholder: 'native' },
    { key: 'skip-cert-verify', label: '跳过证书验证', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'disable-sni', label: '禁用 SNI', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'reduce-rtt', label: 'Reduce RTT', placeholder: 'true/false', valueType: 'boolean' },
  ],
  trusttunnel: [
    { key: 'username', label: '用户名', placeholder: '用户名' },
    { key: 'password', label: '密码', placeholder: '密码' },
    { key: 'sni', label: 'SNI', placeholder: 'www.bing.com' },
    { key: 'udp', label: 'UDP', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'client-fingerprint', label: '客户端指纹', placeholder: 'chrome' },
    { key: 'alpn', label: 'ALPN', placeholder: 'h2', valueType: 'string-array' },
  ],
  openvpn: [
    { key: 'username', label: '用户名', placeholder: '用户名' },
    { key: 'password', label: '密码', placeholder: '密码' },
    { key: 'ca', label: 'CA 证书', placeholder: '-----BEGIN CERTIFICATE-----' },
    { key: 'proto', label: '协议', placeholder: 'udp / tcp' },
    { key: 'cipher', label: '加密方式', placeholder: 'AES-128-GCM' },
  ],
  tailscale: [
    { key: 'auth-key', label: 'Auth Key', placeholder: 'tskey-auth-xxxx' },
    { key: 'hostname', label: '主机名', placeholder: 'mihomo' },
    { key: 'control-url', label: '控制服务器', placeholder: 'https://controlplane.tailscale.com' },
    { key: 'ephemeral', label: '临时节点', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'udp', label: 'UDP', placeholder: 'true/false', valueType: 'boolean' },
  ],
  'gost-relay': [
    { key: 'username', label: '用户名', placeholder: '用户名' },
    { key: 'password', label: '密码', placeholder: '密码' },
    { key: 'tls', label: 'TLS', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'sni', label: 'SNI', placeholder: 'www.bing.com' },
    { key: 'mux', label: '多路复用', placeholder: 'true/false', valueType: 'boolean' },
    { key: 'udp', label: 'UDP', placeholder: 'true/false', valueType: 'boolean' },
  ],
}

export const CORE_NODE_KEYS = new Set(['name', 'type', 'server', 'port'])

export interface NodeYamlDraft {
  name: string
  type: string
  server: string
  port: string
  config: Record<string, unknown>
}

export const EMPTY_NODE_YAML_DRAFT: NodeYamlDraft = {
  name: '',
  type: 'vmess',
  server: '',
  port: '',
  config: {},
}

export function getNodeTypeParams(type: string): NodeTypeParam[] {
  return NODE_TYPE_PARAMS[type as ProxyType] ?? []
}

function cleanNodeConfig(config: Record<string, unknown>): Record<string, unknown> {
  const cleaned: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(config)) {
    if (CORE_NODE_KEYS.has(key) || value === undefined || value === null) continue
    cleaned[key] = value
  }
  return cleaned
}

/**
 * 将节点表单草稿序列化为标准 Clash 单项节点列表 YAML 文本
 */
export function serializeNodeYaml(draft: NodeYamlDraft): string {
  const isTailscale = draft.type === 'tailscale'
  const trimmedPort = draft.port.trim()
  const obj: Record<string, unknown> = {
    name: draft.name,
    type: draft.type,
  }

  if (!isTailscale || draft.server.trim()) {
    obj.server = draft.server
  }

  if (!isTailscale || (trimmedPort && trimmedPort !== '0')) {
    obj.port = /^\d+$/.test(trimmedPort) ? Number(trimmedPort) : draft.port
  }

  const cleanedConfig = cleanNodeConfig(draft.config)
  for (const [key, value] of Object.entries(cleanedConfig)) {
    obj[key] = value
  }

  return dumpYamlSection([obj])
}

/**
 * 解析单个节点 YAML 文本（支持单项数组、映射对象或 `proxies:` 顶层键包装）
 */
export function parseNodeYaml(
  text: string
): { ok: true; value: NodeYamlDraft; warnings?: string[] } | { ok: false; error: string } {
  if (!text.trim()) {
    return { ok: false, error: '节点 YAML 不能为空' }
  }

  let doc: unknown
  try {
    doc = yaml.load(text)
  } catch (error) {
    return { ok: false, error: formatYamlParseError(error) }
  }

  if (doc === undefined || doc === null) {
    return { ok: false, error: '节点 YAML 不能为空' }
  }

  const { unwrapped, value: unwrappedDoc } = unwrapSingleSectionKey(doc, 'proxies')
  if (unwrapped && (unwrappedDoc === undefined || unwrappedDoc === null)) {
    return { ok: false, error: '节点 YAML 不能为空' }
  }

  let target: unknown = unwrappedDoc
  if (Array.isArray(unwrappedDoc)) {
    if (unwrappedDoc.length === 0) {
      return { ok: false, error: '节点 YAML 不能为空' }
    }
    if (unwrappedDoc.length > 1) {
      return {
        ok: false,
        error: '当前仅支持编辑单个节点（检测到多个节点，如需批量导入请使用「批量导入」）',
      }
    }
    target = unwrappedDoc[0]
  }

  if (!isYamlPlainObject(target)) {
    return { ok: false, error: '节点 YAML 必须是映射对象或单项节点数组' }
  }

  if (typeof target.type !== 'string' || !target.type.trim()) {
    return { ok: false, error: '节点类型（type）不能为空且必须是字符串' }
  }
  const type = target.type.trim()
  const isTailscale = type === 'tailscale'

  let name = ''
  if (target.name !== undefined && target.name !== null) {
    if (typeof target.name === 'string' || typeof target.name === 'number') {
      name = String(target.name)
    } else {
      return { ok: false, error: '节点名称（name）必须是字符串' }
    }
  }

  let server = ''
  if (target.server !== undefined && target.server !== null) {
    if (typeof target.server === 'string' || typeof target.server === 'number') {
      server = String(target.server)
    } else {
      return { ok: false, error: '服务器地址（server）必须是字符串' }
    }
  }

  let port = ''
  if (target.port !== undefined && target.port !== null) {
    if (typeof target.port === 'number') {
      if (!Number.isInteger(target.port)) {
        return {
          ok: false,
          error: isTailscale ? '端口号必须是 0-65535 之间的整数' : '端口号必须是 1-65535 之间的整数',
        }
      }
      if (isTailscale) {
        if (target.port < 0 || target.port > 65535) {
          return { ok: false, error: '端口号必须是 0-65535 之间的整数' }
        }
        port = target.port === 0 ? '' : String(target.port)
      } else {
        if (target.port < 1 || target.port > 65535) {
          return { ok: false, error: '端口号必须是 1-65535 之间的整数' }
        }
        port = String(target.port)
      }
    } else if (typeof target.port === 'string') {
      const trimmedPort = target.port.trim()
      if (trimmedPort !== '') {
        if (!/^\d+$/.test(trimmedPort)) {
          return {
            ok: false,
            error: isTailscale ? '端口号必须是 0-65535 之间的整数' : '端口号必须是 1-65535 之间的整数',
          }
        }
        const parsedPort = Number(trimmedPort)
        if (isTailscale) {
          if (parsedPort < 0 || parsedPort > 65535) {
            return { ok: false, error: '端口号必须是 0-65535 之间的整数' }
          }
          port = parsedPort === 0 ? '' : String(parsedPort)
        } else {
          if (parsedPort < 1 || parsedPort > 65535) {
            return { ok: false, error: '端口号必须是 1-65535 之间的整数' }
          }
          port = String(parsedPort)
        }
      }
    } else {
      return {
        ok: false,
        error: isTailscale ? '端口号必须是 0-65535 之间的整数' : '端口号必须是 1-65535 之间的整数',
      }
    }
  }

  const config = cleanNodeConfig(target)

  const warnings: string[] = []
  if (!name.trim()) {
    warnings.push('节点名称（name）为空，保存前请补充')
  }
  if (!isTailscale && !server.trim()) {
    warnings.push('服务器地址（server）为空，保存前请补充')
  }
  if (!isTailscale && !port.trim()) {
    warnings.push('端口号（port）为空，保存前请补充')
  }

  return {
    ok: true,
    value: {
      name,
      type,
      server,
      port,
      config,
    },
    ...(warnings.length > 0 ? { warnings } : {}),
  }
}

/**
 * 提交前严格校验（与 POST/PUT /api/nodes 规则对齐）
 */
export function validateNodeDraft(draft: NodeYamlDraft):
  | {
      ok: true
      normalized: {
        name: string
        type: string
        server: string
        port: number
        config: Record<string, unknown>
      }
    }
  | { ok: false; title: string; description?: string } {
  const trimmedType = draft.type.trim()
  if (!trimmedType) {
    return { ok: false, title: '请填写节点类型' }
  }

  const isTailscale = trimmedType === 'tailscale'
  const trimmedName = draft.name.trim()
  const trimmedServer = draft.server.trim()
  const trimmedPort = draft.port.trim()

  if (!trimmedName || (!isTailscale && (!trimmedServer || !trimmedPort))) {
    return { ok: false, title: '请填写完整信息' }
  }

  const port = /^\d+$/.test(trimmedPort) ? Number(trimmedPort) : NaN
  if (!isTailscale && (Number.isNaN(port) || port <= 0 || port > 65535)) {
    return {
      ok: false,
      title: '端口号无效',
      description: '请输入 1-65535 之间的端口号',
    }
  }
  if (isTailscale && trimmedPort && (Number.isNaN(port) || port < 0 || port > 65535)) {
    return {
      ok: false,
      title: '端口号无效',
      description: '请输入 0-65535 之间的端口号',
    }
  }

  return {
    ok: true,
    normalized: {
      name: trimmedName,
      type: trimmedType,
      server: trimmedServer,
      port: Number.isNaN(port) ? 0 : port,
      config: cleanNodeConfig(draft.config),
    },
  }
}

/**
 * 将节点 config 中的字段值格式化为可视化输入框字符串
 */
export function formatNodeParamValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (Array.isArray(value)) {
    const allPrimitive = value.every(
      (item) => typeof item === 'string' || typeof item === 'number' || typeof item === 'boolean'
    )
    return allPrimitive ? value.map(String).join(', ') : JSON.stringify(value)
  }
  if (typeof value === 'object') {
    return JSON.stringify(value)
  }
  return String(value)
}

/**
 * 将可视化输入框文本解析回节点 config 字段值；返回 undefined 表示删除该键
 */
export function parseNodeParamInput(
  raw: string,
  valueType: NodeParamValueType | undefined,
  previousValue: unknown
): unknown {
  if (raw === '' || !raw.trim()) {
    return undefined
  }

  if (valueType === 'string-array' || Array.isArray(previousValue)) {
    const items = raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    return items.length > 0 ? items : undefined
  }

  const trimmed = raw.trim()
  if (valueType === 'number' || typeof previousValue === 'number') {
    return /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : raw
  }

  if (valueType === 'boolean' || typeof previousValue === 'boolean') {
    const lower = trimmed.toLowerCase()
    if (lower === 'true') return true
    if (lower === 'false') return false
    return raw
  }

  return raw
}

/**
 * 获取 config 中未被当前协议可视化表单覆盖的透传键
 */
export function getPassthroughConfigKeys(
  type: string,
  config: Record<string, unknown>
): string[] {
  const knownKeys = new Set(getNodeTypeParams(type).map((param) => param.key))
  return Object.keys(config).filter(
    (key) =>
      !CORE_NODE_KEYS.has(key) &&
      !knownKeys.has(key) &&
      config[key] !== undefined &&
      config[key] !== null
  )
}
