import net from 'node:net'
import tls from 'node:tls'
import type { Duplex } from 'node:stream'
import { httpConnect, socks5Connect, type ProxyTarget } from '../proxy-agent'
import type {
  ProxyEgressInfo,
  ProxyGatewaySettings,
  ProxyProbeResult,
} from '../types'

/**
 * 通过通道本地监听端口做端到端探测（真代理测速 / 出口 IP 查询）。
 * @author sgz
 * @since 2026-12-04
 */

function localConnectHost(address: string): string {
  const trimmed = address.trim()
  if (!trimmed || trimmed === '0.0.0.0') return '127.0.0.1'
  if (trimmed === '::' || trimmed === '::0' || trimmed === '[::]') return '::1'
  return trimmed
}

/**
 * 构造通道代理目标所需的连接字段。
 * 注意 password 必须是真实密码：调用方应传数据库行，不要传脱敏后的 serializeProxyChannel 结果。
 */
export interface ChannelProxyTargetSource {
  accessMode: string
  username: string
  password?: string
  listenAddress: string
  listenPort: number | null
  protocol: string
}

/** 把通道映射成可连接的本地代理目标；网关未启用时返回 null */
export function resolveChannelProxyTarget(
  channel: ChannelProxyTargetSource,
  gateway: ProxyGatewaySettings
): ProxyTarget | null {
  if (channel.accessMode === 'gateway') {
    if (!gateway.enabled) return null
    return {
      type: gateway.protocol === 'http' ? 'http' : 'socks5',
      host: localConnectHost(gateway.listenAddress),
      port: gateway.listenPort,
      ...(channel.username ? { username: channel.username } : {}),
      ...(channel.password ? { password: channel.password } : {}),
    }
  }
  if (!channel.listenPort) return null
  return {
    type: channel.protocol === 'http' ? 'http' : 'socks5',
    host: localConnectHost(channel.listenAddress),
    port: channel.listenPort,
    ...(channel.username ? { username: channel.username } : {}),
    ...(channel.password ? { password: channel.password } : {}),
  }
}

interface RawResponse {
  status: number
  body: string
  latency: number
}

interface RawRequestOptions {
  timeoutMs?: number
  headers?: Record<string, string>
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs)
  })
  return Promise.race([promise, timeout]).finally(() => {
    if (timer) clearTimeout(timer)
  }) as Promise<T>
}

/**
 * 经隧道发起一次 HTTP(S) 请求，返回状态码、响应体与到首字节的延迟。
 */
export async function requestViaTunnel(
  target: ProxyTarget,
  urlString: string,
  options: RawRequestOptions = {}
): Promise<RawResponse> {
  const url = new URL(urlString)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('只支持 http/https 目标')
  }
  const host = url.hostname
  const isHttps = url.protocol === 'https:'
  const port = url.port ? Number(url.port) : isHttps ? 443 : 80
  const timeoutMs = options.timeoutMs ?? 8000
  const startAt = Date.now()

  const rawSocket =
    target.type === 'socks5'
      ? await withTimeout(socks5Connect(target, host, port), timeoutMs, '连接代理超时')
      : await withTimeout(httpConnect(target, host, port), timeoutMs, '连接代理超时')

  let socket: Duplex = rawSocket
  if (isHttps) {
    socket = tls.connect({
      socket: rawSocket,
      host,
      ...(net.isIP(host) ? {} : { servername: host }),
    })
  }

  const path = `${url.pathname || '/'}${url.search}`
  const headers: Record<string, string> = {
    Host: url.host,
    'User-Agent': 'clash-config-manage-probe',
    Accept: '*/*',
    Connection: 'close',
    ...(options.headers ?? {}),
  }
  const headerText = Object.entries(headers)
    .map(([key, value]) => `${key}: ${value}`)
    .join('\r\n')

  return new Promise<RawResponse>((resolve, reject) => {
    let settled = false
    let headersDone = false
    let latency = 0
    const chunks: Buffer[] = []
    let buffer = Buffer.alloc(0)

    const finish = (error: Error | null, response?: RawResponse) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(error)
      else if (response) resolve(response)
    }

    const timer = setTimeout(
      () => finish(new Error('探测超时')),
      timeoutMs
    )

    socket.on('error', (error) => {
      finish(error instanceof Error ? error : new Error(String(error)))
    })
    socket.on('close', () => {
      if (!headersDone) {
        finish(new Error('连接在响应前关闭'))
        return
      }
      const text = Buffer.concat(chunks).toString('utf8')
      finish(null, { status: parseStatus(buffer), body: text, latency })
    })
    socket.on('data', (chunk: Buffer) => {
      if (!headersDone) {
        buffer = Buffer.concat([buffer, chunk])
        const headerEnd = buffer.indexOf('\r\n\r\n')
        if (headerEnd === -1) return
        headersDone = true
        latency = Date.now() - startAt
        const bodyStart = buffer.subarray(headerEnd + 4)
        if (bodyStart.length > 0) chunks.push(bodyStart)
        buffer = buffer.subarray(0, headerEnd)
        return
      }
      chunks.push(chunk)
    })

    socket.once(isHttps ? 'secureConnect' : 'connect', () => {
      // net.Socket 在隧道建立后已触发过 connect；TLS 需要等 secureConnect
      socket.write(`GET ${path} HTTP/1.1\r\n${headerText}\r\n\r\n`)
    })

    // 非 TLS 且隧道已连接时，connect 事件可能已经错过
    if (!isHttps) {
      socket.write(`GET ${path} HTTP/1.1\r\n${headerText}\r\n\r\n`)
    }
  })
}

function parseStatus(headerBuffer: Buffer): number {
  const text = headerBuffer.toString('latin1')
  const match = text.match(/^HTTP\/\d(?:\.\d)?\s+(\d{3})/)
  return match ? Number(match[1]) : 0
}

/** 端到端探测：通过代理访问 probe URL，成功返回延迟 */
export async function probeProxyTarget(
  target: ProxyTarget,
  probeUrl: string,
  timeoutMs = 8000
): Promise<ProxyProbeResult> {
  const startAt = Date.now()
  try {
    const response = await requestViaTunnel(target, probeUrl, { timeoutMs })
    const latency = response.latency || Date.now() - startAt
    const ok = response.status >= 200 && response.status < 400
    return {
      ok,
      latency,
      status: response.status,
      error: ok ? null : `HTTP ${response.status}`,
    }
  } catch (error) {
    return {
      ok: false,
      latency: null,
      status: null,
      error: error instanceof Error ? error.message : '探测失败',
    }
  }
}

interface EgressSource {
  name: string
  url: string
  extract: (raw: Record<string, unknown>) => {
    ip: string | null
    country: string | null
    city: string | null
    isp: string | null
  }
}

const EGRESS_SOURCES: EgressSource[] = [
  {
    name: 'ipwho.is',
    url: 'https://ipwho.is/',
    extract: (raw) => {
      const connection = (raw.connection ?? {}) as Record<string, unknown>
      return {
        ip: typeof raw.ip === 'string' ? raw.ip : null,
        country:
          (typeof raw.country === 'string' && raw.country) ||
          (typeof raw.country_code === 'string' ? raw.country_code : null),
        city: typeof raw.city === 'string' ? raw.city : null,
        isp: typeof connection.isp === 'string' ? connection.isp : null,
      }
    },
  },
  {
    name: 'api.ip.sb',
    url: 'https://api.ip.sb/geoip',
    extract: (raw) => ({
      ip: typeof raw.ip === 'string' ? raw.ip : null,
      country:
        (typeof raw.country === 'string' && raw.country) ||
        (typeof raw.country_code === 'string' ? raw.country_code : null),
      city: typeof raw.city === 'string' ? raw.city : null,
      isp:
        (typeof raw.isp === 'string' && raw.isp) ||
        (typeof raw.organization === 'string' ? raw.organization : null),
    }),
  },
  {
    name: 'ipinfo.io',
    url: 'https://ipinfo.io/json',
    extract: (raw) => ({
      ip: typeof raw.ip === 'string' ? raw.ip : null,
      country: typeof raw.country === 'string' ? raw.country : null,
      city: typeof raw.city === 'string' ? raw.city : null,
      isp: typeof raw.org === 'string' ? raw.org : null,
    }),
  },
]

/** 通过代理查询真实出口 IP / 归属地（多源兜底） */
export async function lookupEgressInfo(
  target: ProxyTarget,
  timeoutMs = 8000
): Promise<ProxyEgressInfo> {
  let lastError: string | null = null
  for (const source of EGRESS_SOURCES) {
    try {
      const response = await requestViaTunnel(target, source.url, {
        timeoutMs,
        headers: { Accept: 'application/json' },
      })
      if (response.status < 200 || response.status >= 300) {
        lastError = `${source.name}: HTTP ${response.status}`
        continue
      }
      const parsed = JSON.parse(response.body) as Record<string, unknown>
      const info = source.extract(parsed)
      if (!info.ip) {
        lastError = `${source.name}: 响应缺少 IP`
        continue
      }
      return {
        ok: true,
        latency: response.latency,
        status: response.status,
        error: null,
        ip: info.ip,
        country: info.country,
        city: info.city,
        isp: info.isp,
        source: source.name,
      }
    } catch (error) {
      lastError = `${source.name}: ${error instanceof Error ? error.message : '请求失败'}`
    }
  }

  return {
    ok: false,
    latency: null,
    status: null,
    error: lastError ?? '出口 IP 查询失败',
    ip: null,
    country: null,
    city: null,
    isp: null,
    source: null,
  }
}
