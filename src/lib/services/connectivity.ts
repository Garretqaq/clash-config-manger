import net from 'node:net'
import { assertSafeConnectTarget } from '../network-guard'

export interface TestResult {
  nodeId: string
  port: number
  connected: boolean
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

interface BatchOptions {
  concurrency?: number
  timeout?: number
  signal?: AbortSignal
}

const MIN_CONCURRENCY = 1
const MAX_CONCURRENCY = 20
const DEFAULT_CONCURRENCY = 5

const MIN_TIMEOUT_MS = 500
const MAX_TIMEOUT_MS = 10000
const DEFAULT_TIMEOUT_MS = 3000

function clampConcurrency(concurrency?: number): number {
  if (typeof concurrency !== 'number' || !Number.isFinite(concurrency)) {
    return DEFAULT_CONCURRENCY
  }
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.floor(concurrency)))
}

function clampTimeout(timeout?: number): number {
  if (typeof timeout !== 'number' || !Number.isFinite(timeout)) {
    return DEFAULT_TIMEOUT_MS
  }
  return Math.min(MAX_TIMEOUT_MS, Math.max(MIN_TIMEOUT_MS, Math.round(timeout)))
}

/**
 * 从节点配置中获取测速端口（兼容数字型与范围字符串 mport）
 */
function getTestPort(node: NodeTestData): number {
  const mport = node.config?.mport

  if (typeof mport === 'number' && Number.isInteger(mport) && mport >= 1 && mport <= 65535) {
    return mport
  }

  if (typeof mport === 'string') {
    const trimmed = mport.trim()
    if (trimmed.includes('-')) {
      const [startPort] = trimmed.split('-')
      if (/^\d+$/.test(startPort.trim())) {
        const parsed = Number(startPort.trim())
        if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
          return parsed
        }
      }
    } else if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed)
      if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
        return parsed
      }
    }
  }

  return node.port
}

/**
 * 测试单个节点的 TCP 连通性
 */
export async function testNodeConnectivity(
  node: NodeTestData,
  timeout: number = DEFAULT_TIMEOUT_MS,
  signal?: AbortSignal
): Promise<TestResult> {
  const testPort = getTestPort(node)
  const clampedTimeout = clampTimeout(timeout)

  if (signal?.aborted) {
    return {
      nodeId: node.id,
      port: testPort,
      connected: false,
      error: '测试已取消',
      timestamp: new Date(),
    }
  }

  try {
    const safeTarget = await assertSafeConnectTarget(node.server, testPort)
    const connected = await testTCPConnection(safeTarget.address, testPort, clampedTimeout, signal)
    return {
      nodeId: node.id,
      port: testPort,
      connected,
      error: connected ? undefined : signal?.aborted ? '测试已取消' : 'TCP 连接失败',
      timestamp: new Date(),
    }
  } catch (error) {
    return {
      nodeId: node.id,
      port: testPort,
      connected: false,
      error: error instanceof Error ? error.message : '未知错误',
      timestamp: new Date(),
    }
  }
}

/**
 * TCP 端口连接测试（含 settled 幂等守卫、同步异常清理与 AbortSignal 支持）
 */
function testTCPConnection(
  host: string,
  port: number,
  timeout: number,
  signal?: AbortSignal
): Promise<boolean> {
  if (signal?.aborted) {
    return Promise.resolve(false)
  }

  return new Promise((resolve) => {
    let settled = false
    let socket: net.Socket | null = null

    const finish = (result: boolean) => {
      if (settled) return
      settled = true
      if (signal) {
        signal.removeEventListener('abort', onAbort)
      }
      if (socket && !socket.destroyed) {
        socket.destroy()
      }
      resolve(result)
    }

    const onAbort = () => {
      finish(false)
    }

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true })
    }

    try {
      socket = new net.Socket()
      socket.setTimeout(timeout)

      socket.once('connect', () => finish(true))
      socket.once('error', () => finish(false))
      socket.once('timeout', () => finish(false))
      socket.once('close', () => finish(false))

      socket.connect(port, host)
    } catch {
      finish(false)
    }
  })
}

/**
 * 批量测试节点 TCP 连通性（共享队列并发工作池，消除长尾等待）
 */
export async function batchTestNodes(
  nodes: NodeTestData[],
  options: BatchOptions = {}
): Promise<TestResult[]> {
  if (nodes.length === 0) return []

  const concurrency = clampConcurrency(options.concurrency)
  const timeout = clampTimeout(options.timeout)
  const signal = options.signal

  const results = new Array<TestResult | undefined>(nodes.length).fill(undefined)
  let nextIndex = 0

  const workerCount = Math.min(concurrency, nodes.length)
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      if (signal?.aborted) break
      const idx = nextIndex++
      if (idx >= nodes.length) break
      results[idx] = await testNodeConnectivity(nodes[idx], timeout, signal)
    }
  })

  await Promise.all(workers)

  return results.map(
    (res, idx) =>
      res ?? {
        nodeId: nodes[idx].id,
        port: getTestPort(nodes[idx]),
        connected: false,
        error: '测试已取消',
        timestamp: new Date(),
      }
  )
}
