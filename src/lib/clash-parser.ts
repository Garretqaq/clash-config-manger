import yaml from 'js-yaml'
import type { ClashConfig, ClashProxyConfig } from './types'
import {
  isRetryableNetworkError,
  safeFetchResponse,
  UpstreamHttpError,
} from './network-guard'
import type { ProxyTarget } from './proxy-agent'
import { DEFAULT_SUBSCRIPTION_UA } from './clash-proxy-providers'

// 可回退的 Clash 客户端 UA：部分服务商按 UA 白名单放行，
// 被判定为「不支持的客户端」（4xx）时换下一个重试
const SUBSCRIPTION_UA_FALLBACKS = ['mihomo/v1.18.0', 'Clash/v1.19.0', 'ClashForWindows/0.20.39']

// 「上游明确拒绝该客户端」的状态码，换下一个 UA 重试
const UA_RETRY_STATUSES = new Set([401, 403, 406, 451])

// 网络类错误（ECONNRESET 等）多为瞬时或链路抖动，同一 UA 重试的次数
const NETWORK_RETRY_ATTEMPTS = 2

// 一次就解析出多于这个数量的节点，认为上游正常下发，无需再试其它 UA
const MIN_ACCEPTABLE_PROXIES = 1

// 支持的 URL 协议（大小写不敏感）
const SUPPORTED_URI_REGEX = /^(trojan|vless|vmess|ss|ssr|hysteria2|hy2|hysteria|socks5|socks|anytls|tuic|ssh|https?):\/\//i

// 无前缀快捷 SOCKS5：host:port:username:password 或 [ipv6]:port:username:password
const QUICK_SOCKS_REGEX = /^(?:\[[^\]\s]+\]|[^\s:[\]/]+):\d{1,5}:[^\s:]+:.+$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export class ClashParser {
  /**
   * 安全 URL 解码：遇到非法 % 序列不抛出 URIError，仅解码合法转义片段
   */
  private static safeDecodeURIComponent(value: string): string {
    try {
      return decodeURIComponent(value)
    } catch {
      return value.replace(/%[0-9A-Fa-f]{2}/g, (match) => {
        try {
          return decodeURIComponent(match)
        } catch {
          return match
        }
      })
    }
  }

  /**
   * Base64 解码（支持 URL-safe -/_ 与无填充），返回 UTF-8 字符串
   */
  private static decodeBase64(input: string): string | null {
    try {
      const compact = input.replace(/\s+/g, '')
      if (!compact || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(compact)) {
        return null
      }
      const standard = compact.replace(/-/g, '+').replace(/_/g, '/')
      const padLen = (4 - (standard.length % 4)) % 4
      const padded = standard + '='.repeat(padLen)

      if (typeof Buffer !== 'undefined') {
        return Buffer.from(padded, 'base64').toString('utf8')
      }
      const binary = atob(padded)
      const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))
      return new TextDecoder().decode(bytes)
    } catch {
      return null
    }
  }

  /**
   * 解析 host:port 或 [ipv6]:port
   */
  private static parseHostPort(hostPort: string): { server: string; port: number } {
    const trimmed = hostPort.replace(/\/+$/, '').trim()
    if (!trimmed) return { server: '', port: 0 }

    if (trimmed.startsWith('[')) {
      const closeIdx = trimmed.indexOf(']')
      if (closeIdx === -1) return { server: '', port: 0 }
      const server = trimmed.slice(1, closeIdx).trim()
      const rest = trimmed.slice(closeIdx + 1)
      if (rest.startsWith(':')) {
        const portNum = Number(rest.slice(1))
        return { server, port: Number.isInteger(portNum) ? portNum : 0 }
      }
      return { server, port: 0 }
    }

    const firstColon = trimmed.indexOf(':')
    const lastColon = trimmed.lastIndexOf(':')
    if (firstColon === -1) {
      return { server: trimmed, port: 0 }
    }
    // 裸 IPv6 未包方括号时存在多个冒号，避免错误拆分
    if (firstColon !== lastColon) {
      return { server: trimmed, port: 0 }
    }
    const server = trimmed.slice(0, lastColon).trim()
    const portStr = trimmed.slice(lastColon + 1).trim()
    const portNum = /^\d+$/.test(portStr) ? Number(portStr) : 0
    return { server, port: Number.isInteger(portNum) ? portNum : 0 }
  }

  private static parseQueryString(queryString: string): Record<string, string> {
    const params: Record<string, string> = {}
    if (!queryString) return params

    for (const pair of queryString.split('&')) {
      if (!pair) continue
      const eqIdx = pair.indexOf('=')
      if (eqIdx === -1) {
        const key = this.safeDecodeURIComponent(pair).trim()
        if (key) params[key] = ''
      } else {
        const key = this.safeDecodeURIComponent(pair.slice(0, eqIdx)).trim()
        const value = this.safeDecodeURIComponent(pair.slice(eqIdx + 1))
        if (key) params[key] = value
      }
    }
    return params
  }

  /**
   * 从 URL 获取并解析 Clash 配置及上游元数据头（安全拉取：防 SSRF、超时、字节上限）
   *
   * 固定使用 Clash 客户端 UA（可用环境变量 SUBSCRIPTION_USER_AGENT 覆盖），
   * 否则上游只会返回给通用客户端的 base64 订阅。
   *
   * options.proxy 为订阅级覆盖：null 强制直连，undefined 用全局代理配置。
   */
  static async fetchFromUrlWithMeta(
    url: string,
    options: { proxy?: ProxyTarget | null } = {}
  ): Promise<{
    config: ClashConfig
    subscriptionUserinfo?: string
    profileUpdateInterval?: string
  }> {
    const overrideUa = process.env.SUBSCRIPTION_USER_AGENT?.trim()
    const candidates = overrideUa ? [overrideUa] : [DEFAULT_SUBSCRIPTION_UA, ...SUBSCRIPTION_UA_FALLBACKS]

    const targetHost = (() => {
      try {
        return new URL(url).host
      } catch {
        return url
      }
    })()
    const egress = options.proxy
      ? `${options.proxy.type}://${options.proxy.host}:${options.proxy.port}`
      : '直连'
    console.log(`[订阅拉取] 目标=${targetHost} 出口=${egress}`)

    let lastError: unknown
    let best: {
      config: ClashConfig
      subscriptionUserinfo?: string
      profileUpdateInterval?: string
      count: number
    } | null = null

    for (const userAgent of candidates) {
      for (let attempt = 1; attempt <= NETWORK_RETRY_ATTEMPTS; attempt++) {
        try {
          const { text, headers } = await safeFetchResponse(url, {
            timeoutMs: 15000,
            maxBytes: 10 * 1024 * 1024,
            maxRedirects: 5,
            proxy: options.proxy,
            headers: {
              'User-Agent': userAgent,
              Accept: '*/*',
            },
          })
          const config = this.parseContent(text)
          const count = this.extractProxies(config).length
          console.log(`[订阅拉取] UA=${userAgent} 成功，${text.length} 字节，${count} 个节点（出口=${egress}）`)

          const result = {
            config,
            subscriptionUserinfo: headers['subscription-userinfo'],
            profileUpdateInterval: headers['profile-update-interval'],
            count,
          }
          if (!best || count > best.count) best = result
          if (count > MIN_ACCEPTABLE_PROXIES) return result

          // 机场可能按 UA 降级下发（例如只给 1 条备用线路），换下一个 UA 试试
          console.warn(
            `[订阅拉取] UA=${userAgent} 只解析出 ${count} 个节点，尝试下一个 UA`
          )
          break
        } catch (err) {
          lastError = err
          const message = err instanceof Error ? err.message : String(err)

          if (isRetryableNetworkError(err) && attempt < NETWORK_RETRY_ATTEMPTS) {
            console.warn(
              `[订阅拉取] UA=${userAgent} 第 ${attempt} 次失败: ${message}，重试`
            )
            continue
          }

          console.warn(`[订阅拉取] UA=${userAgent} 失败: ${message}（目标=${targetHost} 出口=${egress}）`)
          if (err instanceof UpstreamHttpError && UA_RETRY_STATUSES.has(err.status)) {
            break
          }
          // 网络层错误与 UA 无关：重试一次仍失败就结束，不再按 UA 重打 4 遍
          if (isRetryableNetworkError(err)) {
            throw new Error(`${message}（目标=${targetHost} 出口=${egress}，请检查容器/服务器的出网与代理是否可用）`)
          }
          throw err
        }
      }
    }

    if (best) {
      console.warn(`[订阅拉取] 所有 UA 均未拿到完整的节点列表，采用最好的结果（${best.count} 个节点）`)
      return best
    }
        throw lastError
  }

  /**
   * 从 URL 获取并解析 Clash 配置
   */
  static async fetchFromUrl(
    url: string,
    options: { proxy?: ProxyTarget | null } = {}
  ): Promise<ClashConfig> {
    const { config } = await this.fetchFromUrlWithMeta(url, options)
    return config
  }

  /**
   * 解析内容（自动检测 Base64 订阅 / URL 列表 / YAML 格式）
   */
  static parseContent(content: string): ClashConfig {
    return this.parseContentInternal(content, true)
  }

  private static parseContentInternal(content: string, allowBase64: boolean): ClashConfig {
    const trimmed = content.trim()
    if (!trimmed) return {}

    // 1. Base64 订阅自动识别与解码
    if (allowBase64 && !trimmed.includes(':') && /^[A-Za-z0-9+/_-\s]+={0,2}$/.test(trimmed)) {
      const decoded = this.decodeBase64(trimmed)
      if (decoded && !/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(decoded)) {
        const decodedLines = decoded
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && !l.startsWith('#'))
        const hasUri = decodedLines.some((l) => SUPPORTED_URI_REGEX.test(l))
        if (hasUri) {
          return this.parseContentInternal(decoded, false)
        }
        try {
          const yamlObj = yaml.load(decoded)
          if (isPlainObject(yamlObj)) {
            return yamlObj as ClashConfig
          }
        } catch {
          // 非 YAML，继续后续判断
        }
      }
    }

    // 2. 区分 URL 列表与 YAML：避免 YAML 中出现单行裸 URL 误判整份 YAML
    const nonEmptyLines = trimmed
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'))

    if (nonEmptyLines.length > 0 && nonEmptyLines.every((line) => QUICK_SOCKS_REGEX.test(line))) {
      return { proxies: this.parseQuickSocksLines(nonEmptyLines) }
    }

    if (
      nonEmptyLines.length > 0 &&
      nonEmptyLines.every((line) => SUPPORTED_URI_REGEX.test(line))
    ) {
      return { proxies: this.parseUrlLines(nonEmptyLines) }
    }

    // 尝试按 YAML 对象解析
    let yamlParsed: unknown
    let yamlError: unknown = null
    try {
      yamlParsed = yaml.load(trimmed)
    } catch (err) {
      yamlError = err
    }

    if (!yamlError && isPlainObject(yamlParsed)) {
      return yamlParsed as ClashConfig
    }

    // 若非合法 YAML 配置对象且包含代理 URI 行，按 URL / 快捷 SOCKS5 混合列表兜底解析
    if (nonEmptyLines.some((line) => SUPPORTED_URI_REGEX.test(line))) {
      const proxies: ClashProxyConfig[] = []
      for (const line of nonEmptyLines) {
        const proxy = SUPPORTED_URI_REGEX.test(line)
          ? this.parseUrl(line)
          : this.parseQuickSocksLine(line)
        if (proxy) proxies.push(proxy)
      }
      return { proxies }
    }

    // 纯无前缀快捷 SOCKS5 列表
    if (nonEmptyLines.some((line) => QUICK_SOCKS_REGEX.test(line))) {
      return { proxies: this.parseQuickSocksLines(nonEmptyLines) }
    }

    // 否则按 YAML 解析抛出明确错误
    return this.parseYaml(content)
  }

  /**
   * 解析 YAML 内容
   */
  static parseYaml(content: string): ClashConfig {
    try {
      const parsed = yaml.load(content)
      if (parsed === undefined || parsed === null) {
        return {}
      }
      if (!isPlainObject(parsed)) {
        throw new Error('YAML 根节点必须是配置对象')
      }
      return parsed as ClashConfig
    } catch (error) {
      throw new Error(`解析 YAML 失败: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * 解析 URL 格式的行
   */
  static parseUrlLines(lines: string[]): ClashProxyConfig[] {
    const proxies: ClashProxyConfig[] = []

    for (const line of lines) {
      const trimmed = line.trim()
      if (!trimmed || trimmed.startsWith('#')) continue

      try {
        const proxy = this.parseUrl(trimmed)
        if (proxy) {
          proxies.push(proxy)
        }
      } catch {
        console.warn(`解析节点失败: ${trimmed.slice(0, 50)}...`)
      }
    }

    return proxies
  }

  /**
   * 解析无前缀快捷 SOCKS5 行：host:port:username:password（IPv6 需写 [addr]）
   */
  static parseQuickSocksLine(line: string): ClashProxyConfig | null {
    const trimmed = line.trim()
    let server = ''
    let rest = ''

    if (trimmed.startsWith('[')) {
      const closeIdx = trimmed.indexOf(']')
      if (closeIdx === -1) return null
      server = trimmed.slice(1, closeIdx).trim()
      rest = trimmed.slice(closeIdx + 1)
      if (!rest.startsWith(':')) return null
      rest = rest.slice(1)
    } else {
      const firstColon = trimmed.indexOf(':')
      if (firstColon === -1) return null
      server = trimmed.slice(0, firstColon).trim()
      rest = trimmed.slice(firstColon + 1)
    }

    const parts = rest.split(':')
    if (parts.length < 3 || !server) return null
    const portNum = Number(parts[0])
    const username = parts[1]
    const password = parts.slice(2).join(':')
    if (!/^\d+$/.test(parts[0]) || !Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
      return null
    }
    if (!username) return null

    return {
      name: `socks5-${server}`,
      type: 'socks5',
      server,
      port: portNum,
      username: this.safeDecodeURIComponent(username),
      password: this.safeDecodeURIComponent(password),
    }
  }

  static parseQuickSocksLines(lines: string[]): ClashProxyConfig[] {
    const proxies: ClashProxyConfig[] = []
    for (const line of lines) {
      const proxy = this.parseQuickSocksLine(line)
      if (proxy) proxies.push(proxy)
    }
    return proxies
  }

  /**
   * 解析单个 URL
   */
  static parseUrl(url: string): ClashProxyConfig | null {
    const trimmedUrl = url.trim()
    const protocolMatch = trimmedUrl.match(SUPPORTED_URI_REGEX)
    if (!protocolMatch) return null

    const rawScheme = protocolMatch[1].toLowerCase()
    const isHttps = rawScheme === 'https'
    const protocol =
      rawScheme === 'hy2'
        ? 'hysteria2'
        : rawScheme === 'socks'
          ? 'socks5'
          : isHttps
            ? 'http'
            : rawScheme

    const hashIndex = trimmedUrl.indexOf('#')
    const fragmentName =
      hashIndex !== -1 ? this.safeDecodeURIComponent(trimmedUrl.slice(hashIndex + 1)).trim() : ''
    const withoutHash = hashIndex !== -1 ? trimmedUrl.slice(0, hashIndex) : trimmedUrl
    const afterScheme = withoutHash.slice(protocolMatch[0].length)

    // 1. 特殊格式：vmess://<base64-json>
    if (protocol === 'vmess' && !afterScheme.includes('@')) {
      return this.parseVmessBase64(afterScheme, fragmentName)
    }

    // 2. 特殊格式：ssr://<base64>
    if (protocol === 'ssr' && !afterScheme.includes('@')) {
      return this.parseSsrBase64(afterScheme, fragmentName)
    }

    // 3. 特殊格式：旧版 ss://<base64(method:password@server:port)>
    if (protocol === 'ss' && !afterScheme.includes('@')) {
      return this.parseLegacySS(afterScheme, fragmentName)
    }

    // 4. 通用 URI：[userinfo@]hostPort[?query]
    const queryIndex = afterScheme.indexOf('?')
    const authority = queryIndex !== -1 ? afterScheme.slice(0, queryIndex) : afterScheme
    const queryString = queryIndex !== -1 ? afterScheme.slice(queryIndex + 1) : ''

    const atIndex = authority.lastIndexOf('@')
    let userInfo = ''
    let hostPort = authority
    if (atIndex !== -1) {
      userInfo = authority.slice(0, atIndex)
      hostPort = authority.slice(atIndex + 1)
    } else if (protocol !== 'socks5' && protocol !== 'http' && protocol !== 'ssh') {
      // 除 socks5/http/ssh 外均需要认证信息（避免把纯网页链接误当代理节点）
      return null
    }

    const { server, port } = this.parseHostPort(hostPort)
    const params = this.parseQueryString(queryString)
    const name = fragmentName || (server ? `${protocol}-${server}` : `${protocol}-节点`)

    const baseConfig: ClashProxyConfig = {
      name,
      type: protocol,
      server,
      port,
    }

    switch (protocol) {
      case 'trojan':
      case 'hysteria2':
        return {
          ...baseConfig,
          password: this.safeDecodeURIComponent(userInfo),
          ...this.buildTrojanParams(params),
        }

      case 'vless':
        return {
          ...baseConfig,
          uuid: this.safeDecodeURIComponent(userInfo),
          ...this.buildVlessParams(params),
        }

      case 'vmess':
        return {
          ...baseConfig,
          uuid: this.safeDecodeURIComponent(userInfo),
          ...this.buildVmessParams(params),
        }

      case 'ss':
        return {
          ...baseConfig,
          ...this.parseSSUserInfo(userInfo),
          ...this.buildSSParams(params),
        }

      case 'ssr':
        return {
          ...baseConfig,
          ...this.parseSSRUserInfo(userInfo),
          ...this.buildSSRParams(params),
        }

      case 'socks5':
      case 'http':
        return {
          ...baseConfig,
          ...this.buildSocks5HttpParams(userInfo, params, isHttps),
        }

      case 'hysteria':
        return {
          ...baseConfig,
          auth: this.safeDecodeURIComponent(userInfo),
          ...this.buildHysteriaParams(params),
        }

      case 'anytls':
        return {
          ...baseConfig,
          port: port || 443,
          password: this.safeDecodeURIComponent(userInfo),
          ...this.buildAnytlsParams(params),
        }

      case 'tuic':
        return {
          ...baseConfig,
          ...this.buildTuicParams(userInfo, params),
        }

      case 'ssh':
        return {
          ...baseConfig,
          port: port || 22,
          ...this.buildSshParams(userInfo, params),
        }

      default:
        return baseConfig
    }
  }

  /**
   * 解析标准 V2RayN vmess://<base64-json>
   */
  private static parseVmessBase64(body: string, fallbackName: string): ClashProxyConfig | null {
    const decoded = this.decodeBase64(body.replace(/\/+$/, ''))
    if (!decoded) return null

    let raw: unknown
    try {
      raw = JSON.parse(decoded)
    } catch {
      return null
    }
    if (!isPlainObject(raw)) return null

    const server = String(raw.add ?? '').trim()
    const portNum = Number(raw.port)
    const port = Number.isInteger(portNum) ? portNum : 0
    const uuid = String(raw.id ?? '').trim()
    const name = String(raw.ps ?? '').trim() || fallbackName || `vmess-${server}`
    const aidNum = parseInt(String(raw.aid ?? '0'), 10)
    const alterId = Number.isNaN(aidNum) ? 0 : aidNum

    const result: ClashProxyConfig = {
      name,
      type: 'vmess',
      server,
      port,
      uuid,
      alterId,
      cipher: String(raw.scy || raw.cipher || 'auto'),
    }

    if (raw.tls === 'tls' || raw.tls === true) {
      result['tls'] = true
    }
    const sni = String(raw.sni || raw.host || '').trim()
    if (sni && result['tls']) {
      result['servername'] = sni
    }
    if (raw.allowInsecure === true || raw.allowInsecure === 1 || raw.allowInsecure === '1') {
      result['skip-cert-verify'] = true
    }
    if (raw.fp) {
      result['client-fingerprint'] = String(raw.fp)
    }
    if (raw.alpn) {
      const alpn = String(raw.alpn).split(',').map((s) => s.trim()).filter(Boolean)
      if (alpn.length > 0) result['alpn'] = alpn
    }

    const netType = String(raw.net || '').trim()
    if (netType && netType !== 'tcp') {
      result['network'] = netType
    }

    const path = String(raw.path ?? '').trim()
    const host = String(raw.host ?? '').trim()
    if (netType === 'ws' && (path || host)) {
      const wsOpts: Record<string, unknown> = {}
      if (path) wsOpts.path = path
      if (host) wsOpts.headers = { Host: host }
      result['ws-opts'] = wsOpts
    } else if (netType === 'grpc' && path) {
      result['grpc-opts'] = { 'grpc-service-name': path }
    } else if (netType === 'h2' && (path || host)) {
      const h2Opts: Record<string, unknown> = {}
      if (path) h2Opts.path = path
      if (host) h2Opts.host = host.split(',').map((s) => s.trim()).filter(Boolean)
      result['h2-opts'] = h2Opts
    }

    return result
  }

  /**
   * 解析标准 ssr://<base64(server:port:protocol:method:obfs:b64pass/?params)>
   */
  private static parseSsrBase64(body: string, fallbackName: string): ClashProxyConfig | null {
    const decoded = this.decodeBase64(body)
    if (!decoded) return null

    const qIdx = decoded.indexOf('?')
    const mainPart = (qIdx !== -1 ? decoded.slice(0, qIdx) : decoded).replace(/\/+$/, '')
    const queryPart = qIdx !== -1 ? decoded.slice(qIdx + 1) : ''

    const parts = mainPart.split(':')
    if (parts.length < 6) return null

    const passwordB64 = parts.pop()!
    const obfs = parts.pop()!
    const cipher = parts.pop()!
    const protocol = parts.pop()!
    const portStr = parts.pop()!
    const server = parts.join(':').replace(/^\[|\]$/g, '').trim()
    const portNum = /^\d+$/.test(portStr) ? Number(portStr) : 0
    const password = this.decodeBase64(passwordB64) ?? passwordB64

    const params = this.parseQueryString(queryPart)
    const remarks = params.remarks ? this.decodeBase64(params.remarks) : null
    const name = (remarks && remarks.trim()) || fallbackName || (server ? `ssr-${server}` : 'ssr-节点')

    const result: ClashProxyConfig = {
      name,
      type: 'ssr',
      server,
      port: Number.isInteger(portNum) ? portNum : 0,
      cipher,
      password,
      protocol,
      obfs,
    }

    if (params.protoparam) {
      const protoParam = this.decodeBase64(params.protoparam)
      if (protoParam) result['protocol-param'] = protoParam
    }
    if (params.obfsparam) {
      const obfsParam = this.decodeBase64(params.obfsparam)
      if (obfsParam) result['obfs-param'] = obfsParam
    }

    return result
  }

  /**
   * 解析旧版 ss://<base64(method:password@server:port)>[?query]
   */
  private static parseLegacySS(body: string, fallbackName: string): ClashProxyConfig | null {
    const queryIndex = body.indexOf('?')
    const mainRaw = (queryIndex !== -1 ? body.slice(0, queryIndex) : body).replace(/\/+$/, '')
    const queryString = queryIndex !== -1 ? body.slice(queryIndex + 1) : ''

    const decoded = this.decodeBase64(mainRaw)
    if (!decoded) return null

    const atIdx = decoded.lastIndexOf('@')
    if (atIdx === -1) return null

    const cred = decoded.slice(0, atIdx)
    const hostPort = decoded.slice(atIdx + 1)
    const colonIdx = cred.indexOf(':')
    if (colonIdx === -1) return null

    const cipher = cred.slice(0, colonIdx)
    const password = cred.slice(colonIdx + 1)
    const { server, port } = this.parseHostPort(hostPort)
    const params = this.parseQueryString(queryString)
    const name = fallbackName || (server ? `ss-${server}` : 'ss-节点')

    return {
      name,
      type: 'ss',
      server,
      port,
      cipher,
      password,
      ...this.buildSSParams(params),
    }
  }

  /**
   * 构建 Trojan/Hysteria2 参数
   */
  private static buildTrojanParams(params: Record<string, string>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    if (params.sni) result['sni'] = params.sni
    if (params.tls === 'tls' || params.security === 'tls') result['tls'] = true
    if (params.insecure === '1' || params.allowInsecure === '1') result['skip-cert-verify'] = true
    if (params.type) result['network'] = params.type
    if (params.path) result['ws-path'] = params.path
    if (params.host) result['ws-headers'] = { Host: params.host }
    if (params.mport) result['mport'] = params.mport
    if (params.obfs) result['obfs'] = params.obfs
    if (params['obfs-password']) result['obfs-password'] = params['obfs-password']
    return result
  }

  /**
   * 构建 VLESS 参数（规范输出 reality-opts 与 ws-opts）
   */
  private static buildVlessParams(params: Record<string, string>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    if (params.sni) result['servername'] = params.sni
    if (params.servername) result['servername'] = params.servername
    if (params.type) result['network'] = params.type
    if (params.type === 'ws' && (params.path || params.host)) {
      const wsOpts: Record<string, unknown> = {}
      if (params.path) wsOpts.path = params.path
      if (params.host) wsOpts.headers = { Host: params.host }
      result['ws-opts'] = wsOpts
    } else if (params.type === 'grpc' && params.serviceName) {
      result['grpc-opts'] = { 'grpc-service-name': params.serviceName }
    } else {
      if (params.path) result['ws-path'] = params.path
      if (params.host) result['ws-headers'] = { Host: params.host }
    }
    if (params.flow) result['flow'] = params.flow
    if (params.security === 'tls') result['tls'] = true
    if (params.security === 'reality') {
      result['tls'] = true
      const realityOpts: Record<string, string> = {}
      const publicKey = params.pbk || params.pbkey
      const shortId = params.sid || params.spkts
      if (publicKey) realityOpts['public-key'] = publicKey
      if (shortId) realityOpts['short-id'] = shortId
      if (Object.keys(realityOpts).length > 0) {
        result['reality-opts'] = realityOpts
      }
    }
    if (params.fp) result['client-fingerprint'] = params.fp
    if (params.alpn) {
      const alpn = params.alpn.split(',').map((s) => s.trim()).filter(Boolean)
      if (alpn.length > 0) result['alpn'] = alpn
    }
    if (params.insecure === '1' || params.allowInsecure === '1') {
      result['skip-cert-verify'] = true
    }
    return result
  }

  /**
   * 构建 VMess 参数
   */
  private static buildVmessParams(params: Record<string, string>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    const aidRaw = params.aid || params.alterId
    if (aidRaw) {
      const parsedAid = parseInt(aidRaw, 10)
      if (!Number.isNaN(parsedAid)) result['alterId'] = parsedAid
    }
    if (params.cipher) result['cipher'] = params.cipher
    if (params.type) result['network'] = params.type
    if (params.path) result['ws-path'] = params.path
    if (params.host) result['servername'] = params.host
    if (params.tls === 'tls' || params.tls === 'true') result['tls'] = true
    if (params.udp === 'true') result['udp'] = true
    return result
  }

  /**
   * 解析 Shadowsocks userinfo (base64 编码的 method:password 或明文)
   */
  private static parseSSUserInfo(userInfo: string): Record<string, string> {
    const decodedUrl = this.safeDecodeURIComponent(userInfo)
    if (decodedUrl.includes(':')) {
      const colonIdx = decodedUrl.indexOf(':')
      return {
        cipher: decodedUrl.slice(0, colonIdx),
        password: decodedUrl.slice(colonIdx + 1),
      }
    }

    const decodedB64 = this.decodeBase64(decodedUrl)
    if (decodedB64 && decodedB64.includes(':')) {
      const colonIdx = decodedB64.indexOf(':')
      return {
        cipher: decodedB64.slice(0, colonIdx),
        password: decodedB64.slice(colonIdx + 1),
      }
    }

    return { password: decodedUrl }
  }

  /**
   * 构建 Shadowsocks 参数（规范解析 SIP002 plugin/plugin-opts）
   */
  private static buildSSParams(params: Record<string, string>): Record<string, unknown> {
    const result: Record<string, unknown> = {}

    if (params.plugin) {
      const segments = params.plugin.split(';').filter(Boolean)
      if (segments.length > 0) {
        const rawPluginName = segments[0].trim()
        const normalizedPluginName =
          rawPluginName === 'obfs-local' || rawPluginName === 'simple-obfs'
            ? 'obfs'
            : rawPluginName
        result['plugin'] = normalizedPluginName

        const pluginOpts: Record<string, unknown> = {}
        for (const seg of segments.slice(1)) {
          const eqIdx = seg.indexOf('=')
          if (eqIdx === -1) {
            const flag = seg.trim()
            if (flag) pluginOpts[flag] = true
          } else {
            const rawKey = seg.slice(0, eqIdx).trim()
            const rawVal = seg.slice(eqIdx + 1).trim()
            if (!rawKey) continue

            if (normalizedPluginName === 'obfs') {
              if (rawKey === 'obfs') pluginOpts['mode'] = rawVal
              else if (rawKey === 'obfs-host') pluginOpts['host'] = rawVal
              else pluginOpts[rawKey] = rawVal
            } else if (rawKey === 'tls' || rawKey === 'mux' || rawKey === 'skip-cert-verify') {
              pluginOpts[rawKey] = rawVal === '' || rawVal === 'true' || rawVal === '1'
            } else {
              pluginOpts[rawKey] = rawVal
            }
          }
        }
        if (Object.keys(pluginOpts).length > 0) {
          result['plugin-opts'] = pluginOpts
        }
      }
    }

    if (params['plugin-opts'] && !result['plugin-opts']) {
      const pluginOpts: Record<string, unknown> = {}
      for (const seg of params['plugin-opts'].split(';').filter(Boolean)) {
        const eqIdx = seg.indexOf('=')
        if (eqIdx === -1) {
          pluginOpts[seg.trim()] = true
        } else {
          const k = seg.slice(0, eqIdx).trim()
          const v = seg.slice(eqIdx + 1).trim()
          if (k) pluginOpts[k] = v
        }
      }
      if (Object.keys(pluginOpts).length > 0) {
        result['plugin-opts'] = pluginOpts
      }
    }

    if (params.obfs) result['obfs'] = params.obfs
    if (params.obfs_host) result['obfs-host'] = params.obfs_host
    return result
  }

  /**
   * 解析 SSR userinfo
   */
  private static parseSSRUserInfo(userInfo: string): Record<string, string> {
    const parts = userInfo.split(':')
    return {
      cipher: parts[0] || '',
      password: parts[1] || '',
      protocol: parts[2] || '',
      obfs: parts[3] || '',
    }
  }

  /**
   * 构建 SSR 参数
   */
  private static buildSSRParams(params: Record<string, string>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    if (params.protocolparam) result['protocol-param'] = params.protocolparam
    if (params.obfsparam) result['obfs-param'] = params.obfsparam
    return result
  }

  /**
   * 构建 SOCKS5/HTTP 参数（支持无认证）
   */
  private static buildSocks5HttpParams(
    userInfo: string,
    params: Record<string, string>,
    isHttps: boolean
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    if (userInfo) {
      const colonIdx = userInfo.indexOf(':')
      if (colonIdx !== -1) {
        const username = this.safeDecodeURIComponent(userInfo.slice(0, colonIdx))
        const password = this.safeDecodeURIComponent(userInfo.slice(colonIdx + 1))
        if (username) result['username'] = username
        if (password) result['password'] = password
      } else {
        result['username'] = this.safeDecodeURIComponent(userInfo)
      }
    }
    if (isHttps || params.tls === 'true' || params.tls === '1') result['tls'] = true
    if (params['skip-cert-verify'] === 'true' || params.insecure === '1') {
      result['skip-cert-verify'] = true
    }
    return result
  }

  /**
   * 构建 Hysteria 参数
   */
  private static buildHysteriaParams(params: Record<string, string>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    if (params.sni) result['sni'] = params.sni
    if (params.alpn) result['alpn'] = params.alpn
    if (params.insecure === '1' || params.allowInsecure === '1') result['skip-cert-verify'] = true
    if (params.upmbps) {
      const up = parseInt(params.upmbps, 10)
      if (!Number.isNaN(up)) result['up'] = up
    }
    if (params.downmbps) {
      const down = parseInt(params.downmbps, 10)
      if (!Number.isNaN(down)) result['down'] = down
    }
    if (params.mport) result['mport'] = params.mport
    return result
  }

  /**
   * 构建 AnyTLS 参数
   */
  private static buildAnytlsParams(params: Record<string, string>): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    const sni = params.sni || params.peer
    if (sni) result['sni'] = sni
    if (params.insecure === '1' || params.allowInsecure === '1' || params['skip-cert-verify'] === '1') {
      result['skip-cert-verify'] = true
    }
    if (params.alpn) {
      const alpn = params.alpn.split(',').map((s) => s.trim()).filter(Boolean)
      if (alpn.length > 0) result['alpn'] = alpn
    }
    if (params.fp) result['client-fingerprint'] = params.fp
    return result
  }

  /**
   * 构建 TUIC 参数（tuic://uuid:password@host:port）
   */
  private static buildTuicParams(
    userInfo: string,
    params: Record<string, string>
  ): Record<string, unknown> {
    const decoded = this.safeDecodeURIComponent(userInfo)
    const colonIdx = decoded.indexOf(':')
    const uuid = colonIdx !== -1 ? decoded.slice(0, colonIdx) : decoded
    const password = colonIdx !== -1 ? decoded.slice(colonIdx + 1) : ''

    const result: Record<string, unknown> = { uuid, password }
    if (params.sni) result['sni'] = params.sni
    if (params.alpn) {
      const alpn = params.alpn.split(',').map((s) => s.trim()).filter(Boolean)
      if (alpn.length > 0) result['alpn'] = alpn
    }
    if (
      params.insecure === '1' ||
      params.allowInsecure === '1' ||
      params.allow_insecure === '1' ||
      params['skip-cert-verify'] === '1'
    ) {
      result['skip-cert-verify'] = true
    }
    const congestion = params.congestion_control || params['congestion-controller']
    if (congestion) result['congestion-controller'] = congestion
    const udpRelayMode = params.udp_relay_mode || params['udp-relay-mode']
    if (udpRelayMode) result['udp-relay-mode'] = udpRelayMode
    const heartbeat = parseInt(params.heartbeat_interval || params['heartbeat-interval'] || '', 10)
    if (Number.isInteger(heartbeat) && heartbeat > 0) result['heartbeat-interval'] = heartbeat
    if (params.disable_sni === '1' || params.disable_sni === 'true' || params['disable-sni'] === '1') {
      result['disable-sni'] = true
    }
    if (params.reduce_rtt === '1' || params['reduce-rtt'] === '1') result['reduce-rtt'] = true
    if (params.fp) result['client-fingerprint'] = params.fp
    return result
  }

  /**
   * 构建 SSH 参数（ssh://user:password@host:port，也支持查询串提供私钥）
   */
  private static buildSshParams(
    userInfo: string,
    params: Record<string, string>
  ): Record<string, unknown> {
    const result: Record<string, unknown> = {}
    if (userInfo) {
      const decoded = this.safeDecodeURIComponent(userInfo)
      const colonIdx = decoded.indexOf(':')
      if (colonIdx !== -1) {
        const username = decoded.slice(0, colonIdx)
        const password = decoded.slice(colonIdx + 1)
        if (username) result['username'] = username
        if (password) result['password'] = password
      } else if (decoded) {
        result['username'] = decoded
      }
    }
    if (params['private-key']) {
      result['private-key'] = this.safeDecodeURIComponent(params['private-key'])
    }
    if (params['private-key-passphrase']) {
      result['private-key-passphrase'] = this.safeDecodeURIComponent(params['private-key-passphrase'])
    }
    if (params['host-key']) result['host-key'] = params['host-key']
    if (params['host-key-algorithms']) {
      result['host-key-algorithms'] = params['host-key-algorithms']
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    }
    return result
  }

  /**
   * 提取所有代理节点
   */
  static extractProxies(config: ClashConfig): ClashProxyConfig[] {
    if (!config || !Array.isArray(config.proxies)) return []
    return config.proxies
  }

  /**
   * 验证节点配置（严格校验非空普通对象、端口 1..65535）
   */
  static validateProxy(proxy: ClashProxyConfig): boolean {
    if (!isPlainObject(proxy)) {
      return false
    }

    const name =
      typeof proxy.name === 'string'
        ? proxy.name.trim()
        : typeof proxy.name === 'number'
          ? String(proxy.name)
          : ''
    const type = typeof proxy.type === 'string' ? proxy.type.trim() : ''

    if (!name || !type) {
      return false
    }

    // Tailscale 基于身份鉴权，没有 server/port
    if (type === 'tailscale') {
      return true
    }

    const server = typeof proxy.server === 'string' ? proxy.server.trim() : ''
    const rawPort = proxy.port as unknown
    const port =
      typeof rawPort === 'number'
        ? rawPort
        : typeof rawPort === 'string' && /^\d+$/.test(rawPort.trim())
          ? Number(rawPort.trim())
          : NaN

    return !!(server && Number.isInteger(port) && port >= 1 && port <= 65535)
  }

  /**
   * 转换节点配置用于数据库存储
   */
  static normalizeProxy(proxy: ClashProxyConfig): {
    name: string
    type: string
    server: string
    port: number
    config: Record<string, unknown>
  } {
    const { name, type, server, port, ...rest } = proxy
    const parsedPort = Number(port)
    return {
      name: String(name ?? '').trim(),
      type: String(type ?? '').trim(),
      server: server !== undefined && server !== null ? String(server).trim() : '',
      port: Number.isInteger(parsedPort) && parsedPort >= 0 ? parsedPort : 0,
      config: rest,
    }
  }
}
