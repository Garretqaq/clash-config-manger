import crypto from 'node:crypto'
import dgram from 'node:dgram'
import net from 'node:net'
import tls from 'node:tls'
import { assertSafeConnectTargets, type SafeResolvedTarget } from '../network-guard'
import type { NodeTestMethod, NodeTestMode, NodeTestStatus } from '../types'

export type TestStatus = NodeTestStatus
export type ProbeMethod = NodeTestMethod
export type TestMode = NodeTestMode

export interface TestResult {
  nodeId: string
  port: number
  status: TestStatus
  connected: boolean
  latency: number | null
  method: ProbeMethod
  error?: string
  timestamp: Date
}

export interface NodeTestData {
  id: string
  type: string
  server: string
  port: number
  config: Record<string, unknown>
}

export interface BatchOptions {
  concurrency?: number
  timeout?: number
  mode?: TestMode
  signal?: AbortSignal
  onResult?: (result: TestResult, completed: number, total: number) => void | Promise<void>
}

export interface SingleTestOptions {
  mode?: TestMode
  dnsCache?: Map<string, Promise<SafeResolvedTarget[]>>
}

export type ProbeStrategy =
  | { method: 'unsupported'; reason: string }
  | { method: 'tcp' }
  | { method: 'tls'; servername?: string }
  | { method: 'quic' }

interface ProbeAttemptResult {
  connected: boolean
  latency: number | null
  error?: string
  retryable?: boolean
}

export const MIN_CONCURRENCY = 1
export const MAX_CONCURRENCY = 30
export const DEFAULT_CONCURRENCY = 10

export const MIN_TIMEOUT_MS = 500
export const MAX_TIMEOUT_MS = 15000
export const DEFAULT_TIMEOUT_MS = 3000

const MAX_TARGET_ATTEMPTS = 2
const FALLBACK_MIN_REMAINING_MS = 300
const TLS_IMPLICIT_TYPES = new Set(['trojan', 'anytls', 'trusttunnel'])
const QUIC_TYPES = new Set(['hysteria', 'hysteria2', 'tuic', 'quic'])
const NON_PROBEABLE_BUILTIN_TYPES = new Set(['direct', 'reject', 'dns'])

export function clampConcurrency(concurrency?: number): number {
  if (typeof concurrency !== 'number' || !Number.isFinite(concurrency)) {
    return DEFAULT_CONCURRENCY
  }
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.floor(concurrency)))
}

export function clampTimeout(timeout?: number): number {
  if (typeof timeout !== 'number' || !Number.isFinite(timeout)) {
    return DEFAULT_TIMEOUT_MS
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeout)))
}

export function normalizeTestMode(mode?: unknown): TestMode {
  return mode === 'tcp' ? 'tcp' : 'smart'
}

function isValidPortNumber(port: number): boolean {
  return Number.isInteger(port) && port >= 1 && port <= 65535
}

/**
 * 解析单值、范围（如 20000-30000）或逗号/斜杠分隔的端口配置
 */
function parsePortSpec(raw: unknown): number | null {
  if (typeof raw === 'number') {
    return isValidPortNumber(raw) ? raw : null
  }
  if (typeof raw !== 'string') return null

  const trimmed = raw.trim()
  if (!trimmed) return null

  const segments = trimmed
    .split(/[,/]/)
    .map((s) => s.trim())
    .filter(Boolean)

  for (const segment of segments) {
    if (/^\d+$/.test(segment)) {
      const parsed = Number(segment)
      if (isValidPortNumber(parsed)) return parsed
      continue
    }

    const rangeMatch = segment.match(/^(\d+)\s*-\s*(\d+)$/)
    if (rangeMatch) {
      const start = Number(rangeMatch[1])
      const end = Number(rangeMatch[2])
      if (isValidPortNumber(start) && isValidPortNumber(end) && start <= end) {
        return start
      }
    }
  }

  return null
}

/**
 * 从节点配置中获取测速端口（依次兼容 mport、ports 与默认 port）
 */
export function getTestPort(node: Pick<NodeTestData, 'port' | 'config'>): number {
  const fromMport = parsePortSpec(node.config?.mport)
  if (fromMport !== null) return fromMport

  const fromPorts = parsePortSpec(node.config?.ports)
  if (fromPorts !== null) return fromPorts

  return node.port
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function stripBrackets(host: string): string {
  const trimmed = host.trim()
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    return trimmed.slice(1, -1).trim()
  }
  return trimmed
}

/**
 * 提取合法的 TLS SNI 域名（过滤 IP 字面量以符合 RFC 6066 与 Node.js tls.connect 约束）
 */
export function extractSni(node: Pick<NodeTestData, 'server' | 'config'>): string | undefined {
  const config = isPlainObject(node.config) ? node.config : {}
  const wsOpts = isPlainObject(config['ws-opts']) ? config['ws-opts'] : undefined
  const wsOptsHeaders = wsOpts && isPlainObject(wsOpts.headers) ? wsOpts.headers : undefined
  const wsHeaders = isPlainObject(config['ws-headers']) ? config['ws-headers'] : undefined

  const candidates: unknown[] = [
    config.sni,
    config.servername,
    wsOptsHeaders?.Host,
    wsOptsHeaders?.host,
    wsHeaders?.Host,
    wsHeaders?.host,
    node.server,
  ]

  for (const raw of candidates) {
    if (typeof raw !== 'string') continue
    const candidate = stripBrackets(raw)
    if (!candidate || /[\s\x00-\x1f\x7f]/.test(candidate)) continue
    if (net.isIP(candidate) === 0) {
      return candidate
    }
  }

  return undefined
}

function isTlsEnabled(nodeType: string, config: Record<string, unknown>): boolean {
  const rawTls = config.tls
  const explicitlyFalse =
    rawTls === false || (typeof rawTls === 'string' && rawTls.trim().toLowerCase() === 'false')
  const explicitlyTrue =
    rawTls === true || (typeof rawTls === 'string' && rawTls.trim().toLowerCase() === 'true')
  const hasReality = isPlainObject(config['reality-opts'])

  if (TLS_IMPLICIT_TYPES.has(nodeType) && !explicitlyFalse) {
    return true
  }
  return explicitlyTrue || hasReality
}

/**
 * 按协议与探测模式选择探测策略
 */
export function selectProbeStrategy(
  node: Pick<NodeTestData, 'type' | 'server' | 'config'>,
  mode: TestMode = 'smart'
): ProbeStrategy {
  const nodeType = (node.type || '').trim().toLowerCase()
  const config = isPlainObject(node.config) ? node.config : {}

  if (nodeType === 'tailscale') {
    return { method: 'unsupported', reason: 'Tailscale 基于身份组网，不支持直连测试' }
  }
  if (nodeType === 'wireguard') {
    return { method: 'unsupported', reason: 'WireGuard 基于 UDP 密钥握手，不支持直连测试' }
  }
  if (NON_PROBEABLE_BUILTIN_TYPES.has(nodeType)) {
    return { method: 'unsupported', reason: '内置策略节点不支持直连测试' }
  }

  if (nodeType === 'openvpn') {
    const proto = typeof config.proto === 'string' ? config.proto.trim().toLowerCase() : 'udp'
    if (proto.startsWith('tcp')) {
      return { method: 'tcp' }
    }
    return { method: 'unsupported', reason: 'OpenVPN (UDP) 不支持直连测试' }
  }

  if (QUIC_TYPES.has(nodeType)) {
    const obfs = typeof config.obfs === 'string' ? config.obfs.trim() : ''
    if (obfs && obfs.toLowerCase() !== 'none') {
      return {
        method: 'unsupported',
        reason: `${node.type} 已启用混淆 (${obfs})，不支持直连探测`,
      }
    }

    if (nodeType === 'hysteria') {
      const hyProto =
        typeof config.protocol === 'string' ? config.protocol.trim().toLowerCase() : 'udp'
      if (hyProto && hyProto !== 'udp') {
        return {
          method: 'unsupported',
          reason: `Hysteria (${hyProto}) 不支持直连探测`,
        }
      }
    }

    if (mode === 'tcp') {
      return { method: 'unsupported', reason: 'UDP/QUIC 协议，请使用智能探测模式' }
    }

    return { method: 'quic' }
  }

  if (mode === 'smart' && isTlsEnabled(nodeType, config)) {
    return {
      method: 'tls',
      servername: extractSni(node),
    }
  }

  return { method: 'tcp' }
}

function classifyProbeError(error: unknown, method: 'tcp' | 'tls' | 'quic'): string {
  const errObj = error as { code?: unknown; message?: unknown } | null
  const code = typeof errObj?.code === 'string' ? errObj.code : ''

  switch (code) {
    case 'ECONNREFUSED':
      return method === 'quic' ? 'UDP 端口拒绝连接' : '端口拒绝连接'
    case 'ETIMEDOUT':
      return method === 'tls'
        ? 'TLS 握手超时'
        : method === 'quic'
          ? 'QUIC/UDP 探测超时（不可达或服务端忽略探测）'
          : '连接超时'
    case 'ECONNRESET':
    case 'EPIPE':
      return method === 'tls' ? 'TLS 握手被重置（可能 SNI 受限）' : '连接被重置'
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'EADDRNOTAVAIL':
      return '网络不可达'
    case 'EACCES':
    case 'EPERM':
      return '网络访问受限'
    default:
      break
  }

  if (method === 'tls') {
    const msg = typeof errObj?.message === 'string' ? errObj.message : ''
    if (code.startsWith('ERR_SSL') || code.startsWith('ERR_TLS') || /handshake|ssl|tls/i.test(msg)) {
      return 'TLS 握手失败'
    }
    return 'TLS 握手失败'
  }

  if (method === 'quic') {
    return 'QUIC 探测失败'
  }

  return 'TCP 连接失败'
}

function probeTcp(
  host: string,
  port: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<ProbeAttemptResult> {
  if (signal?.aborted) {
    return Promise.resolve({ connected: false, latency: null, error: '测试已取消', retryable: false })
  }

  return new Promise((resolve) => {
    const start = performance.now()
    let settled = false
    let socket: net.Socket | null = null
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (result: ProbeAttemptResult) => {
      if (settled) return
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      if (socket && !socket.destroyed) {
        socket.destroy()
      }
      resolve(result)
    }

    const onAbort = () => {
      finish({ connected: false, latency: null, error: '测试已取消', retryable: false })
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    timer = setTimeout(() => {
      finish({ connected: false, latency: null, error: '连接超时', retryable: true })
    }, timeoutMs)

    try {
      socket = new net.Socket()
      socket.setTimeout(timeoutMs)

      socket.once('connect', () => {
        const latency = Math.max(1, Math.round(performance.now() - start))
        finish({ connected: true, latency })
      })
      socket.once('timeout', () => {
        finish({ connected: false, latency: null, error: '连接超时', retryable: true })
      })
      socket.once('error', (err) => {
        finish({
          connected: false,
          latency: null,
          error: classifyProbeError(err, 'tcp'),
          retryable: true,
        })
      })
      socket.once('close', () => {
        finish({ connected: false, latency: null, error: 'TCP 连接失败', retryable: true })
      })

      socket.connect(port, host)
    } catch (err) {
      finish({
        connected: false,
        latency: null,
        error: classifyProbeError(err, 'tcp'),
        retryable: true,
      })
    }
  })
}

function probeTls(
  host: string,
  port: number,
  servername: string | undefined,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<ProbeAttemptResult> {
  if (signal?.aborted) {
    return Promise.resolve({ connected: false, latency: null, error: '测试已取消', retryable: false })
  }

  return new Promise((resolve) => {
    const start = performance.now()
    let settled = false
    let socket: tls.TLSSocket | null = null
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (result: ProbeAttemptResult) => {
      if (settled) return
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      if (socket && !socket.destroyed) {
        socket.destroy()
      }
      resolve(result)
    }

    const onAbort = () => {
      finish({ connected: false, latency: null, error: '测试已取消', retryable: false })
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    timer = setTimeout(() => {
      finish({ connected: false, latency: null, error: 'TLS 握手超时', retryable: true })
    }, timeoutMs)

    try {
      socket = tls.connect({
        host,
        port,
        ...(servername ? { servername } : {}),
        rejectUnauthorized: false,
      })
      socket.setTimeout(timeoutMs)

      socket.once('secureConnect', () => {
        const latency = Math.max(1, Math.round(performance.now() - start))
        finish({ connected: true, latency })
      })
      socket.once('timeout', () => {
        finish({ connected: false, latency: null, error: 'TLS 握手超时', retryable: true })
      })
      socket.once('error', (err) => {
        finish({
          connected: false,
          latency: null,
          error: classifyProbeError(err, 'tls'),
          retryable: true,
        })
      })
      socket.once('close', () => {
        finish({
          connected: false,
          latency: null,
          error: 'TLS 握手未完成即关闭',
          retryable: true,
        })
      })
    } catch (err) {
      finish({
        connected: false,
        latency: null,
        error: classifyProbeError(err, 'tls'),
        retryable: true,
      })
    }
  })
}

/**
 * 构造 RFC 9000 1200 字节 Long Header Initial 包，使用保留版本 0x0A0A0A0A 触发服务端回复 Version Negotiation
 */
function buildQuicProbePacket(): Buffer {
  const buf = Buffer.alloc(1200, 0)
  buf[0] = 0xc0
  buf.writeUInt32BE(0x0a0a0a0a, 1)
  buf[5] = 8
  crypto.randomFillSync(buf, 6, 8)
  buf[14] = 8
  crypto.randomFillSync(buf, 15, 8)
  return buf
}

function probeQuic(
  target: SafeResolvedTarget,
  port: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<ProbeAttemptResult> {
  if (signal?.aborted) {
    return Promise.resolve({ connected: false, latency: null, error: '测试已取消', retryable: false })
  }

  return new Promise((resolve) => {
    const start = performance.now()
    let settled = false
    let socket: dgram.Socket | null = null
    let timer: ReturnType<typeof setTimeout> | undefined

    const finish = (result: ProbeAttemptResult) => {
      if (settled) return
      settled = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      if (socket) {
        try {
          socket.close()
        } catch {
          // 忽略重复关闭错误
        }
      }
      resolve(result)
    }

    const onAbort = () => {
      finish({ connected: false, latency: null, error: '测试已取消', retryable: false })
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    timer = setTimeout(() => {
      finish({
        connected: false,
        latency: null,
        error: 'QUIC/UDP 探测超时（不可达或服务端忽略探测）',
        retryable: true,
      })
    }, timeoutMs)

    try {
      socket = dgram.createSocket(target.family === 6 ? 'udp6' : 'udp4')

      socket.on('message', (msg) => {
        // RFC 9000 Version Negotiation / Long Header 包第 1 字节最高位必为 1 且至少 7 字节
        if (msg.length >= 7 && (msg[0] & 0x80) !== 0) {
          const latency = Math.max(1, Math.round(performance.now() - start))
          finish({ connected: true, latency })
        }
      })

      socket.on('error', (err) => {
        finish({
          connected: false,
          latency: null,
          error: classifyProbeError(err, 'quic'),
          retryable: true,
        })
      })

      // connect 后发送以便接收 ICMP Port Unreachable (ECONNREFUSED)
      socket.connect(port, target.address, () => {
        if (settled || !socket) return
        const packet = buildQuicProbePacket()
        socket.send(packet, (err) => {
          if (err) {
            finish({
              connected: false,
              latency: null,
              error: classifyProbeError(err, 'quic'),
              retryable: true,
            })
          }
        })
      })
    } catch (err) {
      finish({
        connected: false,
        latency: null,
        error: classifyProbeError(err, 'quic'),
        retryable: true,
      })
    }
  })
}

async function resolveTargetsWithCache(
  server: string,
  port: number,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  dnsCache?: Map<string, Promise<SafeResolvedTarget[]>>
): Promise<SafeResolvedTarget[]> {
  if (!dnsCache || typeof server !== 'string' || !server.trim()) {
    return assertSafeConnectTargets(server, port, { timeoutMs, signal })
  }

  const cacheKey = server.trim().toLowerCase()
  let pending = dnsCache.get(cacheKey)
  if (!pending) {
    pending = assertSafeConnectTargets(server, port, { timeoutMs, signal }).catch((err) => {
      // 取消或端口无效等异常不长期保留在缓存中
      if (dnsCache.get(cacheKey) === pending) {
        dnsCache.delete(cacheKey)
      }
      throw err
    })
    dnsCache.set(cacheKey, pending)
  }

  const targets = await pending
  // 若传入的 port 无效仍需在每个节点单独校验
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`无效的目标端口: ${port}`)
  }
  return targets
}

/**
 * 测试单个节点的连通性与延迟
 */
export async function testNodeConnectivity(
  node: NodeTestData,
  timeout: number = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal,
  options: SingleTestOptions = {}
): Promise<TestResult> {
  const testPort = getTestPort(node)
  const clampedTimeout = clampTimeout(timeout)
  const mode = normalizeTestMode(options.mode)
  const strategy = selectProbeStrategy(node, mode)

  if (signal?.aborted) {
    return {
      nodeId: node.id,
      port: testPort,
      status: 'failed',
      connected: false,
      latency: null,
      method: strategy.method,
      error: '测试已取消',
      timestamp: new Date(),
    }
  }

  if (strategy.method === 'unsupported') {
    return {
      nodeId: node.id,
      port: testPort,
      status: 'unsupported',
      connected: false,
      latency: null,
      method: 'unsupported',
      error: strategy.reason,
      timestamp: new Date(),
    }
  }

  const deadline = performance.now() + clampedTimeout

  try {
    const targets = await resolveTargetsWithCache(
      node.server,
      testPort,
      clampedTimeout,
      signal,
      options.dnsCache
    )

    const candidates = targets.slice(0, MAX_TARGET_ATTEMPTS)
    let lastAttempt: ProbeAttemptResult = {
      connected: false,
      latency: null,
      error: '探测失败',
    }

    for (let i = 0; i < candidates.length; i++) {
      if (signal?.aborted) {
        lastAttempt = { connected: false, latency: null, error: '测试已取消', retryable: false }
        break
      }

      const remainingMs = Math.round(deadline - performance.now())
      if (i > 0 && remainingMs < FALLBACK_MIN_REMAINING_MS) {
        break
      }

      const attemptTimeout = Math.max(FALLBACK_MIN_REMAINING_MS, remainingMs)
      const target = candidates[i]

      if (strategy.method === 'tls') {
        lastAttempt = await probeTls(
          target.address,
          testPort,
          strategy.servername,
          attemptTimeout,
          signal
        )
      } else if (strategy.method === 'quic') {
        lastAttempt = await probeQuic(target, testPort, attemptTimeout, signal)
      } else {
        lastAttempt = await probeTcp(target.address, testPort, attemptTimeout, signal)
      }

      if (lastAttempt.connected || lastAttempt.retryable === false) {
        break
      }
    }

    return {
      nodeId: node.id,
      port: testPort,
      status: lastAttempt.connected ? 'connected' : 'failed',
      connected: lastAttempt.connected,
      latency: lastAttempt.connected ? lastAttempt.latency : null,
      method: strategy.method,
      error: lastAttempt.connected ? undefined : lastAttempt.error,
      timestamp: new Date(),
    }
  } catch (error) {
    return {
      nodeId: node.id,
      port: testPort,
      status: 'failed',
      connected: false,
      latency: null,
      method: strategy.method,
      error: error instanceof Error ? error.message : '未知错误',
      timestamp: new Date(),
    }
  }
}

/**
 * 批量测试节点连通性与延迟（共享队列并发工作池，支持流式结果回调与批次内 DNS 缓存）
 */
export async function batchTestNodes(
  nodes: NodeTestData[],
  options: BatchOptions = {}
): Promise<TestResult[]> {
  if (nodes.length === 0) return []

  const concurrency = clampConcurrency(options.concurrency)
  const timeout = clampTimeout(options.timeout)
  const mode = normalizeTestMode(options.mode)
  const signal = options.signal
  const onResult = options.onResult

  const results = new Array<TestResult | undefined>(nodes.length).fill(undefined)
  const dnsCache = new Map<string, Promise<SafeResolvedTarget[]>>()
  let nextIndex = 0
  let completed = 0

  const workerCount = Math.min(concurrency, nodes.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (signal?.aborted) break
      const idx = nextIndex++
      if (idx >= nodes.length) break

      const result = await testNodeConnectivity(nodes[idx], timeout, signal, {
        mode,
        dnsCache,
      })
      results[idx] = result
      if (signal?.aborted && result.error === '测试已取消') {
        break
      }
      completed += 1
      if (onResult) {
        await onResult(result, completed, nodes.length)
      }
    }
  })

  await Promise.all(workers)

  return results.map((res, idx) => {
    if (res) return res
    const strategy = selectProbeStrategy(nodes[idx], mode)
    return {
      nodeId: nodes[idx].id,
      port: getTestPort(nodes[idx]),
      status: 'failed',
      connected: false,
      latency: null,
      method: strategy.method,
      error: '测试已取消',
      timestamp: new Date(),
    }
  })
}
