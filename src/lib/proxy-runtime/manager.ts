import fs from 'node:fs'
import path from 'node:path'
import net from 'node:net'
import crypto from 'node:crypto'
import { spawn, type ChildProcess } from 'node:child_process'
import { prisma } from '../db'
import {
  PROXY_DIRECT_NODE_ID,
  type ProxyChannelHistoryMetrics,
  type ProxyChannelNodeStatus,
  type ProxyChannelRuntimeStatus,
  type ProxyConnectionItem,
  type ProxyGatewaySettings,
  type ProxyNodeTestState,
  type ProxyProbeResult,
  type ProxyRuntimeStatus,
} from '../types'
import {
  defaultGatewaySettings,
  getMihomoConfigPath,
  getProxyRuntimeDir,
  installMihomoBinary,
  readMihomoVersion,
  resolveMihomoBinary,
} from './binary'
import {
  buildProxyRuntimeConfig,
  channelMatchKey,
  connectionMatchKey,
  exitGroupTag,
  exitNodeTag,
  internalFetchUsername,
  parseJsonHops,
  parseJsonStringArray,
  parseNodeConfig,
  UNSUPPORTED_MIHOMO_NODE_TYPES,
  type BuiltChannel,
  type BuildChannelError,
  type RuntimeChannel,
  type RuntimeGroup,
  type RuntimeNode,
} from './config-builder'
import type { ProxyTarget } from '../proxy-agent'
import { TrafficTracker, type ConnectionsSnapshot, type TrafficSnapshot } from './traffic'
import { readProcessRssBytes } from './process-memory'

export { channelMatchKey, connectionMatchKey, parseNodeConfig }

/**
 * Mihomo 内核进程管理：单例状态 + 串行 reconcile 队列。
 * 所有写操作（配置、启停、切换）都排进队列，避免并发重启打架。
 * @author sgz
 * @since 2026-12-04
 */

const MAX_LOGS = 200
const MAX_RESTART_ATTEMPTS = 5
const API_TIMEOUT_MS = 5_000
const NODE_DELAY_TIMEOUT_MS = 8_000
const NODE_DELAY_API_TIMEOUT_MS = 12_000
const NODE_TEST_CONCURRENCY = 8
const MAX_TEST_ERROR_LENGTH = 180

interface RuntimeLogLine {
  at: string
  stream: 'stdout' | 'stderr' | 'system'
  text: string
}

interface NodeTestCache {
  ok: boolean
  latency: number | null
  error: string | null
  testedAt: number
}

interface RuntimeState {
  child: ChildProcess | null
  started: boolean
  running: boolean
  stopping: boolean
  installed: boolean
  version: string | null
  apiPort: number
  apiSecret: string
  internalFetchPort: number
  internalFetchSecret: string
  internalFetchUserPrefix: string
  onDemandInternalFetchNodeIds: Set<string>
  builtInternalFetchNodeIds: Set<string>
  gatewayEnabled: boolean
  buildErrors: BuildChannelError[]
  channels: BuiltChannel[]
  lastError: string | null
  startedAt: string | null
  binaryPath: string | null
  updatedAt: string | null
  logs: RuntimeLogLine[]
  nodeTests: Map<string, NodeTestCache>
  traffic: TrafficTracker
  queue: Promise<unknown>
  restartTimer: NodeJS.Timeout | null
  restartAttempts: number
}

const GLOBAL_KEY = '__clashProxyRuntime'

function getNodeTests(state: RuntimeState): Map<string, NodeTestCache> {
  if (!state.nodeTests) {
    state.nodeTests = new Map<string, NodeTestCache>()
  }
  return state.nodeTests
}

function getTrafficTracker(state: RuntimeState): TrafficTracker {
  if (!state.traffic) {
    state.traffic = new TrafficTracker()
  }
  return state.traffic
}

function getState(): RuntimeState {
  const holder = globalThis as unknown as Record<string, RuntimeState | undefined>
  if (!holder[GLOBAL_KEY]) {
    holder[GLOBAL_KEY] = {
      child: null,
      started: false,
      running: false,
      stopping: false,
      installed: false,
      version: null,
      apiPort: 0,
      apiSecret: crypto.randomBytes(16).toString('hex'),
      internalFetchPort: 0,
      internalFetchSecret: crypto.randomBytes(16).toString('hex'),
      internalFetchUserPrefix: crypto.randomBytes(4).toString('hex'),
      onDemandInternalFetchNodeIds: new Set<string>(),
      builtInternalFetchNodeIds: new Set<string>(),
      gatewayEnabled: false,
      buildErrors: [],
      channels: [],
      lastError: null,
      startedAt: null,
      binaryPath: null,
      updatedAt: null,
      logs: [],
      nodeTests: new Map<string, NodeTestCache>(),
      traffic: new TrafficTracker(),
      queue: Promise.resolve(),
      restartTimer: null,
      restartAttempts: 0,
    }
  }
  return holder[GLOBAL_KEY]!
}

function appendLog(state: RuntimeState, stream: RuntimeLogLine['stream'], text: string) {
  const at = new Date().toISOString()
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    state.logs.push({ at, stream, text: trimmed })
  }
  if (state.logs.length > MAX_LOGS) {
    state.logs.splice(0, state.logs.length - MAX_LOGS)
  }
}

export function getProxyRuntimeLogs(): RuntimeLogLine[] {
  return [...getState().logs]
}

/** 串行执行：任何 reconcile / 启停都走这个队列 */
function enqueue<T>(task: () => Promise<T>): Promise<T> {
  const state = getState()
  const next = state.queue.then(task, task)
  state.queue = next.catch(() => undefined)
  return next
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.unref()
    server.on('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close(() => (port ? resolve(port) : reject(new Error('无法分配本地端口'))))
    })
  })
}

const DIRECT_FETCH_NODE_TYPES = new Set(['http', 'socks5'])

function ensureInternalFetchSets(state: RuntimeState) {
  if (!state.onDemandInternalFetchNodeIds) {
    state.onDemandInternalFetchNodeIds = new Set<string>()
  }
  if (!state.builtInternalFetchNodeIds) {
    state.builtInternalFetchNodeIds = new Set<string>()
  }
  if (!state.internalFetchSecret) {
    state.internalFetchSecret = crypto.randomBytes(16).toString('hex')
  }
  if (!state.internalFetchUserPrefix) {
    state.internalFetchUserPrefix = crypto.randomBytes(4).toString('hex')
  }
  if (typeof state.internalFetchPort !== 'number') {
    state.internalFetchPort = 0
  }
}

function extractNodeIdFromFetchProxyJson(raw: string | null | undefined): string | null {
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (
      parsed &&
      typeof parsed === 'object' &&
      parsed.mode === 'node' &&
      typeof parsed.nodeId === 'string' &&
      parsed.nodeId.trim()
    ) {
      return parsed.nodeId.trim()
    }
  } catch {
    // 忽略损坏的 JSON
  }
  return null
}

async function loadDbInternalFetchNodeIds(nodes: RuntimeNode[]): Promise<string[]> {
  const [subs, providers] = await Promise.all([
    prisma.subscription.findMany({
      where: { fetchProxy: { not: null } },
      select: { fetchProxy: true },
    }),
    prisma.ruleProvider.findMany({
      where: { fetchProxy: { not: null } },
      select: { fetchProxy: true },
    }),
  ])

  const nodeById = new Map(nodes.map((node) => [node.id, node]))
  const result = new Set<string>()
  for (const row of [...subs, ...providers]) {
    const nodeId = extractNodeIdFromFetchProxyJson(row.fetchProxy)
    if (!nodeId) continue
    const node = nodeById.get(nodeId)
    if (!node) continue
    if (DIRECT_FETCH_NODE_TYPES.has(node.type)) continue
    if (UNSUPPORTED_MIHOMO_NODE_TYPES.has(node.type)) continue
    result.add(nodeId)
  }
  return Array.from(result)
}

async function ensureInternalFetchPort(state: RuntimeState): Promise<void> {
  ensureInternalFetchSets(state)
  if (state.internalFetchPort > 0) return
  state.internalFetchPort = await findFreePort()
}

async function ensureApiPort(state: RuntimeState): Promise<void> {
  if (state.apiPort > 0) return
  state.apiPort = await findFreePort()
}

async function mihomoApi<T>(
  method: string,
  pathname: string,
  body?: unknown,
  timeoutMs = API_TIMEOUT_MS
): Promise<T> {
  const state = getState()
  const response = await fetch(`http://127.0.0.1:${state.apiPort}${pathname}`, {
    method,
    headers: {
      Authorization: `Bearer ${state.apiSecret}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    let detail = ''
    try {
      const errText = await response.text()
      if (errText) {
        const parsed = JSON.parse(errText) as { message?: unknown }
        if (typeof parsed?.message === 'string' && parsed.message.trim()) {
          detail = parsed.message.trim()
        }
      }
    } catch {
      // 忽略响应解析失败
    }
    throw new Error(detail ? `HTTP ${response.status}: ${detail}` : `HTTP ${response.status}`)
  }
  if (response.status === 204) return undefined as T
  const text = await response.text()
  return (text ? JSON.parse(text) : undefined) as T
}

interface BuildSource {
  gateway: ProxyGatewaySettings
  channels: RuntimeChannel[]
  nodes: RuntimeNode[]
  groups: RuntimeGroup[]
}

function parseIntOr(value: number | null | undefined, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

async function loadBuildSource(): Promise<BuildSource> {
  const defaults = defaultGatewaySettings()
  const [gatewayRow, channelRows, nodeRows, groupRows] = await Promise.all([
    prisma.proxyGatewayConfig.findUnique({ where: { id: 'default' } }),
    prisma.proxyChannel.findMany({
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.proxyNode.findMany(),
    prisma.group.findMany({
      include: {
        nodes: {
          select: { id: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        },
      },
    }),
  ])

  const gateway: ProxyGatewaySettings = gatewayRow
    ? {
        enabled: gatewayRow.enabled,
        listenAddress: gatewayRow.listenAddress || defaults.listenAddress,
        listenPort: parseIntOr(gatewayRow.listenPort, defaults.listenPort),
        protocol: (gatewayRow.protocol as ProxyGatewaySettings['protocol']) || 'mixed',
      }
    : defaults

  const channels: RuntimeChannel[] = channelRows.map((row) => ({
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    accessMode: row.accessMode === 'standalone' ? 'standalone' : 'gateway',
    username: row.username,
    password: row.password,
    listenAddress: row.listenAddress,
    listenPort: typeof row.listenPort === 'number' ? row.listenPort : null,
    protocol: (row.protocol as RuntimeChannel['protocol']) || 'mixed',
    strategy: (row.strategy as RuntimeChannel['strategy']) || 'manual',
    loadBalanceStrategy: (row.loadBalanceStrategy as RuntimeChannel['loadBalanceStrategy']) || 'round-robin',
    hashKey: row.hashKey,
    nodeIds: parseJsonStringArray(row.nodeIds),
    groupIds: parseJsonStringArray(row.groupIds),
    filter: row.filter,
    excludeFilter: row.excludeFilter,
    blockedNodeIds: parseJsonStringArray(row.blockedNodeIds),
    chainHops: parseJsonHops(row.chainHops),
    probeUrl: row.probeUrl,
    probeInterval: row.probeInterval,
    activeNodeId: row.activeNodeId,
  }))

  const nodes: RuntimeNode[] = nodeRows.map((row) => ({
    id: row.id,
    name: row.name,
    type: row.type,
    server: row.server,
    port: row.port,
    config: parseNodeConfig(row.config),
  }))

  const groups: RuntimeGroup[] = groupRows.map((row) => ({
    id: row.id,
    name: row.name,
    nodeIds: row.nodes.map((node) => node.id),
  }))

  return { gateway, channels, nodes, groups }
}

function writeConfigFile(yamlText: string): string {
  const dir = getProxyRuntimeDir()
  fs.mkdirSync(dir, { recursive: true })
  const target = getMihomoConfigPath()
  const temp = `${target}.tmp-${process.pid}`
  fs.writeFileSync(temp, yamlText, { mode: 0o600 })
  fs.renameSync(temp, target)
  return target
}

function attachLogs(state: RuntimeState, child: ChildProcess) {
  child.stdout?.on('data', (chunk: Buffer) => appendLog(state, 'stdout', chunk.toString()))
  child.stderr?.on('data', (chunk: Buffer) => appendLog(state, 'stderr', chunk.toString()))
}

function resetRestartBackoff(state: RuntimeState) {
  if (state.restartTimer) {
    clearTimeout(state.restartTimer)
    state.restartTimer = null
  }
  state.restartAttempts = 0
}

function scheduleRestart(state: RuntimeState, reason: string) {
  if (state.stopping) return
  if (state.restartAttempts >= MAX_RESTART_ATTEMPTS) {
    state.lastError = `${reason}；自动重启次数过多，已停止`
    appendLog(state, 'system', state.lastError)
    return
  }
  state.lastError = reason
  const delay = Math.min(30_000, 1_000 * 2 ** state.restartAttempts)
  state.restartAttempts += 1
  appendLog(state, 'system', `${reason}；${delay}ms 后尝试重启`)
  if (state.restartTimer) clearTimeout(state.restartTimer)
  state.restartTimer = setTimeout(() => {
    state.restartTimer = null
    enqueue(async () => {
      if (state.stopping) return
      await doReconcile()
    }).catch(() => undefined)
  }, delay)
}

function spawnProcess(state: RuntimeState, binary: string, configPath: string) {
  const dir = getProxyRuntimeDir()
  const child = spawn(binary, ['-d', dir, '-f', configPath], {
    cwd: dir,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  state.child = child
  state.running = true
  state.startedAt = new Date().toISOString()
  state.binaryPath = binary
  // 不在这里重置 restartAttempts / lastError，需等 API 实际就绪才视为恢复成功
  attachLogs(state, child)
  appendLog(state, 'system', `Mihomo 已启动（pid ${child.pid ?? '?'}）`)

  child.on('error', (error) => {
    if (state.child !== child) return
    state.child = null
    state.running = false
    state.startedAt = null
    scheduleRestart(state, `Mihomo 启动失败: ${error.message}`)
  })

  child.on('exit', (code, signal) => {
    if (state.child !== child) return
    state.child = null
    state.running = false
    state.startedAt = null
    if (state.stopping) {
      appendLog(state, 'system', 'Mihomo 已停止')
      return
    }
    scheduleRestart(state, `Mihomo 进程退出（code=${code ?? 'null'}, signal=${signal ?? 'null'}）`)
  })
}

async function stopProcess(): Promise<void> {
  const state = getState()
  const child = state.child
  if (!child) {
    state.running = false
    state.startedAt = null
    return
  }
  state.stopping = true
  if (state.restartTimer) {
    clearTimeout(state.restartTimer)
    state.restartTimer = null
  }
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      resolve()
    }, 3_000)
    child.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    child.kill('SIGTERM')
  })
  state.child = null
  state.running = false
  state.startedAt = null
  state.stopping = false
  state.restartAttempts = 0
  ensureInternalFetchSets(state)
  state.builtInternalFetchNodeIds.clear()
  getNodeTests(state).clear()
  getTrafficTracker(state).reset()
}

interface ApiProxyGroup {
  now?: string
  all?: string[]
  alive?: boolean
  history?: Array<{ time?: string; delay?: number }>
}

interface ApiProxiesResponse {
  proxies?: Record<string, ApiProxyGroup>
}

type ApiConnections = ConnectionsSnapshot

function resolveActiveNode(channel: BuiltChannel, proxyGroup: ApiProxyGroup | undefined) {
  const nowTag = proxyGroup?.now
  if (!nowTag) return { activeTag: null, activeNodeId: null, activeNodeName: null }
  const matched = channel.nodes.find((node) => node.tag === nowTag)
  return {
    activeTag: nowTag,
    activeNodeId: matched?.nodeId ?? null,
    activeNodeName: matched?.nodeName ?? nowTag,
  }
}

async function restoreManualSelections(channels: BuiltChannel[]) {
  for (const channel of channels) {
    if (channel.strategy !== 'manual' || !channel.activeTag) continue
    try {
      await mihomoApi('PUT', `/proxies/${encodeURIComponent(channel.proxyTag)}`, {
        name: channel.activeTag,
      })
    } catch {
      // 活跃节点可能已不存在，忽略即可
    }
  }
}

async function doReconcile(): Promise<void> {
  const state = getState()
  state.started = true
  ensureInternalFetchSets(state)
  await ensureApiPort(state)

  const source = await loadBuildSource()
  const dbInternalNodeIds = await loadDbInternalFetchNodeIds(source.nodes)
  const internalNodeIds = Array.from(
    new Set([...dbInternalNodeIds, ...Array.from(state.onDemandInternalFetchNodeIds)])
  )
  if (internalNodeIds.length > 0) {
    await ensureInternalFetchPort(state)
  }

  const result = buildProxyRuntimeConfig({
    gateway: source.gateway,
    channels: source.channels,
    nodes: source.nodes,
    groups: source.groups,
    apiPort: state.apiPort,
    apiSecret: state.apiSecret,
    ...(internalNodeIds.length > 0
      ? {
          internalFetch: {
            port: state.internalFetchPort,
            password: state.internalFetchSecret,
            userPrefix: state.internalFetchUserPrefix,
            nodeIds: internalNodeIds,
          },
        }
      : {}),
  })

  state.gatewayEnabled = source.gateway.enabled
  state.buildErrors = result.errors
  state.channels = result.channels
  state.builtInternalFetchNodeIds = new Set(result.internalFetchNodeIds)
  state.updatedAt = new Date().toISOString()

  const binary = resolveMihomoBinary()
  state.installed = Boolean(binary)
  state.version = binary ? readMihomoVersion(binary) : null
  state.binaryPath = binary

  const hasBuildable = result.channels.length > 0 || result.internalFetchNodeIds.length > 0
  if (!hasBuildable) {
    const hasPendingGatewayChannel = source.channels.some(
      (channel) => channel.enabled && channel.accessMode === 'gateway'
    )
    if (result.errors.length > 0) {
      state.lastError = result.errors[0].error
    } else if (hasPendingGatewayChannel && !source.gateway.enabled) {
      state.lastError = '共享网关未启用，通道暂未运行'
    } else {
      state.lastError = null
    }
    if (state.running) {
      await stopProcess()
      appendLog(state, 'system', '没有可用通道，已停止 Mihomo')
    }
    return
  }

  if (!binary) {
    state.lastError = '未安装 Mihomo 内核'
    if (state.running) await stopProcess()
    return
  }

  const configPath = writeConfigFile(result.yaml)

  if (state.running && state.child) {
    try {
      await mihomoApi('PUT', '/configs?force=true', { path: configPath })
      state.restartAttempts = 0
      state.lastError = null
      appendLog(state, 'system', '配置已热重载')
      await restoreManualSelections(result.channels)
      return
    } catch (error) {
      appendLog(
        state,
        'system',
        `热重载失败，改为重启进程: ${error instanceof Error ? error.message : String(error)}`
      )
      await stopProcess()
    }
  }

  spawnProcess(state, binary, configPath)
  const ready = await waitForApi(state)
  if (ready) {
    state.restartAttempts = 0
    state.lastError = null
    await restoreManualSelections(result.channels)
  } else if (state.running) {
    appendLog(state, 'system', 'Mihomo API 就绪超时，跳过恢复手动节点')
  }
}

/** 给 Mihomo 一点启动时间，返回是否成功连通 API */
async function waitForApi(state: RuntimeState): Promise<boolean> {
  const deadline = Date.now() + 5_000
  while (Date.now() < deadline) {
    if (!state.running) return false
    try {
      await mihomoApi('GET', '/version')
      return true
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
  }
  return false
}

export async function getProxyRuntimeStatus(): Promise<ProxyRuntimeStatus> {
  const state = getState()
  const base: ProxyRuntimeStatus = {
    installed: state.installed,
    version: state.version,
    running: state.running,
    gatewayEnabled: state.gatewayEnabled,
    channels: [],
    buildErrors: state.buildErrors,
    uploadTotal: 0,
    downloadTotal: 0,
    uploadSpeed: 0,
    downloadSpeed: 0,
    memory: 0,
    pid: state.running ? (state.child?.pid ?? null) : null,
    startedAt: state.running ? state.startedAt : null,
    binaryPath: state.binaryPath ?? null,
    tcpConnections: 0,
    udpConnections: 0,
    peakUploadSpeed: 0,
    peakUploadAt: null,
    peakDownloadSpeed: 0,
    peakDownloadAt: null,
    history: [],
    updatedAt: state.updatedAt,
    lastError: state.lastError,
  }

  let proxyGroups: Record<string, ApiProxyGroup> = {}
  let traffic: TrafficSnapshot | null = null
  if (state.running) {
    try {
      const [proxiesRes, conns, processRss] = await Promise.all([
        mihomoApi<ApiProxiesResponse>('GET', '/proxies'),
        mihomoApi<ApiConnections>('GET', '/connections'),
        readProcessRssBytes(state.child?.pid),
      ])
      proxyGroups = proxiesRes?.proxies ?? {}
      const resolvedMemory =
        processRss !== null && processRss > 0
          ? processRss
          : typeof conns?.memory === 'number' && Number.isFinite(conns.memory) && conns.memory > 0
            ? conns.memory
            : 0
      traffic = getTrafficTracker(state).update(Date.now(), { ...conns, memory: resolvedMemory })
      base.uploadTotal = traffic.uploadTotal
      base.downloadTotal = traffic.downloadTotal
      base.uploadSpeed = traffic.uploadSpeed
      base.downloadSpeed = traffic.downloadSpeed
      base.memory = traffic.memory
      base.tcpConnections = traffic.tcpConnections
      base.udpConnections = traffic.udpConnections
      base.peakUploadSpeed = traffic.peakUploadSpeed
      base.peakUploadAt = traffic.peakUploadAt
      base.peakDownloadSpeed = traffic.peakDownloadSpeed
      base.peakDownloadAt = traffic.peakDownloadAt
      const keyToChannelId = new Map<string, string>()
      for (const ch of state.channels) {
        const key = channelMatchKey(ch)
        if (key) keyToChannelId.set(key, ch.channelId)
      }
      base.history = traffic.history.map((point, index) => {
        const tickMap = traffic?.channelHistory[index]
        if (!tickMap || tickMap.size === 0) return point
        const channels: Record<string, ProxyChannelHistoryMetrics> = {}
        let hasEntry = false
        tickMap.forEach((metrics, matchKey) => {
          const channelId = keyToChannelId.get(matchKey)
          if (channelId) {
            channels[channelId] = metrics
            hasEntry = true
          }
        })
        return hasEntry ? { ...point, channels } : point
      })
      base.updatedAt = new Date().toISOString()
    } catch (error) {
      base.lastError = base.lastError ?? (error instanceof Error ? error.message : '读取运行状态失败')
    }
  }

  const nodeTests = getNodeTests(state)

  base.channels = state.channels.map<ProxyChannelRuntimeStatus>((channel) => {
    const key = channelMatchKey(channel)
    const active = resolveActiveNode(channel, proxyGroups[channel.proxyTag])
    const buildError = state.buildErrors.find((item) => item.channelId === channel.channelId)
    const prefix = `${channel.proxyTag}_n_`
    const exitNodes: ProxyChannelNodeStatus[] = channel.nodes
      .filter((node) => node.tag.startsWith(prefix))
      .map((node) => {
        const latencyInfo = resolveNodeLatency(proxyGroups[node.tag], nodeTests.get(node.tag))
        return {
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          ...latencyInfo,
        }
      })
    const activeNodeInfo = active.activeNodeId
      ? exitNodes.find((item) => item.nodeId === active.activeNodeId)
      : undefined
    const channelTraffic = traffic?.channels.get(key)
    return {
      channelId: channel.channelId,
      running: state.running && (channel.accessMode === 'standalone' || state.gatewayEnabled),
      nodeCount: exitNodes.length,
      nodes: exitNodes,
      proxyTag: channel.proxyTag,
      activeNodeId: active.activeNodeId,
      activeNodeName: active.activeNodeName,
      activeLatency: activeNodeInfo?.latency ?? null,
      activeTestStatus: activeNodeInfo?.testStatus ?? 'untested',
      activeTestError: activeNodeInfo?.testError ?? null,
      connections: channelTraffic?.connections ?? 0,
      tcpConnections: channelTraffic?.tcpConnections ?? 0,
      udpConnections: channelTraffic?.udpConnections ?? 0,
      upload: channelTraffic?.upload ?? 0,
      download: channelTraffic?.download ?? 0,
      uploadSpeed: channelTraffic?.uploadSpeed ?? 0,
      downloadSpeed: channelTraffic?.downloadSpeed ?? 0,
      peakUploadSpeed: channelTraffic?.peakUploadSpeed ?? 0,
      peakUploadAt: channelTraffic?.peakUploadAt ?? null,
      peakDownloadSpeed: channelTraffic?.peakDownloadSpeed ?? 0,
      peakDownloadAt: channelTraffic?.peakDownloadAt ?? null,
      lastError: buildError?.error ?? null,
    }
  })

  return base
}

function resolveNodeLatency(
  proxyInfo: ApiProxyGroup | undefined,
  memTest: NodeTestCache | undefined
): {
  latency: number | null
  testStatus: ProxyNodeTestState
  testError: string | null
} {
  const history = Array.isArray(proxyInfo?.history) ? proxyInfo.history : []
  const lastHistory = history.length > 0 ? history[history.length - 1] : undefined
  const historyTime = lastHistory?.time ? Date.parse(lastHistory.time) : NaN
  const historyDelay = typeof lastHistory?.delay === 'number' ? lastHistory.delay : null

  if (
    memTest &&
    (historyDelay === null || !Number.isFinite(historyTime) || memTest.testedAt >= historyTime)
  ) {
    return {
      latency: memTest.ok ? memTest.latency : null,
      testStatus: memTest.ok ? 'ok' : 'failed',
      testError: memTest.ok ? null : memTest.error,
    }
  }

  if (historyDelay !== null) {
    if (historyDelay > 0) {
      return { latency: historyDelay, testStatus: 'ok', testError: null }
    }
    return { latency: null, testStatus: 'failed', testError: '测速超时或节点不可达' }
  }

  return { latency: null, testStatus: 'untested', testError: null }
}

export type RuntimeAction = 'reload' | 'restart' | 'stop' | 'download-binary'

export async function performRuntimeAction(action: RuntimeAction): Promise<ProxyRuntimeStatus> {
  if (action === 'download-binary') {
    if (process.env.MIHOMO_BIN?.trim()) {
      throw new Error('已通过环境变量 MIHOMO_BIN 固定内核路径，无法在线更新')
    }
    const installed = await installMihomoBinary({
      beforeReplace: async () => {
        await enqueue(async () => {
          resetRestartBackoff(getState())
          await stopProcess()
        })
      },
    })
    if (!installed.ok) {
      const state = getState()
      state.lastError = installed.error
      throw new Error(installed.error)
    }
    appendLog(getState(), 'system', `Mihomo 内核已更新: ${installed.path}（${installed.version ?? '未知版本'}）`)
  }

  await enqueue(async () => {
    const state = getState()
    resetRestartBackoff(state)
    if (action === 'stop') {
      await stopProcess()
      state.channels = []
      state.buildErrors = []
      ensureInternalFetchSets(state)
      state.onDemandInternalFetchNodeIds.clear()
      state.builtInternalFetchNodeIds.clear()
      state.lastError = null
      state.updatedAt = new Date().toISOString()
      return
    }
    if (action === 'restart' || action === 'download-binary') {
      await stopProcess()
    }
    await doReconcile()
  })

  return getProxyRuntimeStatus()
}

/** 应用启动时调用：只执行一次 reconcile，没有启用通道则不会拉起进程 */
export async function ensureProxyRuntimeStarted(): Promise<void> {
  const state = getState()
  if (state.started) return
  await enqueue(async () => {
    if (state.started) return
    await doReconcile()
  }).catch((error) => {
    state.lastError = error instanceof Error ? error.message : String(error)
    appendLog(state, 'system', `初始化代理运行时失败: ${state.lastError}`)
  })
}

export async function reconcileProxyRuntime(): Promise<void> {
  await enqueue(() => {
    resetRestartBackoff(getState())
    return doReconcile()
  })
}

export function isChannelRunning(channelId: string): boolean {
  const state = getState()
  if (!state.running) return false
  const channel = state.channels.find((item) => item.channelId === channelId)
  if (!channel) return false
  return channel.accessMode === 'standalone' || state.gatewayEnabled
}

/**
 * 为非 HTTP/SOCKS5 协议节点获取内置 Mihomo 回环 SOCKS5 代理目标（免建代理通道）
 */
export async function resolveInternalNodeFetchProxy(nodeId: string): Promise<ProxyTarget> {
  const state = getState()
  ensureInternalFetchSets(state)

  const buildTarget = (): ProxyTarget => ({
    type: 'socks5',
    host: '127.0.0.1',
    port: state.internalFetchPort,
    username: internalFetchUsername(state.internalFetchUserPrefix, nodeId),
    password: state.internalFetchSecret,
  })

  if (
    state.running &&
    state.internalFetchPort > 0 &&
    state.builtInternalFetchNodeIds.has(nodeId)
  ) {
    return buildTarget()
  }

  await enqueue(async () => {
    ensureInternalFetchSets(state)
    if (
      state.running &&
      state.internalFetchPort > 0 &&
      state.builtInternalFetchNodeIds.has(nodeId)
    ) {
      return
    }
    state.onDemandInternalFetchNodeIds.add(nodeId)
    resetRestartBackoff(state)
    await doReconcile()
  })

  if (!state.installed) {
    throw new Error(
      '未安装 Mihomo 内核，无法代理该协议节点（请先在「代理网关」页面安装内核，或改用 http/socks5 节点）'
    )
  }
  if (
    !state.running ||
    state.internalFetchPort <= 0 ||
    !state.builtInternalFetchNodeIds.has(nodeId)
  ) {
    throw new Error('内置代理运行时未能加载该节点，请检查节点配置或代理网关日志')
  }

  return buildTarget()
}

export function killProxyRuntimeSync(): void {
  const state = getState()
  if (state.restartTimer) {
    clearTimeout(state.restartTimer)
    state.restartTimer = null
  }
  const child = state.child
  if (!child) return
  state.stopping = true
  state.child = null
  state.running = false
  try {
    child.kill('SIGTERM')
  } catch {
    // 进程可能已退出
  }
}

export async function shutdownProxyRuntime(): Promise<void> {
  const state = getState()
  if (state.restartTimer) {
    clearTimeout(state.restartTimer)
    state.restartTimer = null
  }
  await stopProcess()
  state.started = false
}

export interface ChannelNodeTestResult {
  nodeId: string
  nodeName: string
  ok: boolean
  latency: number | null
  error: string | null
}

function truncateTestError(error: string | null | undefined): string {
  const clean = (error ?? '').replace(/\s+/g, ' ').trim()
  if (!clean) return '测试失败'
  return clean.length > MAX_TEST_ERROR_LENGTH
    ? `${clean.slice(0, MAX_TEST_ERROR_LENGTH - 1)}…`
    : clean
}

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let nextIndex = 0
  const workerCount = Math.min(limit, items.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await worker(items[index])
      }
    })
  )
  return results
}

/** 通过 Mihomo 内核做真代理延迟测试，并回写节点池测试结果 */
export async function testChannelNodes(
  channelId: string,
  nodeIds?: string[]
): Promise<ChannelNodeTestResult[]> {
  const state = getState()
  if (!state.running) throw new Error('代理运行时未运行')
  const channel = state.channels.find((item) => item.channelId === channelId)
  if (!channel) throw new Error('通道未运行或缺少可用节点')

  const prefix = `${channel.proxyTag}_n_`
  const targets = channel.nodes.filter(
    (node) =>
      node.tag.startsWith(prefix) && (!nodeIds || nodeIds.length === 0 || nodeIds.includes(node.nodeId))
  )
  if (targets.length === 0) return []

  const probeUrl = encodeURIComponent(channel.probeUrl)
  const results = await runWithConcurrency(targets, NODE_TEST_CONCURRENCY, async (node): Promise<ChannelNodeTestResult> => {
    try {
      const data = await mihomoApi<{ delay?: number }>(
        'GET',
        `/proxies/${encodeURIComponent(node.tag)}/delay?timeout=${NODE_DELAY_TIMEOUT_MS}&url=${probeUrl}`,
        undefined,
        NODE_DELAY_API_TIMEOUT_MS
      )
      if (typeof data?.delay === 'number' && data.delay > 0) {
        return {
          nodeId: node.nodeId,
          nodeName: node.nodeName,
          ok: true,
          latency: data.delay,
          error: null,
        }
      }
      return {
        nodeId: node.nodeId,
        nodeName: node.nodeName,
        ok: false,
        latency: null,
        error: '测速超时或节点不可达',
      }
    } catch (error) {
      return {
        nodeId: node.nodeId,
        nodeName: node.nodeName,
        ok: false,
        latency: null,
        error: error instanceof Error ? error.message : '测试失败',
      }
    }
  })

  const testedAt = new Date()
  const testedMs = testedAt.getTime()
  const nodeTests = getNodeTests(state)
  const tagByNodeId = new Map(targets.map((node) => [node.nodeId, node.tag]))
  for (const item of results) {
    const tag = tagByNodeId.get(item.nodeId)
    if (tag) {
      nodeTests.set(tag, {
        ok: item.ok,
        latency: item.latency,
        error: item.ok ? null : truncateTestError(item.error),
        testedAt: testedMs,
      })
    }
  }

  await prisma.$transaction(
    // 「本机直连」不是节点池里的节点，只记在运行态测速缓存
    results.filter((item) => item.nodeId !== PROXY_DIRECT_NODE_ID).map((item) =>
      prisma.proxyNode.updateMany({
        where: { id: item.nodeId },
        data: {
          lastTestStatus: item.ok ? 'connected' : 'failed',
          lastLatency: item.latency,
          lastTestMethod: 'proxy',
          lastTestError: item.ok ? null : truncateTestError(item.error),
          lastTestedAt: testedAt,
        },
      })
    )
  )

  return results
}

/** 手动策略切换通道出口节点 */
export async function switchChannelNode(channelId: string, nodeId: string): Promise<void> {
  const state = getState()
  if (!state.running) throw new Error('代理运行时未运行')
  const channel = state.channels.find((item) => item.channelId === channelId)
  if (!channel) throw new Error('通道未运行或缺少可用节点')
  if (channel.strategy !== 'manual') throw new Error('只有手动策略的通道支持切换节点')
  const node = channel.nodes.find((item) => item.nodeId === nodeId && item.tag.startsWith(`${channel.proxyTag}_n_`))
  if (!node) throw new Error('节点不在该通道的可用列表中')

  await mihomoApi('PUT', `/proxies/${encodeURIComponent(channel.proxyTag)}`, { name: node.tag })
  await prisma.proxyChannel.update({ where: { id: channelId }, data: { activeNodeId: nodeId } })
  channel.activeTag = node.tag
}

/** 断开通道当前所有连接 */
export async function disconnectChannel(channelId: string): Promise<number> {
  const state = getState()
  if (!state.running) throw new Error('代理运行时未运行')
  const channel = state.channels.find((item) => item.channelId === channelId)
  if (!channel) throw new Error('通道未运行或缺少可用节点')
  const key = channelMatchKey(channel)
  if (!key) return 0

  const data = await mihomoApi<ApiConnections>('GET', '/connections')
  const matched = (data.connections ?? []).filter(
    (conn) => connectionMatchKey(conn.metadata) === key
  )
  await Promise.all(
    matched.map((conn) =>
      mihomoApi('DELETE', `/connections/${encodeURIComponent(conn.id)}`).catch(() => undefined)
    )
  )
  return matched.length
}

export function channelProxyTag(channelId: string): string {
  return exitGroupTag(channelId)
}

export function channelNodeTag(channelId: string, nodeId: string): string {
  return exitNodeTag(channelId, nodeId)
}

/** 列出当前所有活跃连接明细（已映射通道名称与可读出口节点名） */
export async function listActiveConnections(): Promise<ProxyConnectionItem[]> {
  const state = getState()
  if (!state.running) return []

  const data = await mihomoApi<ApiConnections>('GET', '/connections')
  const channelByKey = new Map<string, { channelId: string; channelName: string }>()
  const nodeNameByTag = new Map<string, string>()

  for (const ch of state.channels) {
    const key = channelMatchKey(ch)
    if (key) {
      channelByKey.set(key, { channelId: ch.channelId, channelName: ch.channelName })
    }
    for (const node of ch.nodes) {
      nodeNameByTag.set(node.tag, node.nodeName)
    }
  }

  const items: ProxyConnectionItem[] = (data.connections ?? []).map((conn) => {
    const meta = conn.metadata
    const key = connectionMatchKey(meta)
    const chInfo = key ? channelByKey.get(key) : undefined
    const chains = Array.isArray(conn.chains) ? conn.chains : []

    let outboundName = ''
    for (const tag of chains) {
      const mapped = nodeNameByTag.get(tag)
      if (mapped) {
        outboundName = mapped
        break
      }
    }
    if (!outboundName) {
      outboundName = chains[0] || 'DIRECT'
    }

    const host = meta?.host?.trim() || meta?.destinationIP?.trim() || '未知'
    const destinationIP = meta?.destinationIP?.trim() || ''
    const destinationPort = meta?.destinationPort ? String(meta.destinationPort) : ''
    const rule = [conn.rule, conn.rulePayload].filter(Boolean).join(' ')

    return {
      id: conn.id,
      host,
      destinationIP,
      destinationPort,
      network: (meta?.network || '').toUpperCase(),
      inboundType: meta?.type || '',
      channelId: chInfo?.channelId ?? null,
      channelName: chInfo?.channelName ?? null,
      outboundName,
      rule,
      upload: typeof conn.upload === 'number' && Number.isFinite(conn.upload) ? conn.upload : 0,
      download: typeof conn.download === 'number' && Number.isFinite(conn.download) ? conn.download : 0,
      start: conn.start ?? '',
    }
  })

  items.sort((a, b) => b.download + b.upload - (a.download + a.upload))
  return items
}

/** 断开单条活跃连接 */
export async function closeConnection(connectionId: string): Promise<void> {
  const state = getState()
  if (!state.running) return
  await mihomoApi('DELETE', `/connections/${encodeURIComponent(connectionId)}`)
}

/** 断开当前全部活跃连接 */
export async function closeAllConnections(): Promise<void> {
  const state = getState()
  if (!state.running) return
  await mihomoApi('DELETE', '/connections')
}
