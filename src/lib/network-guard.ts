import dns from 'node:dns/promises'
import net from 'node:net'

export interface SafeFetchOptions {
  timeoutMs?: number
  maxBytes?: number
  maxRedirects?: number
  headers?: Record<string, string>
}

export interface SafeResolvedTarget {
  address: string
  family: 4 | 6
}

const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024
const DEFAULT_MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

function allowPrivateNetwork(): boolean {
  return process.env.ALLOW_PRIVATE_NETWORK === 'true'
}

function isPrivateIpv4Numbers(a: number, b: number, c: number, d: number): boolean {
  if (
    [a, b, c, d].some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)
  ) {
    return true
  }

  // 0.0.0.0/8 (本网络/未指定)
  if (a === 0) return true
  // 10.0.0.0/8 (RFC 1918 私网)
  if (a === 10) return true
  // 100.64.0.0/10 (RFC 6598 CGNAT)
  if (a === 100 && b >= 64 && b <= 127) return true
  // 127.0.0.0/8 (回环)
  if (a === 127) return true
  // 169.254.0.0/16 (链路本地 / 云元数据)
  if (a === 169 && b === 254) return true
  // 172.16.0.0/12 (RFC 1918 私网)
  if (a === 172 && b >= 16 && b <= 31) return true
  // 192.0.0.0/24 (IETF 协议保留)
  if (a === 192 && b === 0 && c === 0) return true
  // 192.0.2.0/24 (TEST-NET-1)
  if (a === 192 && b === 0 && c === 2) return true
  // 192.88.99.0/24 (6to4 中继任播，已弃用)
  if (a === 192 && b === 88 && c === 99) return true
  // 192.168.0.0/16 (RFC 1918 私网)
  if (a === 192 && b === 168) return true
  // 198.18.0.0/15 (基准测试段)
  if (a === 198 && (b === 18 || b === 19)) return true
  // 198.51.100.0/24 (TEST-NET-2)
  if (a === 198 && b === 51 && c === 100) return true
  // 203.0.113.0/24 (TEST-NET-3)
  if (a === 203 && b === 0 && c === 113) return true
  // 224.0.0.0/4 (组播) 与 240.0.0.0/4 (保留/广播)
  if (a >= 224) return true

  return false
}

function parseIpv6Groups(ip: string): number[] | null {
  const noZone = ip.split('%')[0].toLowerCase()
  if (!net.isIPv6(noZone)) return null

  const parseSide = (side: string): number[] => {
    if (!side) return []
    const parts = side.split(':')
    const out: number[] = []
    for (const part of parts) {
      if (part.includes('.')) {
        const v4 = part.split('.').map(Number)
        out.push(((v4[0] << 8) | v4[1]) & 0xffff)
        out.push(((v4[2] << 8) | v4[3]) & 0xffff)
      } else {
        out.push(parseInt(part, 16))
      }
    }
    return out
  }

  if (noZone.includes('::')) {
    const [leftRaw, rightRaw = ''] = noZone.split('::')
    const left = parseSide(leftRaw)
    const right = parseSide(rightRaw)
    const missing = 8 - (left.length + right.length)
    if (missing < 1) return null
    return [...left, ...new Array<number>(missing).fill(0), ...right]
  }

  const groups = parseSide(noZone)
  return groups.length === 8 ? groups : null
}

function embeddedIpv4IsPrivate(high16: number, low16: number): boolean {
  return isPrivateIpv4Numbers(
    (high16 >> 8) & 0xff,
    high16 & 0xff,
    (low16 >> 8) & 0xff,
    low16 & 0xff
  )
}

/**
 * 判断 IPv4/IPv6 地址是否属于私网、回环、链路本地、未指定或保留段
 */
export function isPrivateOrReservedIp(ip: string): boolean {
  const cleanIp = ip.split('%')[0].trim()
  if (net.isIPv4(cleanIp)) {
    const [a, b, c, d] = cleanIp.split('.').map(Number)
    return isPrivateIpv4Numbers(a, b, c, d)
  }

  const groups = parseIpv6Groups(cleanIp)
  if (!groups) {
    // 无法识别的格式默认拦截（fail-closed）
    return true
  }

  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups

  // ::/128 未指定地址 & ::1/128 回环 & ::/96 IPv4 兼容段
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    if (g6 === 0 && (g7 === 0 || g7 === 1)) return true
    return embeddedIpv4IsPrivate(g6, g7)
  }

  // ::ffff:0:0/96 IPv4 映射地址
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return embeddedIpv4IsPrivate(g6, g7)
  }

  // ::ffff:0:0:0/96 IPv4 翻译地址
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return embeddedIpv4IsPrivate(g6, g7)
  }

  // 64:ff9b::/96 (NAT64) 与 64:ff9b:1::/48 (本地 NAT64)
  if (g0 === 0x0064 && g1 === 0xff9b) {
    if (g2 === 0x0001) return true
    if (g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
      return embeddedIpv4IsPrivate(g6, g7)
    }
  }

  // 100::/64 (Discard-Only)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true

  // 2001::/32 (Teredo) 与 2001:db8::/32 (文档段)
  if (g0 === 0x2001 && (g1 === 0x0000 || g1 === 0x0db8)) return true

  // 2002::/16 (6to4 嵌 IPv4)
  if (g0 === 0x2002) {
    return embeddedIpv4IsPrivate(g1, g2)
  }

  // fc00::/7 (ULA 唯一本地地址，含 fd00::/8)
  if ((g0 & 0xfe00) === 0xfc00) return true

  // fe80::/10 (链路本地) 与 fec0::/10 (已弃用站点本地)
  if ((g0 & 0xffc0) === 0xfe80 || (g0 & 0xffc0) === 0xfec0) return true

  // ff00::/8 (组播)
  if ((g0 & 0xff00) === 0xff00) return true

  return false
}

function stripHostBrackets(hostname: string): string {
  const trimmed = hostname.trim()
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/**
 * 解析目标主机并校验所有解析结果（非私网/回环/保留段，除非 ALLOW_PRIVATE_NETWORK=true）
 */
async function resolveAndAssertSafeHost(hostname: string): Promise<SafeResolvedTarget[]> {
  const cleanHost = stripHostBrackets(hostname)
  if (!cleanHost || /[\s\x00-\x1f\x7f]/.test(cleanHost)) {
    throw new Error('目标主机不能为空或包含非法字符')
  }

  const allowPrivate = allowPrivateNetwork()
  const ipVersion = net.isIP(cleanHost)
  if (ipVersion !== 0) {
    if (!allowPrivate && isPrivateOrReservedIp(cleanHost)) {
      throw new Error(`禁止访问内网或保留地址: ${cleanHost}`)
    }
    return [{ address: cleanHost, family: ipVersion as 4 | 6 }]
  }

  const records = await dns.lookup(cleanHost, { all: true })
  if (!records || records.length === 0) {
    throw new Error(`无法解析主机: ${cleanHost}`)
  }

  if (!allowPrivate) {
    for (const record of records) {
      if (isPrivateOrReservedIp(record.address)) {
        throw new Error(`目标主机解析到受限内网或保留地址: ${cleanHost}`)
      }
    }
  }

  return records.map((record) => ({
    address: record.address,
    family: (record.family === 6 ? 6 : 4) as 4 | 6,
  }))
}

/**
 * 校验目标 URL 协议及主机安全性（始终禁非 http/https 协议）
 */
async function assertSafeHttpUrl(rawUrl: string): Promise<URL> {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw new Error('URL 不能为空')
  }

  let parsed: URL
  try {
    parsed = new URL(rawUrl.trim())
  } catch {
    throw new Error('无效的 URL 格式')
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`不支持的 URL 协议: ${parsed.protocol}`)
  }

  if (!parsed.hostname) {
    throw new Error('URL 缺少有效主机名')
  }

  await resolveAndAssertSafeHost(parsed.hostname)
  return parsed
}

/**
 * 安全校验 TCP 连接目标（host 非空、port 1..65535 整数、IP 非私网）
 */
export async function assertSafeConnectTarget(
  host: string,
  port: number
): Promise<SafeResolvedTarget> {
  if (typeof host !== 'string' || !host.trim()) {
    throw new Error('目标主机不能为空')
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`无效的目标端口: ${port}`)
  }

  const resolved = await resolveAndAssertSafeHost(host)
  return resolved[0]
}

export interface SafeFetchResponse {
  text: string
  headers: Record<string, string>
}

// 非 2xx 时最多保留多少字节的上游响应体用于诊断
const ERROR_BODY_PREVIEW_BYTES = 512

/**
 * 上游返回非 2xx 时抛出：带上状态码、响应头与响应体摘要，
 * 便于区分「网络不通」与「上游按客户端/频率限制拒绝」
 */
export class UpstreamHttpError extends Error {
  readonly status: number
  readonly headers: Record<string, string>
  readonly bodyPreview: string

  constructor(status: number, headers: Record<string, string>, bodyPreview: string) {
    super(`获取远程资源失败: HTTP ${status}${bodyPreview ? ` · ${bodyPreview}` : ''}`)
    this.name = 'UpstreamHttpError'
    this.status = status
    this.headers = headers
    this.bodyPreview = bodyPreview
  }
}

/** 读取响应体开头若干字节作为错误摘要（单行、去控制字符） */
async function readErrorBodyPreview(response: Response): Promise<string> {
  let raw = ''
  try {
    if (!response.body) {
      raw = await response.text()
    } else {
      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let total = 0
      try {
        while (total < ERROR_BODY_PREVIEW_BYTES) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue
          chunks.push(value)
          total += value.byteLength
        }
      } finally {
        await reader.cancel().catch(() => {})
        reader.releaseLock()
      }
      raw = Buffer.concat(chunks).subarray(0, ERROR_BODY_PREVIEW_BYTES).toString('utf8')
    }
  } catch {
    return ''
  }

  return raw
    .replace(/[\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
}

/**
 * 安全拉取文本资源及响应头：
 * - 强制校验 http:/https: 与私网 IP（redirect: 'manual' 逐跳校验 Location）
 * - 超时中断与流式按字节计数防 OOM
 */
export async function safeFetchResponse(
  url: string,
  options: SafeFetchOptions = {}
): Promise<SafeFetchResponse> {
  const timeoutMs =
    typeof options.timeoutMs === 'number' && options.timeoutMs > 0
      ? options.timeoutMs
      : DEFAULT_TIMEOUT_MS
  const maxBytes =
    typeof options.maxBytes === 'number' && options.maxBytes > 0
      ? options.maxBytes
      : DEFAULT_MAX_BYTES
  const maxRedirects =
    typeof options.maxRedirects === 'number' && options.maxRedirects >= 0
      ? options.maxRedirects
      : DEFAULT_MAX_REDIRECTS

  const controller = new AbortController()
  const timeoutId = setTimeout(() => {
    controller.abort(new Error(`请求超时 (${timeoutMs}ms)`))
  }, timeoutMs)

  try {
    let currentUrl = url
    let redirectCount = 0

    while (true) {
      const safeUrl = await assertSafeHttpUrl(currentUrl)

      const response = await fetch(safeUrl.toString(), {
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'User-Agent': 'ClashConfigManager/1.0',
          ...(options.headers || {}),
        },
      })

      if (REDIRECT_STATUSES.has(response.status)) {
        await response.body?.cancel().catch(() => {})
        redirectCount += 1
        if (redirectCount > maxRedirects) {
          throw new Error(`重定向次数超过上限 (${maxRedirects})`)
        }
        const location = response.headers.get('location')
        if (!location) {
          throw new Error(`重定向响应缺少 Location (${response.status})`)
        }
        currentUrl = new URL(location, safeUrl).toString()
        continue
      }

      if (!response.ok) {
        const errorHeaders: Record<string, string> = {}
        response.headers.forEach((value, key) => {
          errorHeaders[key.toLowerCase()] = value
        })
        throw new UpstreamHttpError(
          response.status,
          errorHeaders,
          await readErrorBodyPreview(response)
        )
      }

      const headers: Record<string, string> = {}
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value
      })

      const contentLengthHeader = response.headers.get('content-length')
      if (contentLengthHeader) {
        const declaredLength = Number(contentLengthHeader)
        if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
          await response.body?.cancel().catch(() => {})
          throw new Error(`响应体积超过限制 (${maxBytes} 字节)`)
        }
      }

      if (!response.body) {
        const text = await response.text()
        if (Buffer.byteLength(text, 'utf8') > maxBytes) {
          throw new Error(`响应体积超过限制 (${maxBytes} 字节)`)
        }
        return { text, headers }
      }

      const reader = response.body.getReader()
      const chunks: Uint8Array[] = []
      let totalBytes = 0

      try {
        while (true) {
          const { done, value } = await reader.read()
          if (done) break
          if (!value || value.byteLength === 0) continue

          totalBytes += value.byteLength
          if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => {})
            throw new Error(`响应体积超过限制 (${maxBytes} 字节)`)
          }
          chunks.push(value)
        }
      } finally {
        reader.releaseLock()
      }

      return { text: Buffer.concat(chunks, totalBytes).toString('utf8'), headers }
    }
  } catch (error) {
    if (controller.signal.aborted) {
      const reason = controller.signal.reason
      if (reason instanceof Error) throw reason
      throw new Error(`请求超时 (${timeoutMs}ms)`)
    }
    throw error
  } finally {
    clearTimeout(timeoutId)
  }
}

/**
 * 安全拉取文本资源（仅返回响应正文）
 */
export async function safeFetchText(
  url: string,
  options: SafeFetchOptions = {}
): Promise<string> {
  const { text } = await safeFetchResponse(url, options)
  return text
}
