import type { ProxyChannelHistoryMetrics, ProxyRuntimeHistoryPoint } from '../types'
import { connectionMatchKey } from './config-builder'

/**
 * 代理运行期流量统计与速率追踪：
 * - 按连接 ID 增量累加各通道本次运行期的累计流量，连接关闭后不回落；
 * - 汇总全局累计流量（优先使用 Mihomo 原生 uploadTotal / downloadTotal）；
 * - 基于采样窗口计算全局与单通道实时上下行速率（B/s），记录近期时间序列与速率峰值。
 * @author sgz
 * @since 2026-12-04
 */

const MIN_SPEED_WINDOW_MS = 1_000
const MAX_HISTORY_POINTS = 60

export interface ConnectionTrafficItem {
  id: string
  upload?: number
  download?: number
  start?: string
  chains?: string[]
  rule?: string
  rulePayload?: string
  metadata?: {
    network?: string
    type?: string
    host?: string
    destinationIP?: string
    destinationPort?: string
    inboundUser?: string
    inboundName?: string
  }
}

export interface ConnectionsSnapshot {
  uploadTotal?: number
  downloadTotal?: number
  memory?: number
  connections?: ConnectionTrafficItem[]
}

export interface ChannelTrafficSnapshot {
  connections: number
  tcpConnections: number
  udpConnections: number
  upload: number
  download: number
  uploadSpeed: number
  downloadSpeed: number
  peakUploadSpeed: number
  peakUploadAt: string | null
  peakDownloadSpeed: number
  peakDownloadAt: string | null
}

export interface TrafficSnapshot {
  uploadTotal: number
  downloadTotal: number
  uploadSpeed: number
  downloadSpeed: number
  memory: number
  tcpConnections: number
  udpConnections: number
  peakUploadSpeed: number
  peakUploadAt: string | null
  peakDownloadSpeed: number
  peakDownloadAt: string | null
  history: ProxyRuntimeHistoryPoint[]
  channelHistory: Array<Map<string, ProxyChannelHistoryMetrics>>
  channels: Map<string, ChannelTrafficSnapshot>
}

interface BytePair {
  upload: number
  download: number
}

interface SpeedPair {
  uploadSpeed: number
  downloadSpeed: number
}

interface ChannelPeakRecord {
  peakUploadSpeed: number
  peakUploadAt: string | null
  peakDownloadSpeed: number
  peakDownloadAt: string | null
}

interface HistoryEntry {
  point: ProxyRuntimeHistoryPoint
  channels: Map<string, ProxyChannelHistoryMetrics>
}

function toSafeBytes(value: number | undefined): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0
}

export class TrafficTracker {
  private seenConns = new Map<string, BytePair>()
  private channelTotals = new Map<string, BytePair>()
  private lastChannelTotals = new Map<string, BytePair>()
  private lastChannelSpeeds = new Map<string, SpeedPair>()
  private channelPeaks = new Map<string, ChannelPeakRecord>()
  private lastGlobalTotal: BytePair = { upload: 0, download: 0 }
  private lastGlobalSpeed: SpeedPair = { uploadSpeed: 0, downloadSpeed: 0 }
  private lastSpeedSampleAt = 0
  private initialized = false
  private peakUploadSpeed = 0
  private peakUploadAt: string | null = null
  private peakDownloadSpeed = 0
  private peakDownloadAt: string | null = null
  private history: HistoryEntry[] = []

  /** 更新采样快照并返回最新累计流量、实时速率与历史时间序列 */
  update(nowMs: number, snapshot: ConnectionsSnapshot): TrafficSnapshot {
    // 内核重启后原生总计数器会回到更小的值，自动重置基线
    if (
      this.initialized &&
      ((typeof snapshot.uploadTotal === 'number' &&
        Number.isFinite(snapshot.uploadTotal) &&
        snapshot.uploadTotal < this.lastGlobalTotal.upload) ||
        (typeof snapshot.downloadTotal === 'number' &&
          Number.isFinite(snapshot.downloadTotal) &&
          snapshot.downloadTotal < this.lastGlobalTotal.download))
    ) {
      this.reset()
    }

    const nextSeen = new Map<string, BytePair>()
    const activeCounts = new Map<string, number>()
    const activeTcpCounts = new Map<string, number>()
    const activeUdpCounts = new Map<string, number>()
    const conns = snapshot.connections ?? []
    let tcpConnections = 0
    let udpConnections = 0

    for (const conn of conns) {
      const netType = conn.metadata?.network?.toLowerCase()
      if (netType === 'tcp') tcpConnections += 1
      else if (netType === 'udp') udpConnections += 1

      const curUp = toSafeBytes(conn.upload)
      const curDown = toSafeBytes(conn.download)
      nextSeen.set(conn.id, { upload: curUp, download: curDown })

      const key = connectionMatchKey(conn.metadata)
      if (!key) continue

      activeCounts.set(key, (activeCounts.get(key) ?? 0) + 1)
      if (netType === 'tcp') activeTcpCounts.set(key, (activeTcpCounts.get(key) ?? 0) + 1)
      else if (netType === 'udp') activeUdpCounts.set(key, (activeUdpCounts.get(key) ?? 0) + 1)

      const prev = this.seenConns.get(conn.id)
      const deltaUp = prev ? Math.max(0, curUp - prev.upload) : curUp
      const deltaDown = prev ? Math.max(0, curDown - prev.download) : curDown

      const acc = this.channelTotals.get(key) ?? { upload: 0, download: 0 }
      acc.upload += deltaUp
      acc.download += deltaDown
      this.channelTotals.set(key, acc)
    }

    // 仅保留当前仍存活的连接以计算下一轮增量，已关闭连接的流量已写入 channelTotals
    this.seenConns = nextSeen

    let fallbackUp = 0
    let fallbackDown = 0
    this.channelTotals.forEach((total) => {
      fallbackUp += total.upload
      fallbackDown += total.download
    })

    const uploadTotal =
      typeof snapshot.uploadTotal === 'number' && Number.isFinite(snapshot.uploadTotal)
        ? Math.max(0, snapshot.uploadTotal)
        : fallbackUp
    const downloadTotal =
      typeof snapshot.downloadTotal === 'number' && Number.isFinite(snapshot.downloadTotal)
        ? Math.max(0, snapshot.downloadTotal)
        : fallbackDown
    const memory = toSafeBytes(snapshot.memory)
    const pointAt = new Date(nowMs).toISOString()

    if (!this.initialized) {
      this.initialized = true
      this.lastSpeedSampleAt = nowMs
      this.lastGlobalTotal = { upload: uploadTotal, download: downloadTotal }
      this.lastGlobalSpeed = { uploadSpeed: 0, downloadSpeed: 0 }
      this.lastChannelTotals = this.cloneTotals()
      this.lastChannelSpeeds.clear()
      const tickChannels = new Map<string, ProxyChannelHistoryMetrics>()
      activeCounts.forEach((connCount, key) => {
        if (connCount > 0) {
          tickChannels.set(key, {
            uploadSpeed: 0,
            downloadSpeed: 0,
            connections: connCount,
          })
        }
      })
      this.pushHistory(
        {
          at: pointAt,
          uploadSpeed: 0,
          downloadSpeed: 0,
          connections: conns.length,
          memory,
        },
        tickChannels
      )
    } else if (nowMs - this.lastSpeedSampleAt >= MIN_SPEED_WINDOW_MS) {
      const elapsedSec = (nowMs - this.lastSpeedSampleAt) / 1000
      this.lastGlobalSpeed = {
        uploadSpeed: Math.round(Math.max(0, uploadTotal - this.lastGlobalTotal.upload) / elapsedSec),
        downloadSpeed: Math.round(
          Math.max(0, downloadTotal - this.lastGlobalTotal.download) / elapsedSec
        ),
      }
      this.lastGlobalTotal = { upload: uploadTotal, download: downloadTotal }

      if (this.lastGlobalSpeed.uploadSpeed > this.peakUploadSpeed) {
        this.peakUploadSpeed = this.lastGlobalSpeed.uploadSpeed
        this.peakUploadAt = pointAt
      }
      if (this.lastGlobalSpeed.downloadSpeed > this.peakDownloadSpeed) {
        this.peakDownloadSpeed = this.lastGlobalSpeed.downloadSpeed
        this.peakDownloadAt = pointAt
      }

      const nextSpeeds = new Map<string, SpeedPair>()
      this.channelTotals.forEach((total, key) => {
        const prev = this.lastChannelTotals.get(key)
        const dUp = prev ? Math.max(0, total.upload - prev.upload) : total.upload
        const dDown = prev ? Math.max(0, total.download - prev.download) : total.download
        const uploadSpeed = Math.round(dUp / elapsedSec)
        const downloadSpeed = Math.round(dDown / elapsedSec)
        nextSpeeds.set(key, { uploadSpeed, downloadSpeed })

        const peak = this.channelPeaks.get(key) ?? {
          peakUploadSpeed: 0,
          peakUploadAt: null,
          peakDownloadSpeed: 0,
          peakDownloadAt: null,
        }
        if (uploadSpeed > peak.peakUploadSpeed) {
          peak.peakUploadSpeed = uploadSpeed
          peak.peakUploadAt = pointAt
        }
        if (downloadSpeed > peak.peakDownloadSpeed) {
          peak.peakDownloadSpeed = downloadSpeed
          peak.peakDownloadAt = pointAt
        }
        this.channelPeaks.set(key, peak)
      })
      this.lastChannelSpeeds = nextSpeeds
      this.lastChannelTotals = this.cloneTotals()
      this.lastSpeedSampleAt = nowMs

      const tickChannels = new Map<string, ProxyChannelHistoryMetrics>()
      const tickKeys = new Set<string>()
      nextSpeeds.forEach((_, key) => tickKeys.add(key))
      activeCounts.forEach((_, key) => tickKeys.add(key))
      tickKeys.forEach((key) => {
        const speed = nextSpeeds.get(key) ?? { uploadSpeed: 0, downloadSpeed: 0 }
        const connCount = activeCounts.get(key) ?? 0
        if (speed.uploadSpeed > 0 || speed.downloadSpeed > 0 || connCount > 0) {
          tickChannels.set(key, {
            uploadSpeed: speed.uploadSpeed,
            downloadSpeed: speed.downloadSpeed,
            connections: connCount,
          })
        }
      })

      this.pushHistory(
        {
          at: pointAt,
          uploadSpeed: this.lastGlobalSpeed.uploadSpeed,
          downloadSpeed: this.lastGlobalSpeed.downloadSpeed,
          connections: conns.length,
          memory,
        },
        tickChannels
      )
    }

    const channels = new Map<string, ChannelTrafficSnapshot>()
    const allKeys = new Set<string>()
    this.channelTotals.forEach((_, key) => allKeys.add(key))
    activeCounts.forEach((_, key) => allKeys.add(key))
    this.channelPeaks.forEach((_, key) => allKeys.add(key))
    allKeys.forEach((key) => {
      const total = this.channelTotals.get(key) ?? { upload: 0, download: 0 }
      const speed = this.lastChannelSpeeds.get(key) ?? { uploadSpeed: 0, downloadSpeed: 0 }
      const peak = this.channelPeaks.get(key)
      channels.set(key, {
        connections: activeCounts.get(key) ?? 0,
        tcpConnections: activeTcpCounts.get(key) ?? 0,
        udpConnections: activeUdpCounts.get(key) ?? 0,
        upload: total.upload,
        download: total.download,
        uploadSpeed: speed.uploadSpeed,
        downloadSpeed: speed.downloadSpeed,
        peakUploadSpeed: peak?.peakUploadSpeed ?? 0,
        peakUploadAt: peak?.peakUploadAt ?? null,
        peakDownloadSpeed: peak?.peakDownloadSpeed ?? 0,
        peakDownloadAt: peak?.peakDownloadAt ?? null,
      })
    })

    return {
      uploadTotal,
      downloadTotal,
      uploadSpeed: this.lastGlobalSpeed.uploadSpeed,
      downloadSpeed: this.lastGlobalSpeed.downloadSpeed,
      memory,
      tcpConnections,
      udpConnections,
      peakUploadSpeed: this.peakUploadSpeed,
      peakUploadAt: this.peakUploadAt,
      peakDownloadSpeed: this.peakDownloadSpeed,
      peakDownloadAt: this.peakDownloadAt,
      history: this.history.map((item) => item.point),
      channelHistory: this.history.map((item) => new Map(item.channels)),
      channels,
    }
  }

  /** 内核停止或重启时清空计数基线 */
  reset(): void {
    this.seenConns.clear()
    this.channelTotals.clear()
    this.lastChannelTotals.clear()
    this.lastChannelSpeeds.clear()
    this.channelPeaks.clear()
    this.lastGlobalTotal = { upload: 0, download: 0 }
    this.lastGlobalSpeed = { uploadSpeed: 0, downloadSpeed: 0 }
    this.lastSpeedSampleAt = 0
    this.initialized = false
    this.peakUploadSpeed = 0
    this.peakUploadAt = null
    this.peakDownloadSpeed = 0
    this.peakDownloadAt = null
    this.history = []
  }

  private pushHistory(
    point: ProxyRuntimeHistoryPoint,
    channels: Map<string, ProxyChannelHistoryMetrics>
  ): void {
    this.history.push({ point, channels })
    if (this.history.length > MAX_HISTORY_POINTS) {
      this.history.splice(0, this.history.length - MAX_HISTORY_POINTS)
    }
  }

  private cloneTotals(): Map<string, BytePair> {
    const copy = new Map<string, BytePair>()
    this.channelTotals.forEach((pair, key) => {
      copy.set(key, { upload: pair.upload, download: pair.download })
    })
    return copy
  }
}
