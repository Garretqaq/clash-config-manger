import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import type { Duplex } from 'node:stream'

/**
 * 订阅拉取/中转时可选的出口代理
 * @author sgz
 * @since 2026-12-03
 */
export interface ProxyTarget {
  type: 'http' | 'socks5'
  host: string
  port: number
  username?: string
  password?: string
}

/** 按需读取 SOCKS5 握手响应的缓冲区（数据可能被拆成多片到达） */
class SocketReader {
  private readonly socket: net.Socket
  private buffer: Buffer = Buffer.alloc(0)
  private waiters: Array<() => void> = []
  private error: Error | null = null
  private ended = false
  private readonly onData: (chunk: Buffer) => void
  private readonly onError: (err: Error) => void
  private readonly onClose: () => void

  constructor(socket: net.Socket) {
    this.socket = socket
    this.onData = (chunk: Buffer) => {
      this.buffer = Buffer.concat([this.buffer, chunk])
      this.wake()
    }
    this.onError = (err: Error) => {
      this.error = err
      this.wake()
    }
    this.onClose = () => {
      this.ended = true
      this.wake()
    }
    socket.on('data', this.onData)
    socket.on('error', this.onError)
    socket.on('close', this.onClose)
  }

  private wake(): void {
    const waiters = this.waiters
    this.waiters = []
    for (const waiter of waiters) waiter()
  }

  async readExactly(size: number): Promise<Buffer> {
    while (this.buffer.length < size) {
      if (this.error) throw this.error
      if (this.ended) throw new Error('代理连接意外关闭')
      await new Promise<void>((resolve) => this.waiters.push(resolve))
    }
    const out = this.buffer.subarray(0, size)
    this.buffer = this.buffer.subarray(size)
    return out
  }

  /** 握手结束后卸下监听并暂停流，取走已缓冲的多余数据（TLS 握手或响应可能已到达） */
  release(): Buffer {
    this.socket.off('data', this.onData)
    this.socket.off('error', this.onError)
    this.socket.off('close', this.onClose)
    this.socket.pause()
    const rest = this.buffer
    this.buffer = Buffer.alloc(0)
    return rest
  }
}

/** SOCKS5 地址编码：IPv4 / IPv6 / 域名 */
function encodeSocks5Address(host: string): Buffer {
  if (net.isIPv4(host)) {
    return Buffer.from([0x01, ...host.split('.').map(Number)])
  }
  if (net.isIPv6(host)) {
    const groups = host.split('%')[0].split(':')
    const parts: number[] = []
    const emptyIndex = groups.indexOf('')
    const expand = emptyIndex >= 0 ? groups.filter((g) => g !== '') : groups
    const missing = emptyIndex >= 0 ? 8 - expand.length : 0
    const filled =
      emptyIndex >= 0
        ? [...expand.slice(0, emptyIndex), ...new Array<string>(missing).fill('0'), ...expand.slice(emptyIndex)]
        : expand
    for (const group of filled) parts.push(parseInt(group || '0', 16))
    const buffer = Buffer.alloc(17)
    buffer[0] = 0x04
    parts.forEach((value, index) => buffer.writeUInt16BE(value & 0xffff, 1 + index * 2))
    return buffer
  }

  const name = Buffer.from(host, 'utf8')
  if (name.length > 255) throw new Error('SOCKS5 目标域名过长')
  return Buffer.concat([Buffer.from([0x03, name.length]), name])
}

/** 经 SOCKS5 代理建立到目标的 TCP 隧道 */
export async function socks5Connect(
  proxy: ProxyTarget,
  targetHost: string,
  targetPort: number,
  timeoutMs?: number
): Promise<net.Socket> {
  const socket = net.connect(proxy.port, proxy.host)
  if (timeoutMs && timeoutMs > 0) {
    socket.setTimeout(timeoutMs, () => {
      socket.destroy(new Error('连接代理超时'))
    })
  }
  const reader = new SocketReader(socket)

  try {
    await new Promise<void>((resolve, reject) => {
      const onConnect = () => {
        socket.off('error', onError)
        resolve()
      }
      const onError = (err: Error) => {
        socket.off('connect', onConnect)
        reject(err)
      }
      socket.once('connect', onConnect)
      socket.once('error', onError)
    })

    const useAuth = Boolean(proxy.username)
    socket.write(Buffer.from(useAuth ? [0x05, 0x02, 0x00, 0x02] : [0x05, 0x01, 0x00]))

    const greeting = await reader.readExactly(2)
    const version = greeting[0]
    const method = greeting[1]
    if (version !== 0x05) throw new Error('SOCKS5 代理响应异常')
    if (method === 0x02) {
      const username = Buffer.from(proxy.username ?? '', 'utf8')
      const password = Buffer.from(proxy.password ?? '', 'utf8')
      socket.write(
        Buffer.concat([
          Buffer.from([0x01, username.length]),
          username,
          Buffer.from([password.length]),
          password,
        ])
      )
      const authReply = await reader.readExactly(2)
      if (authReply[1] !== 0x00) throw new Error('SOCKS5 代理认证失败')
    } else if (method !== 0x00) {
      throw new Error('SOCKS5 代理不接受当前认证方式')
    }

    const portBuffer = Buffer.alloc(2)
    portBuffer.writeUInt16BE(targetPort)
    socket.write(
      Buffer.concat([Buffer.from([0x05, 0x01, 0x00]), encodeSocks5Address(targetHost), portBuffer])
    )

    const replyHead = await reader.readExactly(4)
    const replyVersion = replyHead[0]
    const reply = replyHead[1]
    const atyp = replyHead[3]
    if (replyVersion !== 0x05) throw new Error('SOCKS5 代理响应异常')
    if (reply !== 0x00) throw new Error(`SOCKS5 代理连接目标失败: code ${reply}`)
    if (atyp === 0x01) await reader.readExactly(4)
    else if (atyp === 0x04) await reader.readExactly(16)
    else if (atyp === 0x03) {
      const len = (await reader.readExactly(1))[0]
      await reader.readExactly(len)
    } else {
      throw new Error('SOCKS5 代理返回了无法识别的地址类型')
    }
    await reader.readExactly(2) // 绑定端口

    const rest = reader.release()
    if (rest.length > 0) socket.unshift(rest)
    if (timeoutMs && timeoutMs > 0) socket.setTimeout(0)
    socket.setNoDelay(true)
    return socket
  } catch (error) {
    socket.destroy()
    throw error
  }
}

/** 经 HTTP 代理的 CONNECT 建立到目标的 TCP 隧道 */
export function httpConnect(
  proxy: ProxyTarget,
  targetHost: string,
  targetPort: number,
  timeoutMs?: number
): Promise<net.Socket> {
  return new Promise((resolve, reject) => {
    const authority = `${targetHost}:${targetPort}`
    const request = http.request({
      host: proxy.host,
      port: proxy.port,
      method: 'CONNECT',
      path: authority,
      headers: {
        Host: authority,
        ...(proxy.username
          ? {
              'Proxy-Authorization': `Basic ${Buffer.from(
                `${proxy.username}:${proxy.password ?? ''}`
              ).toString('base64')}`,
            }
          : {}),
      },
    })

    let settled = false
    const fail = (err: Error) => {
      if (settled) return
      settled = true
      request.destroy()
      reject(err)
    }

    if (timeoutMs && timeoutMs > 0) {
      request.setTimeout(timeoutMs, () => fail(new Error('连接代理超时')))
    }

    request.once('error', fail)
    request.once('connect', (response, socket) => {
      request.setTimeout(0)
      if (settled) {
        socket.destroy()
        return
      }
      settled = true
      if (response.statusCode !== 200) {
        socket.destroy()
        reject(new Error(`代理 CONNECT 失败: HTTP ${response.statusCode}`))
        return
      }
      socket.setNoDelay(true)
      resolve(socket)
    })
    request.end()
  })
}

/**
 * 经代理访问 https 目标的 agent：先建隧道，再在该 socket 上做 TLS 握手。
 * 注意不能用 https-proxy-agent：它在目标为 IP 地址时会丢掉 servername/host，
 * 证书校验会回退成 localhost，导致「IP + IP SAN 证书」类订阅站无法访问。
 */
class ProxyAgent extends https.Agent {
  private readonly proxy: ProxyTarget

  constructor(proxy: ProxyTarget) {
    super({ keepAlive: false })
    this.proxy = proxy
  }

  override createConnection(
    options: https.RequestOptions,
    callback?: (err: Error | null, stream: Duplex) => void
  ): undefined {
    if (!callback) return undefined
    const done = callback
    const targetHost = String(options.host ?? '')
    const targetPort = Number(options.port ?? 443)
    const tunnel =
      this.proxy.type === 'socks5'
        ? socks5Connect(this.proxy, targetHost, targetPort)
        : httpConnect(this.proxy, targetHost, targetPort)

    tunnel
      .then((socket) => {
        // IP 目标不做 SNI，但必须传 host 才能按 IP SAN 校验证书
        const tlsSocket = tls.connect({
          socket,
          host: targetHost,
          ...(net.isIP(targetHost) ? {} : { servername: targetHost }),
          rejectUnauthorized: options.rejectUnauthorized !== false,
        })
        let settled = false
        tlsSocket.once('secureConnect', () => {
          settled = true
          done(null, tlsSocket)
        })
        tlsSocket.once('error', (err) => {
          if (settled) return
          settled = true
          done(err, undefined as unknown as Duplex)
        })
      })
      .catch((error: Error) => done(error, undefined as unknown as Duplex))

    return undefined
  }
}

/**
 * 按代理配置创建用于拉取的 agent（http / socks5 均支持）
 */
export function createProxyAgent(proxy: ProxyTarget): https.Agent {
  return new ProxyAgent(proxy)
}
