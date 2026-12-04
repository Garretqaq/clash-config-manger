import type {
  NodeTestMethod,
  NodeTestMode,
  NodeTestResultInfo,
  NodeTestStatus,
  ProxyNode,
} from "./types"

export interface NodeTestSettings {
  mode: NodeTestMode
  timeout: number
  concurrency: number
}

export const DEFAULT_NODE_TEST_SETTINGS: NodeTestSettings = {
  mode: "smart",
  timeout: 3000,
  concurrency: 10,
}

const SETTINGS_STORAGE_KEY = "clash-node-test-settings"

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, Math.round(value)))
}

export function loadNodeTestSettings(): NodeTestSettings {
  if (typeof window === "undefined") return { ...DEFAULT_NODE_TEST_SETTINGS }
  try {
    const raw = window.localStorage.getItem(SETTINGS_STORAGE_KEY)
    if (!raw) return { ...DEFAULT_NODE_TEST_SETTINGS }
    const parsed = JSON.parse(raw) as Partial<NodeTestSettings> | null
    if (!parsed || typeof parsed !== "object") {
      return { ...DEFAULT_NODE_TEST_SETTINGS }
    }
    return {
      mode: parsed.mode === "tcp" ? "tcp" : "smart",
      timeout: clampNumber(parsed.timeout, 500, 15000, DEFAULT_NODE_TEST_SETTINGS.timeout),
      concurrency: clampNumber(
        parsed.concurrency,
        1,
        30,
        DEFAULT_NODE_TEST_SETTINGS.concurrency
      ),
    }
  } catch {
    return { ...DEFAULT_NODE_TEST_SETTINGS }
  }
}

export function saveNodeTestSettings(settings: NodeTestSettings): void {
  if (typeof window === "undefined") return
  try {
    window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings))
  } catch {
    // 忽略隐私模式或存储配额异常
  }
}

function normalizeStatus(raw: unknown, connectedFallback?: unknown): NodeTestStatus | null {
  if (raw === "connected" || raw === "failed" || raw === "unsupported") {
    return raw
  }
  if (typeof connectedFallback === "boolean") {
    return connectedFallback ? "connected" : "failed"
  }
  return null
}

function normalizeMethod(raw: unknown): NodeTestMethod {
  if (raw === "tcp" || raw === "tls" || raw === "quic" || raw === "proxy" || raw === "unsupported") {
    return raw
  }
  return "tcp"
}

export function extractNodeTestResult(node: ProxyNode): NodeTestResultInfo | null {
  const status = normalizeStatus(node.lastTestStatus)
  if (!status) return null

  const testedAt =
    node.lastTestedAt instanceof Date
      ? node.lastTestedAt.toISOString()
      : typeof node.lastTestedAt === "string"
        ? node.lastTestedAt
        : null

  return {
    status,
    connected: status === "connected",
    latency: typeof node.lastLatency === "number" ? node.lastLatency : null,
    port: typeof node.lastTestPort === "number" ? node.lastTestPort : node.port,
    method: normalizeMethod(node.lastTestMethod),
    error: typeof node.lastTestError === "string" ? node.lastTestError : null,
    testedAt,
  }
}

export function normalizeStreamTestResult(
  raw: unknown
): { nodeId: string; info: NodeTestResultInfo } | null {
  if (!raw || typeof raw !== "object") return null
  const obj = raw as Record<string, unknown>
  if (typeof obj.nodeId !== "string" || !obj.nodeId) return null

  const status = normalizeStatus(obj.status, obj.connected) ?? "failed"
  return {
    nodeId: obj.nodeId,
    info: {
      status,
      connected: status === "connected",
      latency: typeof obj.latency === "number" ? obj.latency : null,
      port: typeof obj.port === "number" ? obj.port : 0,
      method: normalizeMethod(obj.method),
      error: typeof obj.error === "string" ? obj.error : null,
      testedAt:
        typeof obj.timestamp === "string" ? obj.timestamp : new Date().toISOString(),
    },
  }
}

export function getLatencyTone(latency: number | null | undefined): "fast" | "slow" {
  if (typeof latency === "number" && latency >= 250) {
    return "slow"
  }
  return "fast"
}

export function getShortErrorLabel(error?: string | null): string {
  if (!error) return "失败"
  if (error.includes("超时")) return "超时"
  if (error.includes("拒绝")) return "拒绝"
  if (error.includes("DNS")) return "DNS"
  if (error.includes("TLS")) return "TLS"
  if (error.includes("内网") || error.includes("保留地址")) return "拦截"
  if (error.includes("不可达")) return "不可达"
  if (error.includes("重置")) return "重置"
  return "失败"
}

export function getMethodLabel(method?: string | null): string {
  switch (method) {
    case "tls":
      return "TLS"
    case "quic":
      return "QUIC"
    case "proxy":
      return "真代理"
    case "unsupported":
      return "不支持"
    default:
      return "TCP"
  }
}

export function formatRelativeTestTime(iso?: string | null): string {
  if (!iso) return ""
  const time = Date.parse(iso)
  if (!Number.isFinite(time)) return ""
  const diffMs = Math.max(0, Date.now() - time)
  if (diffMs < 60_000) return "刚刚"
  const minutes = Math.floor(diffMs / 60_000)
  if (minutes < 60) return `${minutes} 分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  return `${days} 天前`
}

export interface NodeTestSummary {
  total: number
  connected: number
  failed: number
  unsupported: number
  untested: number
}

export function summarizeNodeTestResults(
  nodes: ProxyNode[],
  results: Record<string, NodeTestResultInfo>
): NodeTestSummary {
  let connected = 0
  let failed = 0
  let unsupported = 0
  let untested = 0

  for (const node of nodes) {
    const res = results[node.id]
    if (!res) {
      untested += 1
    } else if (res.status === "connected") {
      connected += 1
    } else if (res.status === "unsupported") {
      unsupported += 1
    } else {
      failed += 1
    }
  }

  return {
    total: nodes.length,
    connected,
    failed,
    unsupported,
    untested,
  }
}

function getStatusRank(res: NodeTestResultInfo | undefined): number {
  if (!res) return 2
  if (res.status === "connected") return 0
  if (res.status === "unsupported") return 1
  return 3
}

export function sortNodesByTestResult(
  nodes: ProxyNode[],
  results: Record<string, NodeTestResultInfo>
): ProxyNode[] {
  return [...nodes].sort((a, b) => {
    const resA = results[a.id]
    const resB = results[b.id]
    const rankDiff = getStatusRank(resA) - getStatusRank(resB)
    if (rankDiff !== 0) return rankDiff
    if (resA?.status === "connected" && resB?.status === "connected") {
      const latA = resA.latency ?? Number.MAX_SAFE_INTEGER
      const latB = resB.latency ?? Number.MAX_SAFE_INTEGER
      return latA - latB
    }
    return 0
  })
}
