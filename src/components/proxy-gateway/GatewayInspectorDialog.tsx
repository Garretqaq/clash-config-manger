"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Activity,
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  Pause,
  Pencil,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Unplug,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { showConfirm } from "@/components/ui/confirm-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { showToast } from "@/components/ui/toast"
import { getLatencyTone, getShortErrorLabel } from "@/lib/node-test-utils"
import {
  PROXY_CHANNEL_PROTOCOL_LABELS,
  PROXY_STRATEGY_LABELS,
  type ProxyChannel,
  type ProxyConnectionItem,
  type ProxyGatewaySettings,
  type ProxyRuntimeStatus,
} from "@/lib/types"
import { cn, copyToClipboard } from "@/lib/utils"
import { AreaTrendChart, DonutChart, HorizontalBarList, type BarItem } from "./GatewayCharts"
import { formatBytes, formatSpeed } from "./ProxyChannelCard"

/**
 * 代理网关详情洞察弹窗：点击顶部任意概览卡片进入对应维度的详细数据与图表视图。
 * @author sgz
 * @since 2026-12-04
 */

export type GatewayInspectorTab = "gateway" | "channels" | "connections" | "traffic"

interface GatewayInspectorDialogProps {
  open: boolean
  tab: GatewayInspectorTab
  onTabChange: (tab: GatewayInspectorTab) => void
  onOpenChange: (open: boolean) => void
  runtime: ProxyRuntimeStatus | null
  settings: ProxyGatewaySettings
  channels: ProxyChannel[]
  busy: boolean
  onRuntimeAction: (action: string) => Promise<boolean> | void
  onCheckUpdate: () => void
  onRefreshRuntime: () => Promise<void>
  onSelectChannelEdit: (channel: ProxyChannel) => void
}

const TAB_META: Record<
  GatewayInspectorTab,
  { label: string; title: string; description: string }
> = {
  gateway: {
    label: "网关",
    title: "共享网关与内核详情",
    description: "查看进程运行状态、内存占用趋势、监听端口与快捷运维操作。",
  },
  channels: {
    label: "通道",
    title: "代理通道运行与性能对比",
    description: "横向对比所有通道的出口延迟、连接分布、累计流量与实时速率。",
  },
  connections: {
    label: "连接",
    title: "实时活跃连接监控",
    description: "查看连接数趋势、TCP/UDP 协议分布，并支持按主机搜索与单条断开。",
  },
  traffic: {
    label: "流量",
    title: "累计流量与实时速率",
    description: "基于 Mihomo 原生累计计数器与采样窗口，展示实时速率曲线与流量占比。",
  },
}

const TABS: GatewayInspectorTab[] = ["gateway", "channels", "connections", "traffic"]

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0")
}

function formatUptime(startedAt: string | null | undefined, nowMs: number): string {
  if (!startedAt) return "—"
  const startMs = Date.parse(startedAt)
  if (!Number.isFinite(startMs)) return "—"
  const sec = Math.max(0, Math.floor((nowMs - startMs) / 1000))
  const days = Math.floor(sec / 86400)
  const hours = Math.floor((sec % 86400) / 3600)
  const mins = Math.floor((sec % 3600) / 60)
  const secs = sec % 60
  if (days > 0) return `${days}d ${pad2(hours)}:${pad2(mins)}`
  return `${pad2(hours)}:${pad2(mins)}:${pad2(secs)}`
}

function formatDuration(startIso: string, nowMs: number): string {
  if (!startIso) return "—"
  const startMs = Date.parse(startIso)
  if (!Number.isFinite(startMs)) return "—"
  const sec = Math.max(0, Math.floor((nowMs - startMs) / 1000))
  if (sec < 60) return `${sec}s`
  const mins = Math.floor(sec / 60)
  if (mins < 60) return `${mins}m ${sec % 60}s`
  const hours = Math.floor(mins / 60)
  return `${hours}h ${mins % 60}m`
}

function formatTimeShort(iso: string | null | undefined): string {
  if (!iso) return "暂无"
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return "暂无"
  return `发生于 ${d.toLocaleTimeString("zh-CN", { hour12: false })}`
}

export function GatewayInspectorDialog({
  open,
  tab,
  onTabChange,
  onOpenChange,
  runtime,
  settings,
  channels,
  busy,
  onRuntimeAction,
  onCheckUpdate,
  onRefreshRuntime,
  onSelectChannelEdit,
}: GatewayInspectorDialogProps) {
  const [nowMs, setNowMs] = useState(() => Date.now())
  const [paused, setPaused] = useState(false)
  const [connections, setConnections] = useState<ProxyConnectionItem[]>([])
  const [loadingConns, setLoadingConns] = useState(false)
  const [connsError, setConnsError] = useState<string | null>(null)
  const [closingId, setClosingId] = useState<string | null>(null)
  const [closingAll, setClosingAll] = useState(false)
  const [connKeyword, setConnKeyword] = useState("")
  const [connSort, setConnSort] = useState<"traffic" | "time">("traffic")

  useEffect(() => {
    if (!open || !runtime?.running) return
    setNowMs(Date.now())
    const timer = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [open, runtime?.running])

  const fetchConnections = useCallback(
    async (silent = false) => {
      if (!runtime?.running) {
        setConnections([])
        setConnsError(null)
        return
      }
      if (!silent) setLoadingConns(true)
      try {
        const res = await fetch("/api/proxy-gateway/connections")
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: unknown }
          setConnsError(typeof data.error === "string" ? data.error : "读取活跃连接失败")
          return
        }
        const data = (await res.json()) as { connections?: ProxyConnectionItem[] }
        setConnections(Array.isArray(data.connections) ? data.connections : [])
        setConnsError(null)
      } catch {
        setConnsError("网络错误，无法读取活跃连接")
      } finally {
        if (!silent) setLoadingConns(false)
      }
    },
    [runtime?.running]
  )

  useEffect(() => {
    if (!open) return
    if (tab !== "connections" && tab !== "traffic") return
    void fetchConnections(false)
    if (paused) return
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return
      void fetchConnections(true)
    }, 3000)
    return () => clearInterval(timer)
  }, [open, tab, paused, fetchConnections])

  useEffect(() => {
    if (!open || paused) return
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return
      void onRefreshRuntime()
    }, 3000)
    return () => clearInterval(timer)
  }, [open, paused, onRefreshRuntime])

  const handleCloseConnection = async (id: string) => {
    setClosingId(id)
    try {
      const res = await fetch(`/api/proxy-gateway/connections/${encodeURIComponent(id)}`, {
        method: "DELETE",
      })
      if (!res.ok) {
        showToast({ title: "断开连接失败", variant: "destructive" })
        return
      }
      setConnections((prev) => prev.filter((item) => item.id !== id))
      showToast({ title: "连接已断开", variant: "success" })
      void onRefreshRuntime()
    } catch {
      showToast({ title: "断开连接失败", description: "网络错误", variant: "destructive" })
    } finally {
      setClosingId(null)
    }
  }

  const handleCloseAllConnections = async () => {
    const confirmed = await showConfirm({
      title: "断开全部活跃连接？",
      description: `将立即关闭当前全部 ${connections.length} 条连接（不影响通道运行）。`,
      confirmText: "断开全部",
      variant: "destructive",
    })
    if (!confirmed) return
    setClosingAll(true)
    try {
      const res = await fetch("/api/proxy-gateway/connections", { method: "DELETE" })
      if (!res.ok) {
        showToast({ title: "断开全部连接失败", variant: "destructive" })
        return
      }
      setConnections([])
      showToast({ title: "已断开全部活跃连接", variant: "success" })
      void onRefreshRuntime()
    } catch {
      showToast({ title: "断开连接失败", description: "网络错误", variant: "destructive" })
    } finally {
      setClosingAll(false)
    }
  }

  const statusByChannel = useMemo(
    () => new Map((runtime?.channels ?? []).map((item) => [item.channelId, item])),
    [runtime?.channels]
  )

  const history = useMemo(() => runtime?.history ?? [], [runtime?.history])
  const timestamps = useMemo(() => history.map((point) => point.at), [history])
  const totalUpload = runtime?.uploadTotal ?? 0
  const totalDownload = runtime?.downloadTotal ?? 0
  const totalTraffic = totalUpload + totalDownload
  const totalUploadSpeed = runtime?.uploadSpeed ?? 0
  const totalDownloadSpeed = runtime?.downloadSpeed ?? 0
  const totalConnections = (runtime?.channels ?? []).reduce((sum, item) => sum + item.connections, 0)
  const peakConnCount = history.reduce((m, point) => (point.connections > m ? point.connections : m), totalConnections)

  const gatewayScheme = settings.protocol === "http" ? "http" : "socks5"
  const gatewayUrl = `${gatewayScheme}://${settings.listenAddress}:${settings.listenPort}`
  const curlExample = `curl -x ${gatewayUrl} --proxy-user <账号>:<密码> https://ipinfo.io`

  const enabledGatewayChannels = channels.filter((c) => c.enabled && c.accessMode === "gateway")
  const enabledStandaloneChannels = channels.filter(
    (c) => c.enabled && c.accessMode === "standalone"
  )
  const activeListenerCount =
    (settings.enabled && enabledGatewayChannels.length > 0 ? 1 : 0) +
    enabledStandaloneChannels.filter((c) => Boolean(c.listenPort)).length

  // 各通道延迟对比条
  const latencyBars = useMemo<BarItem[]>(() => {
    const items = channels.map((ch) => {
      const st = statusByChannel.get(ch.id)
      const isOk = st?.activeTestStatus === "ok" && typeof st.activeLatency === "number"
      const isFail = st?.activeTestStatus === "failed"
      const latency = isOk ? st!.activeLatency! : 0
      const color = isOk
        ? getLatencyTone(latency) === "fast"
          ? "hsl(var(--success))"
          : "hsl(var(--warning))"
        : isFail
          ? "hsl(var(--destructive))"
          : "hsl(var(--muted-foreground))"
      return {
        key: ch.id,
        label: ch.name,
        subLabel: st?.activeNodeName || undefined,
        value: isOk ? latency : isFail ? 999 : 0,
        valueLabel: isOk ? `${latency} ms` : isFail ? getShortErrorLabel(st?.activeTestError) : "未测速",
        color,
      }
    })
    return items.sort((a, b) => (a.value || 9999) - (b.value || 9999))
  }, [channels, statusByChannel])

  // 各通道累计流量对比条
  const channelTrafficBars = useMemo<BarItem[]>(() => {
    const palette = [
      "hsl(var(--primary))",
      "hsl(var(--success))",
      "hsl(var(--warning))",
      "hsl(var(--foreground))",
    ]
    return channels
      .map((ch, idx) => {
        const st = statusByChannel.get(ch.id)
        const bytes = (st?.upload ?? 0) + (st?.download ?? 0)
        const pct = totalTraffic > 0 ? Math.round((bytes / totalTraffic) * 100) : 0
        return {
          key: ch.id,
          label: ch.name,
          subLabel: ch.username ? `@${ch.username}` : undefined,
          value: bytes,
          valueLabel: totalTraffic > 0 ? `${formatBytes(bytes)} · ${pct}%` : formatBytes(bytes),
          color: palette[idx % palette.length],
        }
      })
      .sort((a, b) => b.value - a.value)
  }, [channels, statusByChannel, totalTraffic])

  // Top 流量目标主机
  const topHostBars = useMemo<BarItem[]>(() => {
    const map = new Map<string, number>()
    for (const conn of connections) {
      const host = conn.host || "未知"
      map.set(host, (map.get(host) ?? 0) + conn.upload + conn.download)
    }
    const list: Array<{ host: string; bytes: number }> = []
    map.forEach((bytes, host) => {
      list.push({ host, bytes })
    })
    list.sort((a, b) => b.bytes - a.bytes)
    return list.slice(0, 6).map((item) => ({
      key: item.host,
      label: item.host,
      value: item.bytes,
      valueLabel: formatBytes(item.bytes),
      color: "hsl(var(--primary))",
    }))
  }, [connections])

  const filteredConnections = useMemo(() => {
    const kw = connKeyword.trim().toLowerCase()
    const list = kw
      ? connections.filter((conn) =>
          `${conn.host}:${conn.destinationPort} ${conn.destinationIP} ${conn.channelName ?? ""} ${conn.outboundName} ${conn.network}`
            .toLowerCase()
            .includes(kw)
        )
      : [...connections]
    if (connSort === "time") {
      list.sort((a, b) => Date.parse(b.start || "0") - Date.parse(a.start || "0"))
    } else {
      list.sort((a, b) => b.upload + b.download - (a.upload + a.download))
    }
    return list
  }, [connections, connKeyword, connSort])

  const meta = TAB_META[tab]
  const tcpCount = runtime?.tcpConnections ?? 0
  const udpCount = runtime?.udpConnections ?? 0
  const protoTotal = tcpCount + udpCount
  const tcpPct = protoTotal > 0 ? Math.round((tcpCount / protoTotal) * 100) : 0
  const udpPct = protoTotal > 0 ? 100 - tcpPct : 0

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] max-w-4xl flex-col gap-0 overflow-hidden p-0">
        <div className="border-b px-5 py-4 pr-12">
          <DialogHeader className="pr-0">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0 space-y-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <DialogTitle>{meta.title}</DialogTitle>
                  {runtime?.running ? (
                    <Badge variant="success">
                      <span className="h-1.5 w-1.5 rounded-full bg-current" />
                      运行中
                    </Badge>
                  ) : (
                    <Badge variant="secondary">未运行</Badge>
                  )}
                  {runtime?.version && <Badge variant="mono">{runtime.version}</Badge>}
                </div>
                <DialogDescription className="text-[12px]">{meta.description}</DialogDescription>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <div className="inline-flex rounded-md bg-muted p-0.5">
                  {TABS.map((key) => (
                    <button
                      key={key}
                      type="button"
                      className={cn(
                        "rounded-[5px] px-2.5 py-1 text-[11.5px] font-medium transition-colors",
                        tab === key
                          ? "bg-card text-foreground shadow-soft"
                          : "text-muted-foreground hover:text-foreground"
                      )}
                      onClick={() => onTabChange(key)}
                    >
                      {TAB_META[key].label}
                    </button>
                  ))}
                </div>

                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-7 px-2 text-[11px]"
                  onClick={() => setPaused((prev) => !prev)}
                >
                  {paused ? (
                    <>
                      <Play className="h-3 w-3" />
                      恢复刷新
                    </>
                  ) : (
                    <>
                      <Pause className="h-3 w-3" />
                      暂停刷新
                    </>
                  )}
                </Button>
              </div>
            </div>
          </DialogHeader>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {tab === "traffic" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-md border bg-muted/25 px-3 py-2.5">
                  <span className="text-[11px] text-muted-foreground">本次运行总流量</span>
                  <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums text-foreground">
                    {formatBytes(totalTraffic)}
                  </div>
                  <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                    ↑ {formatBytes(totalUpload)} · ↓ {formatBytes(totalDownload)}
                  </div>
                </div>
                <div className="rounded-md border bg-muted/25 px-3 py-2.5">
                  <span className="text-[11px] text-muted-foreground">当前总速率</span>
                  <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums text-primary">
                    {formatSpeed(totalUploadSpeed + totalDownloadSpeed)}
                  </div>
                  <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                    ↑ {formatSpeed(totalUploadSpeed)} · ↓ {formatSpeed(totalDownloadSpeed)}
                  </div>
                </div>
                <div className="rounded-md border bg-muted/25 px-3 py-2.5">
                  <span className="text-[11px] text-muted-foreground">峰值下行速率</span>
                  <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums text-foreground">
                    {formatSpeed(runtime?.peakDownloadSpeed ?? 0)}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-muted-foreground">
                    {formatTimeShort(runtime?.peakDownloadAt)}
                  </div>
                </div>
                <div className="rounded-md border bg-muted/25 px-3 py-2.5">
                  <span className="text-[11px] text-muted-foreground">峰值上行速率</span>
                  <div className="mt-1 font-mono text-[15px] font-semibold tabular-nums text-foreground">
                    {formatSpeed(runtime?.peakUploadSpeed ?? 0)}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-muted-foreground">
                    {formatTimeShort(runtime?.peakUploadAt)}
                  </div>
                </div>
              </div>

              <div className="rounded-md border bg-muted/15 p-3.5">
                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-foreground">
                    实时速率趋势（近 {history.length} 个采样点 · 悬停读取明细）
                  </span>
                  <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 rounded-sm"
                        style={{ backgroundColor: "hsl(var(--primary))" }}
                      />
                      下行速率
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span
                        className="h-2 w-2 rounded-sm"
                        style={{ backgroundColor: "hsl(var(--success))" }}
                      />
                      上行速率
                    </span>
                  </div>
                </div>
                <AreaTrendChart
                  timestamps={timestamps}
                  primary={{
                    label: "下行",
                    color: "hsl(var(--primary))",
                    values: history.map((p) => p.downloadSpeed),
                  }}
                  secondary={{
                    label: "上行",
                    color: "hsl(var(--success))",
                    values: history.map((p) => p.uploadSpeed),
                  }}
                  formatValue={(v) => formatSpeed(v)}
                  minYMax={1024}
                  height={160}
                />
              </div>

              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-md border bg-muted/15 p-3.5">
                  <div className="mb-2.5 text-[12px] font-semibold text-foreground">通道流量占比</div>
                  <HorizontalBarList items={channelTrafficBars} emptyText="暂无通道流量" />
                </div>
                <div className="rounded-md border bg-muted/15 p-3.5">
                  <div className="mb-2.5 flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-foreground">
                      Top 流量目标主机（活跃连接）
                    </span>
                    <span className="font-mono text-[10.5px] text-muted-foreground">
                      {connections.length} 条连接
                    </span>
                  </div>
                  <HorizontalBarList
                    items={topHostBars}
                    emptyText={runtime?.running ? "当前暂无活跃传输连接" : "内核未运行"}
                  />
                </div>
              </div>
            </div>
          )}

          {tab === "connections" && (
            <div className="space-y-4">
              <div className="grid gap-3 md:grid-cols-[1.2fr_0.8fr]">
                <div className="rounded-md border bg-muted/15 p-3.5">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <span className="text-[12px] font-semibold text-foreground">活跃连接数趋势</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      当前 {totalConnections} · 峰值 {peakConnCount}
                    </span>
                  </div>
                  <AreaTrendChart
                    timestamps={timestamps}
                    primary={{
                      label: "连接数",
                      color: "hsl(var(--primary))",
                      values: history.map((p) => p.connections),
                    }}
                    formatValue={(v) => String(Math.round(v))}
                    minYMax={4}
                    height={128}
                  />
                </div>

                <div className="rounded-md border bg-muted/15 p-3.5">
                  <div className="mb-2.5 text-[12px] font-semibold text-foreground">
                    协议与通道分布
                  </div>
                  <div className="flex items-center gap-4">
                    <DonutChart
                      segments={[
                        { label: "TCP", value: tcpCount, color: "hsl(var(--primary))" },
                        { label: "UDP", value: udpCount, color: "hsl(var(--success))" },
                      ]}
                      centerValue={totalConnections}
                      centerLabel="活跃连接"
                      size={92}
                    />
                    <div className="min-w-0 flex-1 space-y-1.5 text-[11.5px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <span
                            className="h-2 w-2 rounded-sm"
                            style={{ backgroundColor: "hsl(var(--primary))" }}
                          />
                          TCP
                        </span>
                        <span className="font-mono tabular-nums text-foreground">
                          {tcpCount} ({tcpPct}%)
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-muted-foreground">
                          <span
                            className="h-2 w-2 rounded-sm"
                            style={{ backgroundColor: "hsl(var(--success))" }}
                          />
                          UDP
                        </span>
                        <span className="font-mono tabular-nums text-foreground">
                          {udpCount} ({udpPct}%)
                        </span>
                      </div>
                      <div className="border-t pt-1.5">
                        {channels.slice(0, 3).map((ch) => (
                          <div
                            key={ch.id}
                            className="flex items-center justify-between gap-2 text-[11px]"
                          >
                            <span className="truncate text-muted-foreground">{ch.name}</span>
                            <span className="font-mono tabular-nums text-foreground">
                              {statusByChannel.get(ch.id)?.connections ?? 0}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-md border">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="relative w-52">
                      <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
                      <Input
                        className="h-7 pl-7 text-[11.5px]"
                        placeholder="筛选主机、通道、节点…"
                        value={connKeyword}
                        onChange={(e) => setConnKeyword(e.target.value)}
                      />
                    </div>
                    <Select
                      value={connSort}
                      onValueChange={(v) => setConnSort(v as "traffic" | "time")}
                    >
                      <SelectTrigger className="h-7 w-28 text-[11.5px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="traffic">流量排序</SelectItem>
                        <SelectItem value="time">最新连接</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px]"
                      disabled={loadingConns || !runtime?.running}
                      onClick={() => void fetchConnections(false)}
                    >
                      <RefreshCw className={cn("h-3 w-3", loadingConns && "animate-spin")} />
                      刷新
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2 text-[11px] text-destructive hover:text-destructive"
                      disabled={closingAll || connections.length === 0}
                      onClick={() => void handleCloseAllConnections()}
                    >
                      <Unplug className="h-3 w-3" />
                      断开全部
                    </Button>
                  </div>
                </div>

                {connsError ? (
                  <p className="p-4 text-center text-[12px] text-destructive">{connsError}</p>
                ) : filteredConnections.length === 0 ? (
                  <p className="p-6 text-center text-[12px] text-muted-foreground">
                    {!runtime?.running
                      ? "Mihomo 内核未运行"
                      : connKeyword
                        ? "没有匹配的活跃连接"
                        : "当前暂无活跃连接"}
                  </p>
                ) : (
                  <div className="max-h-64 overflow-auto">
                    <table className="w-full border-collapse text-[11.5px]">
                      <thead className="sticky top-0 bg-muted/90 text-muted-foreground backdrop-blur-sm">
                        <tr className="border-b text-left">
                          <th className="px-3 py-2 font-medium">目标地址</th>
                          <th className="px-2 py-2 font-medium">通道</th>
                          <th className="px-2 py-2 font-medium">出口节点</th>
                          <th className="px-2 py-2 font-medium">协议</th>
                          <th className="px-2 py-2 font-medium">上行 / 下行</th>
                          <th className="px-2 py-2 font-medium">时长</th>
                          <th className="px-3 py-2 text-right font-medium">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {filteredConnections.map((conn) => (
                          <tr key={conn.id} className="hover:bg-muted/25">
                            <td className="max-w-[210px] truncate px-3 py-2 font-mono text-foreground">
                              <span title={`${conn.host}${conn.destinationPort ? `:${conn.destinationPort}` : ""}`}>
                                {conn.host}
                                {conn.destinationPort ? `:${conn.destinationPort}` : ""}
                              </span>
                            </td>
                            <td className="max-w-[110px] truncate px-2 py-2 text-foreground">
                              {conn.channelName || "—"}
                            </td>
                            <td className="max-w-[130px] truncate px-2 py-2 font-mono text-muted-foreground">
                              {conn.outboundName}
                            </td>
                            <td className="px-2 py-2">
                              <Badge variant="mono" className="text-[10px]">
                                {conn.network || conn.inboundType || "—"}
                              </Badge>
                            </td>
                            <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-foreground">
                              ↑ {formatBytes(conn.upload)} · ↓ {formatBytes(conn.download)}
                            </td>
                            <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-muted-foreground">
                              {formatDuration(conn.start, nowMs)}
                            </td>
                            <td className="px-3 py-2 text-right">
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                className="h-6 px-2 text-[11px] text-muted-foreground hover:text-destructive"
                                disabled={closingId === conn.id}
                                onClick={() => void handleCloseConnection(conn.id)}
                              >
                                断开
                              </Button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "channels" && (
            <div className="space-y-4">
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-md border bg-muted/15 p-3.5">
                  <div className="mb-2.5 text-[12px] font-semibold text-foreground">
                    各通道当前出口延迟对比
                  </div>
                  <HorizontalBarList items={latencyBars} emptyText="暂无通道" />
                </div>
                <div className="rounded-md border bg-muted/15 p-3.5">
                  <div className="mb-2.5 text-[12px] font-semibold text-foreground">
                    各通道累计流量对比
                  </div>
                  <HorizontalBarList items={channelTrafficBars} emptyText="暂无通道" />
                </div>
              </div>

              <div className="overflow-hidden rounded-md border">
                {channels.length === 0 ? (
                  <p className="p-6 text-center text-[12px] text-muted-foreground">暂无代理通道</p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full border-collapse text-[11.5px]">
                      <thead className="border-b bg-muted/40 text-left text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2 font-medium">通道名称</th>
                          <th className="px-2 py-2 font-medium">模式 / 策略</th>
                          <th className="px-2 py-2 font-medium">当前出口</th>
                          <th className="px-2 py-2 font-medium">连接</th>
                          <th className="px-2 py-2 font-medium">累计流量</th>
                          <th className="px-2 py-2 font-medium">实时速率</th>
                          <th className="px-3 py-2 text-right font-medium">操作</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border/60">
                        {channels.map((ch) => {
                          const st = statusByChannel.get(ch.id)
                          const isRunning = ch.enabled && Boolean(st?.running)
                          return (
                            <tr key={ch.id} className="hover:bg-muted/25">
                              <td className="px-3 py-2">
                                <div className="flex items-center gap-1.5 font-medium text-foreground">
                                  <span
                                    className={cn(
                                      "h-1.5 w-1.5 rounded-full",
                                      isRunning ? "bg-[hsl(var(--success))]" : "bg-muted-foreground/50"
                                    )}
                                  />
                                  <span className="max-w-[130px] truncate">{ch.name}</span>
                                </div>
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 text-muted-foreground">
                                {ch.accessMode === "gateway" ? "共享网关" : `:${ch.listenPort ?? "-"}`} ·{" "}
                                {PROXY_STRATEGY_LABELS[ch.strategy]}
                              </td>
                              <td className="px-2 py-2">
                                <div className="flex items-center gap-1.5">
                                  <span className="max-w-[130px] truncate font-mono text-foreground">
                                    {st?.activeNodeName || "—"}
                                  </span>
                                  {st?.activeTestStatus === "ok" && typeof st.activeLatency === "number" && (
                                    <Badge
                                      variant={
                                        getLatencyTone(st.activeLatency) === "fast" ? "success" : "warning"
                                      }
                                      className="font-mono text-[10px]"
                                    >
                                      {st.activeLatency}ms
                                    </Badge>
                                  )}
                                </div>
                              </td>
                              <td className="px-2 py-2 font-mono tabular-nums text-foreground">
                                {st?.connections ?? 0}
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-foreground">
                                ↑ {formatBytes(st?.upload ?? 0)} · ↓ {formatBytes(st?.download ?? 0)}
                              </td>
                              <td className="whitespace-nowrap px-2 py-2 font-mono tabular-nums text-muted-foreground">
                                <span
                                  className={cn(
                                    (st?.downloadSpeed ?? 0) > 0 && "text-primary"
                                  )}
                                >
                                  ↓ {formatSpeed(st?.downloadSpeed ?? 0)}
                                </span>
                              </td>
                              <td className="px-3 py-2 text-right">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-6 px-2 text-[11px]"
                                  onClick={() => onSelectChannelEdit(ch)}
                                >
                                  <Pencil className="h-3 w-3" />
                                  编辑
                                </Button>
                              </td>
                            </tr>
                          )
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "gateway" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
                <div className="rounded-md border bg-muted/25 px-3 py-2.5">
                  <span className="text-[11px] text-muted-foreground">内核版本</span>
                  <div className="mt-1 flex items-center justify-between gap-1">
                    <span className="font-mono text-[14px] font-semibold text-foreground">
                      {runtime?.installed ? runtime.version ?? "未知" : "未安装"}
                    </span>
                    <button
                      type="button"
                      className="text-[10.5px] text-primary hover:underline"
                      onClick={onCheckUpdate}
                    >
                      检查更新
                    </button>
                  </div>
                </div>
                <div className="rounded-md border bg-muted/25 px-3 py-2.5">
                  <span className="text-[11px] text-muted-foreground">连续运行时长</span>
                  <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums text-foreground">
                    {runtime?.running ? formatUptime(runtime.startedAt, nowMs) : "未运行"}
                  </div>
                  <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                    {runtime?.pid ? `PID ${runtime.pid}` : "无运行进程"}
                  </div>
                </div>
                <div className="rounded-md border bg-muted/25 px-3 py-2.5">
                  <span className="text-[11px] text-muted-foreground">内核内存占用</span>
                  <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums text-foreground">
                    {formatBytes(runtime?.memory ?? 0)}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-muted-foreground">来自 Mihomo 运行时</div>
                </div>
                <div className="rounded-md border bg-muted/25 px-3 py-2.5">
                  <span className="text-[11px] text-muted-foreground">监听端口数</span>
                  <div className="mt-1 font-mono text-[14px] font-semibold tabular-nums text-foreground">
                    {activeListenerCount} 个
                  </div>
                  <div className="mt-0.5 font-mono text-[10.5px] text-muted-foreground">
                    共享 {settings.enabled && enabledGatewayChannels.length > 0 ? settings.listenPort : "关"} · 独立{" "}
                    {enabledStandaloneChannels.length}
                  </div>
                </div>
              </div>

              <div className="rounded-md border bg-muted/15 p-3.5">
                <div className="mb-2 flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold text-foreground">
                    内核内存占用趋势
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">
                    当前 {formatBytes(runtime?.memory ?? 0)}
                  </span>
                </div>
                <AreaTrendChart
                  timestamps={timestamps}
                  primary={{
                    label: "内存",
                    color: "hsl(var(--primary))",
                    values: history.map((p) => p.memory),
                  }}
                  formatValue={(v) => formatBytes(v)}
                  minYMax={16 * 1024 * 1024}
                  height={132}
                />
              </div>

              <div className="grid gap-2 sm:grid-cols-2">
                <div className="flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-[11.5px]">
                  <span className="text-muted-foreground">共享网关监听</span>
                  <span className="font-mono text-foreground">
                    {settings.listenAddress}:{settings.listenPort} ({PROXY_CHANNEL_PROTOCOL_LABELS[settings.protocol]})
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-[11.5px]">
                  <span className="text-muted-foreground">已启用共享账号</span>
                  <span className="font-mono text-foreground">{enabledGatewayChannels.length} 个</span>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-[11.5px]">
                  <span className="text-muted-foreground">独立监听端口</span>
                  <span className="truncate font-mono text-foreground">
                    {enabledStandaloneChannels.length > 0
                      ? enabledStandaloneChannels.map((c) => `${c.listenAddress}:${c.listenPort}`).join(", ")
                      : "无"}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2 rounded-md border bg-card px-3 py-2 text-[11.5px]">
                  <span className="text-muted-foreground">内核路径</span>
                  <span className="truncate font-mono text-foreground" title={runtime?.binaryPath ?? undefined}>
                    {runtime?.binaryPath ?? "未安装"}
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2 border-t pt-3">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void onRuntimeAction("reload")}
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  重载配置
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  onClick={() => void onRuntimeAction("restart")}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重启内核
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={onCheckUpdate}>
                  <Download className="h-3.5 w-3.5" />
                  检查更新
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  onClick={async () => {
                    const ok = await copyToClipboard(curlExample)
                    showToast({
                      title: ok ? "验证命令已复制" : "复制失败",
                      variant: ok ? "success" : "destructive",
                    })
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                  复制 curl 示例
                </Button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between border-t bg-muted/20 px-5 py-2.5 text-[11px] text-muted-foreground">
          <div className="flex items-center gap-2">
            {tab === "traffic" ? (
              <>
                <ArrowUp className="h-3 w-3" />
                <span>上行 {formatSpeed(totalUploadSpeed)}</span>
                <ArrowDown className="ml-1 h-3 w-3" />
                <span>下行 {formatSpeed(totalDownloadSpeed)}</span>
              </>
            ) : tab === "connections" ? (
              <>
                <Activity className="h-3 w-3" />
                <span>当前活跃连接 {totalConnections} 条</span>
              </>
            ) : (
              <>
                <Server className="h-3 w-3" />
                <span>
                  {runtime?.updatedAt
                    ? `最近采样 ${new Date(runtime.updatedAt).toLocaleTimeString("zh-CN", { hour12: false })}`
                    : "等待采样数据"}
                </span>
              </>
            )}
          </div>
          <span>每 3 秒自动采样 · 点击顶部标签可切换视图</span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
