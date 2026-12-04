"use client"

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  Copy,
  Download,
  Loader2,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Search,
  Server,
  Settings2,
  SlidersHorizontal,
  Square,
  Terminal,
} from "lucide-react"
import { PageHeader } from "@/components/layout/PageHeader"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { EmptyState, PageLoading } from "@/components/ui/states"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { showConfirm } from "@/components/ui/confirm-dialog"
import { showToast } from "@/components/ui/toast"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { ProxyChannelCard, formatBytes } from "@/components/proxy-gateway/ProxyChannelCard"
import { ProxyChannelDialog } from "@/components/proxy-gateway/ProxyChannelDialog"
import { cn, copyToClipboard } from "@/lib/utils"
import {
  PROXY_CHANNEL_PROTOCOL_LABELS,
  type ProxyChannel,
  type ProxyChannelProtocol,
  type ProxyGatewaySettings,
  type ProxyRuntimeStatus,
} from "@/lib/types"

const DEFAULT_SETTINGS: ProxyGatewaySettings = {
  enabled: false,
  listenAddress: "127.0.0.1",
  listenPort: 10808,
  protocol: "mixed",
}

type GatewayTab = "channels" | "settings" | "logs"
type ModeFilter = "all" | "gateway" | "standalone"
type StatusFilter = "all" | "running" | "stopped" | "disabled"
type LogStreamFilter = "all" | "system" | "stdout" | "stderr"

interface GatewayDraft {
  listenAddress: string
  listenPort: string
  protocol: ProxyChannelProtocol
}

function toDraft(settings: ProxyGatewaySettings): GatewayDraft {
  return {
    listenAddress: settings.listenAddress,
    listenPort: String(settings.listenPort),
    protocol: settings.protocol,
  }
}

interface RuntimeLogLine {
  at: string
  stream: string
  text: string
}

interface ChannelDialogState {
  open: boolean
  channel: ProxyChannel | null
  prefillNodeIds?: string[]
  prefillGroupIds?: string[]
}

function ProxyGatewayContent() {
  const searchParams = useSearchParams()
  const [channels, setChannels] = useState<ProxyChannel[]>([])
  const [settings, setSettings] = useState<ProxyGatewaySettings>(DEFAULT_SETTINGS)
  const [draft, setDraft] = useState<GatewayDraft>(() => toDraft(DEFAULT_SETTINGS))
  const [runtime, setRuntime] = useState<ProxyRuntimeStatus | null>(null)
  const [logs, setLogs] = useState<RuntimeLogLine[]>([])
  const [loading, setLoading] = useState(true)
  const [savingSettings, setSavingSettings] = useState(false)
  const [actionBusy, setActionBusy] = useState<string | null>(null)
  const [dialog, setDialog] = useState<ChannelDialogState>({ open: false, channel: null })
  const [activeTab, setActiveTab] = useState<GatewayTab>("channels")
  const [searchKeyword, setSearchKeyword] = useState("")
  const [modeFilter, setModeFilter] = useState<ModeFilter>("all")
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all")
  const [logStreamFilter, setLogStreamFilter] = useState<LogStreamFilter>("all")
  const appliedQueryRef = useRef(false)

  const loadChannels = useCallback(async () => {
    try {
      const res = await fetch("/api/proxy-gateway/channels")
      if (!res.ok) return
      const data = (await res.json()) as { channels?: ProxyChannel[] }
      if (Array.isArray(data.channels)) setChannels(data.channels)
    } catch {
      // 忽略轮询错误
    }
  }, [])

  const loadRuntime = useCallback(async () => {
    try {
      const res = await fetch("/api/proxy-gateway/runtime")
      if (!res.ok) return
      const data = (await res.json()) as { status?: ProxyRuntimeStatus; logs?: RuntimeLogLine[] }
      if (data.status) setRuntime(data.status)
      if (Array.isArray(data.logs)) setLogs(data.logs)
    } catch {
      // 忽略轮询错误
    }
  }, [])

  const loadAll = useCallback(async () => {
    const [settingsRes] = await Promise.all([
      fetch("/api/proxy-gateway/settings").catch(() => null),
      loadChannels(),
      loadRuntime(),
    ])
    if (settingsRes?.ok) {
      const data = (await settingsRes.json()) as { settings?: ProxyGatewaySettings }
      if (data.settings) {
        setSettings(data.settings)
        setDraft(toDraft(data.settings))
      }
    }
    setLoading(false)
  }, [loadChannels, loadRuntime])

  useEffect(() => {
    void loadAll()
  }, [loadAll])

  useEffect(() => {
    const timer = setInterval(() => {
      if (typeof document !== "undefined" && document.hidden) return
      void loadRuntime()
    }, 5000)
    return () => clearInterval(timer)
  }, [loadRuntime])

  useEffect(() => {
    if (appliedQueryRef.current || loading) return
    const nodeId = searchParams.get("nodeId")?.trim()
    const groupId = searchParams.get("groupId")?.trim()
    if (!nodeId && !groupId) return
    appliedQueryRef.current = true
    setDialog({
      open: true,
      channel: null,
      prefillNodeIds: nodeId ? [nodeId] : undefined,
      prefillGroupIds: groupId ? [groupId] : undefined,
    })
  }, [loading, searchParams])

  const parseDraft = (): Omit<ProxyGatewaySettings, "enabled"> | null => {
    const listenAddress = draft.listenAddress.trim()
    if (!listenAddress || /[\s/]/.test(listenAddress)) {
      showToast({
        title: "监听地址无效",
        description: "监听地址不能为空，且不能包含空白或斜杠",
        variant: "destructive",
      })
      return null
    }
    const portText = draft.listenPort.trim()
    const listenPort = /^\d+$/.test(portText) ? Number(portText) : NaN
    if (!Number.isInteger(listenPort) || listenPort < 1 || listenPort > 65535) {
      showToast({
        title: "网关端口无效",
        description: "网关端口必须为 1-65535 的整数",
        variant: "destructive",
      })
      return null
    }
    return { listenAddress, listenPort, protocol: draft.protocol }
  }

  const commitSettings = async (
    next: ProxyGatewaySettings,
    successTitle: string,
    syncDraft = true
  ) => {
    setSavingSettings(true)
    try {
      const res = await fetch("/api/proxy-gateway/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(next),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: unknown }
        showToast({
          title: "操作失败",
          description: typeof data.error === "string" ? data.error : undefined,
          variant: "destructive",
        })
        return
      }
      const data = (await res.json().catch(() => ({}))) as { settings?: ProxyGatewaySettings }
      const saved = data.settings ?? next
      setSettings(saved)
      if (syncDraft) setDraft(toDraft(saved))
      await loadRuntime()
      showToast({ title: successTitle, variant: "success" })
    } catch {
      showToast({ title: "操作失败", description: "网络错误", variant: "destructive" })
    } finally {
      setSavingSettings(false)
    }
  }

  const handleSaveDraft = (enabled: boolean, successTitle: string) => {
    const parsed = parseDraft()
    if (!parsed) return
    void commitSettings({ ...parsed, enabled }, successTitle, true)
  }

  const runRuntimeAction = async (action: string) => {
    setActionBusy(action)
    try {
      const res = await fetch("/api/proxy-gateway/runtime", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action }),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: unknown }
        showToast({
          title: "操作失败",
          description: typeof data.error === "string" ? data.error : undefined,
          variant: "destructive",
        })
        return
      }
      const data = (await res.json()) as { status?: ProxyRuntimeStatus; logs?: RuntimeLogLine[] }
      if (data.status) setRuntime(data.status)
      if (Array.isArray(data.logs)) setLogs(data.logs)
      const successTitle =
        action === "download-binary" && data.status?.version
          ? `Mihomo 内核已就绪（${data.status.version}）`
          : "操作已完成"
      showToast({ title: successTitle, variant: "success" })
    } catch {
      showToast({ title: "操作失败", description: "网络错误", variant: "destructive" })
    } finally {
      setActionBusy(null)
    }
  }

  const handleDelete = async (channel: ProxyChannel) => {
    const confirmed = await showConfirm({
      title: `删除通道「${channel.name}」？`,
      description: "删除后使用该通道的客户端与订阅拉取会立即失效。",
      confirmText: "删除",
      variant: "destructive",
    })
    if (!confirmed) return
    const res = await fetch(`/api/proxy-gateway/channels/${channel.id}`, { method: "DELETE" })
    if (!res.ok) {
      showToast({ title: "删除失败", variant: "destructive" })
      return
    }
    showToast({ title: "通道已删除", variant: "success" })
    void loadChannels()
    void loadRuntime()
  }

  const statusByChannel = useMemo(
    () => new Map((runtime?.channels ?? []).map((item) => [item.channelId, item])),
    [runtime?.channels]
  )

  const filteredChannels = useMemo(() => {
    const kw = searchKeyword.trim().toLowerCase()
    return channels.filter((channel) => {
      if (modeFilter !== "all" && channel.accessMode !== modeFilter) return false
      const chStatus = statusByChannel.get(channel.id)
      const isRunning = channel.enabled && Boolean(chStatus?.running)
      if (statusFilter === "running" && !isRunning) return false
      if (statusFilter === "stopped" && (!channel.enabled || isRunning)) return false
      if (statusFilter === "disabled" && channel.enabled) return false
      if (!kw) return true
      const haystack = [
        channel.name,
        channel.username,
        channel.remark,
        channel.listenPort ? String(channel.listenPort) : "",
      ]
        .join(" ")
        .toLowerCase()
      return haystack.includes(kw)
    })
  }, [channels, modeFilter, searchKeyword, statusByChannel, statusFilter])

  const filteredLogs = useMemo(() => {
    if (logStreamFilter === "all") return logs
    return logs.filter((line) => line.stream === logStreamFilter)
  }, [logStreamFilter, logs])

  if (loading) return <PageLoading />

  const scheme = settings.protocol === "http" ? "http" : "socks5"
  const gatewayUrl = `${scheme}://${settings.listenAddress}:${settings.listenPort}`
  const curlExample = `curl -x ${gatewayUrl} --proxy-user <账号>:<密码> https://ipinfo.io`
  const isDirty =
    draft.listenAddress.trim() !== settings.listenAddress ||
    draft.listenPort.trim() !== String(settings.listenPort) ||
    draft.protocol !== settings.protocol
  const hasEnabledGatewayChannel = channels.some(
    (item) => item.enabled && item.accessMode === "gateway"
  )
  const busy = savingSettings || actionBusy !== null
  const unbuiltErrors = (runtime?.buildErrors ?? []).filter(
    (item) => !statusByChannel.has(item.channelId)
  )

  const gatewayChannelCount = channels.filter((c) => c.accessMode === "gateway").length
  const standaloneChannelCount = channels.filter((c) => c.accessMode === "standalone").length
  const runningChannelCount = channels.filter(
    (c) => c.enabled && Boolean(statusByChannel.get(c.id)?.running)
  ).length
  const totalConnections = (runtime?.channels ?? []).reduce(
    (sum, item) => sum + item.connections,
    0
  )
  const totalUpload = (runtime?.channels ?? []).reduce((sum, item) => sum + item.upload, 0)
  const totalDownload = (runtime?.channels ?? []).reduce((sum, item) => sum + item.download, 0)
  const hasChannelFilters =
    searchKeyword.trim() !== "" || modeFilter !== "all" || statusFilter !== "all"

  const renderGatewayBadge = () => {
    if (!runtime?.installed) return <Badge variant="warning">未安装内核</Badge>
    if (settings.enabled) {
      if (runtime.running) return <Badge variant="success">运行中</Badge>
      if (hasEnabledGatewayChannel) return <Badge variant="warning">未运行</Badge>
      return <Badge variant="secondary">已开启 · 待建通道</Badge>
    }
    return (
      <>
        <Badge variant="secondary">未启动</Badge>
        {runtime.running && <Badge variant="success">独立端口运行中</Badge>}
      </>
    )
  }

  return (
    <div className="page-container">
      <PageHeader
        title="代理网关"
        description="用内置 Mihomo 内核把节点池变成标准的 HTTP / SOCKS5 代理出口：共享网关按账号分流，也可为通道开独立端口。"
        className="mb-0"
      >
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" size="sm" disabled={busy}>
              <Server className="h-3.5 w-3.5" />
              内核管理
              <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => void runRuntimeAction("reload")}>
              <RefreshCw className="h-3.5 w-3.5" />
              重载配置
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => void runRuntimeAction("restart")}>
              <RotateCcw className="h-3.5 w-3.5" />
              重启内核
            </DropdownMenuItem>
            <DropdownMenuItem
              disabled={!runtime?.running}
              onSelect={() => void runRuntimeAction("stop")}
            >
              <Square className="h-3.5 w-3.5" />
              停止内核
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => void runRuntimeAction("download-binary")}>
              <Download className="h-3.5 w-3.5" />
              {runtime?.installed ? "更新 Mihomo 内核" : "下载 Mihomo 内核"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem onSelect={() => setActiveTab("logs")}>
              <Terminal className="h-3.5 w-3.5" />
              查看内核日志
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>

        <Button size="sm" onClick={() => setDialog({ open: true, channel: null })}>
          <Plus className="h-3.5 w-3.5" />
          新建通道
        </Button>
      </PageHeader>

      {/* 运行态概览条 */}
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardContent className="flex h-full flex-col justify-between gap-2.5 p-4">
            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-label">共享网关</span>
                {renderGatewayBadge()}
              </div>
              <div className="flex items-center gap-1.5">
                <span className="truncate font-mono text-[13px] font-medium tabular-nums text-foreground">
                  {gatewayUrl}
                </span>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      aria-label="复制网关地址"
                      className="shrink-0 text-muted-foreground transition-colors hover:text-foreground"
                      onClick={async () => {
                        const ok = await copyToClipboard(gatewayUrl)
                        showToast({
                          title: ok ? "网关地址已复制" : "复制失败",
                          variant: ok ? "success" : "destructive",
                        })
                      }}
                    >
                      <Copy className="h-3 w-3" />
                    </button>
                  </TooltipTrigger>
                  <TooltipContent>复制网关地址</TooltipContent>
                </Tooltip>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {!runtime?.installed ? (
                <Button
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={busy}
                  onClick={() => runRuntimeAction("download-binary")}
                >
                  {actionBusy === "download-binary" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Download className="h-3 w-3" />
                  )}
                  {actionBusy === "download-binary" ? "下载中…" : "下载 Mihomo"}
                </Button>
              ) : !settings.enabled ? (
                <Button
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={busy}
                  onClick={() =>
                    handleSaveDraft(
                      true,
                      hasEnabledGatewayChannel ? "共享网关已启动" : "共享网关已开启"
                    )
                  }
                >
                  {savingSettings ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <Play className="h-3 w-3" />
                  )}
                  启动共享网关
                </Button>
              ) : runtime.running ? (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={busy}
                  onClick={() =>
                    commitSettings({ ...settings, enabled: false }, "共享网关已停止", false)
                  }
                >
                  <Square className="h-3 w-3" />
                  停止共享网关
                </Button>
              ) : hasEnabledGatewayChannel ? (
                <Button
                  size="sm"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={busy}
                  onClick={() => {
                    if (isDirty) handleSaveDraft(true, "共享网关已启动")
                    else void runRuntimeAction("reload")
                  }}
                >
                  <Play className="h-3 w-3" />
                  启动内核
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-7 px-2.5 text-[11px]"
                  disabled={busy}
                  onClick={() =>
                    commitSettings({ ...settings, enabled: false }, "共享网关已关闭", false)
                  }
                >
                  关闭共享网关
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                className="ml-auto h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                onClick={() => setActiveTab("settings")}
              >
                <Settings2 className="h-3 w-3" />
                配置
              </Button>
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex h-full flex-col justify-between gap-2 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-label">代理通道</span>
              {(runtime?.buildErrors.length ?? 0) > 0 && (
                <Badge variant="warning">构建失败 {runtime?.buildErrors.length}</Badge>
              )}
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono text-[22px] font-semibold leading-none tabular-nums text-foreground">
                {runningChannelCount}
              </span>
              <span className="font-mono text-[13px] tabular-nums text-muted-foreground">
                / {channels.length}
              </span>
              <span className="text-[11px] text-muted-foreground">运行中</span>
            </div>
            <p className="text-[11px] text-muted-foreground">
              共享网关 {gatewayChannelCount} · 独立端口 {standaloneChannelCount}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex h-full flex-col justify-between gap-2 p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="text-label">活跃连接</span>
              {runtime?.version && <Badge variant="mono">{runtime.version}</Badge>}
            </div>
            <div className="flex items-baseline gap-1.5">
              <span className="font-mono text-[22px] font-semibold leading-none tabular-nums text-foreground">
                {totalConnections}
              </span>
              <Activity className="h-3.5 w-3.5 text-muted-foreground" />
            </div>
            <p className="text-[11px] text-muted-foreground">
              {!runtime?.installed
                ? "尚未安装 Mihomo 内核"
                : runtime.running
                  ? "Mihomo 内核运行中"
                  : "Mihomo 内核未运行"}
            </p>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex h-full flex-col justify-between gap-2 p-4">
            <span className="text-label">累计流量</span>
            <div className="space-y-0.5 font-mono text-[13px] font-medium tabular-nums text-foreground">
              <div className="flex items-center gap-1.5">
                <ArrowUp className="h-3.5 w-3.5 text-muted-foreground" />
                <span>上行 {formatBytes(totalUpload)}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <ArrowDown className="h-3.5 w-3.5 text-muted-foreground" />
                <span>下行 {formatBytes(totalDownload)}</span>
              </div>
            </div>
            <p className="text-[11px] text-muted-foreground">
              {runtime?.updatedAt
                ? `更新于 ${new Date(runtime.updatedAt).toLocaleTimeString()}`
                : "暂无运行时数据"}
            </p>
          </CardContent>
        </Card>
      </div>

      {/* 运行态异常或未生效通道提示 */}
      {(runtime?.lastError || unbuiltErrors.length > 0) && (
        <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-warning/40 bg-warning-soft px-3.5 py-2.5 text-[12px]">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
            <div className="min-w-0 space-y-0.5">
              {runtime?.lastError && <p className="font-medium">{runtime.lastError}</p>}
              {unbuiltErrors.map((item) => (
                <p key={item.channelId} className="text-[11px]">
                  「{item.channelName}」未生效：{item.error}
                </p>
              ))}
            </div>
          </div>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 shrink-0 px-2 text-[11px]"
            onClick={() => setActiveTab("logs")}
          >
            <ScrollText className="h-3 w-3" />
            查看日志
          </Button>
        </div>
      )}

      {/* 主体分区：代理通道 / 网关设置 / 内核日志 */}
      <Tabs value={activeTab} onValueChange={(value) => setActiveTab(value as GatewayTab)}>
        <TabsList className="max-w-full justify-start overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsTrigger value="channels" className="px-2.5 text-[12px] sm:text-[13px]">
            <Power className="hidden h-3.5 w-3.5 sm:block" />
            代理通道（{channels.length}）
          </TabsTrigger>
          <TabsTrigger value="settings" className="px-2.5 text-[12px] sm:text-[13px]">
            <SlidersHorizontal className="hidden h-3.5 w-3.5 sm:block" />
            网关设置
            {isDirty && (
              <span className="h-1.5 w-1.5 rounded-full bg-primary" title="有未保存更改" />
            )}
          </TabsTrigger>
          <TabsTrigger value="logs" className="px-2.5 text-[12px] sm:text-[13px]">
            <ScrollText className="hidden h-3.5 w-3.5 sm:block" />
            内核日志（{logs.length}）
          </TabsTrigger>
        </TabsList>

        <TabsContent value="channels" className="space-y-4">
          {channels.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-full sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  className="h-8 pl-8 text-[12px]"
                  placeholder="搜索名称、账号、端口或备注…"
                  value={searchKeyword}
                  onChange={(e) => setSearchKeyword(e.target.value)}
                />
              </div>

              <Select
                value={modeFilter}
                onValueChange={(value) => setModeFilter(value as ModeFilter)}
              >
                <SelectTrigger className="h-8 w-32 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部模式</SelectItem>
                  <SelectItem value="gateway">共享网关</SelectItem>
                  <SelectItem value="standalone">独立端口</SelectItem>
                </SelectContent>
              </Select>

              <Select
                value={statusFilter}
                onValueChange={(value) => setStatusFilter(value as StatusFilter)}
              >
                <SelectTrigger className="h-8 w-28 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">全部状态</SelectItem>
                  <SelectItem value="running">运行中</SelectItem>
                  <SelectItem value="stopped">未运行</SelectItem>
                  <SelectItem value="disabled">已停用</SelectItem>
                </SelectContent>
              </Select>

              <div className="ml-auto flex items-center gap-2">
                {hasChannelFilters && (
                  <Button
                    size="sm"
                    variant="ghost"
                    className="h-8 px-2 text-[12px]"
                    onClick={() => {
                      setSearchKeyword("")
                      setModeFilter("all")
                      setStatusFilter("all")
                    }}
                  >
                    重置筛选
                  </Button>
                )}
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {filteredChannels.length} / {channels.length}
                </span>
              </div>
            </div>
          )}

          {channels.length === 0 ? (
            <EmptyState
              icon={Power}
              title="还没有代理通道"
              description="创建第一个通道，把节点池暴露成 HTTP/SOCKS5 代理。"
              action={
                <Button size="sm" onClick={() => setDialog({ open: true, channel: null })}>
                  <Plus className="h-3.5 w-3.5" />
                  新建通道
                </Button>
              }
            />
          ) : filteredChannels.length === 0 ? (
            <EmptyState
              icon={Search}
              title="没有匹配的代理通道"
              description="尝试调整关键词、接入模式或状态筛选条件。"
              action={
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setSearchKeyword("")
                    setModeFilter("all")
                    setStatusFilter("all")
                  }}
                >
                  清空筛选
                </Button>
              }
            />
          ) : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {filteredChannels.map((channel) => (
                <ProxyChannelCard
                  key={channel.id}
                  channel={channel}
                  status={statusByChannel.get(channel.id)}
                  gateway={settings}
                  onEdit={(item) => setDialog({ open: true, channel: item })}
                  onDelete={handleDelete}
                  onChanged={() => {
                    void loadChannels()
                    void loadRuntime()
                  }}
                />
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="settings">
          <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
            <Card>
              <CardHeader className="p-5 pb-3">
                <div className="flex flex-wrap items-center gap-2">
                  <CardTitle>共享网关监听设置</CardTitle>
                  {renderGatewayBadge()}
                  {runtime?.version && (
                    <Badge variant="mono" className="ml-auto">
                      {runtime.version}
                    </Badge>
                  )}
                </div>
                <CardDescription>
                  所有接入方式为“共享网关”的通道共用该监听端口，通过代理账号与密码自动分流。
                </CardDescription>
              </CardHeader>

              <CardContent className="space-y-4 p-5 pt-2">
                <div className="grid gap-3 sm:grid-cols-[1fr_104px_168px]">
                  <div className="space-y-1.5">
                    <Label className="text-[12px]">监听地址</Label>
                    <Input
                      className="h-8 font-mono text-[12px]"
                      value={draft.listenAddress}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, listenAddress: e.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[12px]">端口</Label>
                    <Input
                      className="h-8 font-mono text-[12px]"
                      value={draft.listenPort}
                      onChange={(e) =>
                        setDraft((prev) => ({ ...prev, listenPort: e.target.value }))
                      }
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-[12px]">协议</Label>
                    <Select
                      value={draft.protocol}
                      onValueChange={(value) =>
                        setDraft((prev) => ({ ...prev, protocol: value as ProxyChannelProtocol }))
                      }
                    >
                      <SelectTrigger className="h-8 text-[12px]">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {Object.entries(PROXY_CHANNEL_PROTOCOL_LABELS).map(([value, label]) => (
                          <SelectItem key={value} value={value}>
                            {label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-3 py-2 font-mono text-[11px] text-muted-foreground">
                  <span>{gatewayUrl}</span>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label="复制网关地址"
                        className="text-muted-foreground transition-colors hover:text-foreground"
                        onClick={async () => {
                          const ok = await copyToClipboard(gatewayUrl)
                          showToast({
                            title: ok ? "已复制" : "复制失败",
                            variant: ok ? "success" : "destructive",
                          })
                        }}
                      >
                        <Copy className="h-3 w-3" />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>复制网关地址</TooltipContent>
                  </Tooltip>
                  <span className="font-sans">账号见各通道，密码即通道密码</span>
                </div>

                {settings.enabled && !runtime?.running && !hasEnabledGatewayChannel && (
                  <p className="text-[11px] text-muted-foreground">
                    共享网关已开启，新建并启用一个共享网关通道后将自动启动内核。
                  </p>
                )}
              </CardContent>

              <Separator />

              <CardFooter className="flex-wrap items-center gap-2 p-5 pt-4">
                {!runtime?.installed ? (
                  <>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => runRuntimeAction("download-binary")}
                    >
                      {actionBusy === "download-binary" ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      {actionBusy === "download-binary" ? "下载中…" : "下载 Mihomo"}
                    </Button>
                    {isDirty && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => handleSaveDraft(settings.enabled, "网关设置已保存")}
                      >
                        保存设置
                      </Button>
                    )}
                  </>
                ) : !settings.enabled ? (
                  <>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() =>
                        handleSaveDraft(
                          true,
                          hasEnabledGatewayChannel ? "共享网关已启动" : "共享网关已开启"
                        )
                      }
                    >
                      {savingSettings ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      启动共享网关
                    </Button>
                    {isDirty && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => handleSaveDraft(false, "网关设置已保存")}
                      >
                        仅保存设置
                      </Button>
                    )}
                    {runtime.running && (
                      <Button
                        size="sm"
                        variant="ghost"
                        disabled={busy}
                        onClick={() => runRuntimeAction("stop")}
                      >
                        <Square className="h-3.5 w-3.5" />
                        停止内核
                      </Button>
                    )}
                  </>
                ) : runtime.running ? (
                  <>
                    {isDirty && (
                      <>
                        <Button
                          size="sm"
                          disabled={busy}
                          onClick={() => handleSaveDraft(true, "设置已保存并应用")}
                        >
                          保存并应用
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onClick={() => setDraft(toDraft(settings))}
                        >
                          取消
                        </Button>
                      </>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        commitSettings({ ...settings, enabled: false }, "共享网关已停止", false)
                      }
                    >
                      <Square className="h-3.5 w-3.5" />
                      停止共享网关
                    </Button>
                  </>
                ) : hasEnabledGatewayChannel ? (
                  <>
                    <Button
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        if (isDirty) {
                          handleSaveDraft(true, "共享网关已启动")
                        } else {
                          void runRuntimeAction("reload")
                        }
                      }}
                    >
                      <Play className="h-3.5 w-3.5" />
                      启动内核
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        commitSettings({ ...settings, enabled: false }, "共享网关已关闭", false)
                      }
                    >
                      关闭共享网关
                    </Button>
                  </>
                ) : (
                  <>
                    {isDirty && (
                      <Button
                        size="sm"
                        disabled={busy}
                        onClick={() => handleSaveDraft(true, "网关设置已保存")}
                      >
                        保存设置
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() =>
                        commitSettings({ ...settings, enabled: false }, "共享网关已关闭", false)
                      }
                    >
                      关闭共享网关
                    </Button>
                  </>
                )}
              </CardFooter>
            </Card>

            <Card>
              <CardHeader className="p-5 pb-3">
                <CardTitle>接入与部署说明</CardTitle>
                <CardDescription>配置客户端代理、容器端口映射与订阅拉取出口</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 p-5 pt-2">
                <ol className="list-decimal space-y-1.5 pl-4 text-[12px] leading-relaxed text-muted-foreground">
                  <li>先在节点管理里准备节点，可按分组勾选或配置前置跳板链。</li>
                  <li>新建通道：共享网关用「账号 + 密码」区分，独立端口各有自己的监听。</li>
                  <li>客户端填 {gatewayUrl}，账号填通道账号；独立端口直接填对应端口。</li>
                  <li>订阅拉取代理可直接选通道，让机场订阅走真实代理出口。</li>
                </ol>

                <Separator />

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-muted-foreground">
                    <span>命令行验证示例</span>
                    <button
                      type="button"
                      className="inline-flex items-center gap-1 text-primary hover:underline"
                      onClick={async () => {
                        const ok = await copyToClipboard(curlExample)
                        showToast({
                          title: ok ? "命令已复制" : "复制失败",
                          variant: ok ? "success" : "destructive",
                        })
                      }}
                    >
                      <Copy className="h-3 w-3" />
                      复制
                    </button>
                  </div>
                  <pre className="overflow-x-auto rounded-md bg-muted/50 p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
                    {curlExample}
                  </pre>
                </div>

                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  Docker 部署时监听地址填 <code className="text-foreground">0.0.0.0</code>，并在{" "}
                  <code className="text-foreground">docker-compose.yml</code> 中映射对应端口。
                </p>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="logs">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0 border-b p-4">
              <div className="flex flex-wrap items-center gap-2">
                <CardTitle className="text-[14px]">Mihomo 运行时日志</CardTitle>
                {!runtime?.installed ? (
                  <Badge variant="warning">未安装</Badge>
                ) : runtime.running ? (
                  <Badge variant="success">运行中</Badge>
                ) : (
                  <Badge variant="secondary">未运行</Badge>
                )}
                {runtime?.version && <Badge variant="mono">{runtime.version}</Badge>}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Select
                  value={logStreamFilter}
                  onValueChange={(value) => setLogStreamFilter(value as LogStreamFilter)}
                >
                  <SelectTrigger className="h-8 w-28 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部流</SelectItem>
                    <SelectItem value="system">system</SelectItem>
                    <SelectItem value="stdout">stdout</SelectItem>
                    <SelectItem value="stderr">stderr</SelectItem>
                  </SelectContent>
                </Select>

                <Button
                  size="sm"
                  variant="outline"
                  disabled={filteredLogs.length === 0}
                  onClick={async () => {
                    const text = filteredLogs
                      .map((line) => `${line.at.slice(11, 19)} [${line.stream}] ${line.text}`)
                      .join("\n")
                    const ok = await copyToClipboard(text)
                    showToast({
                      title: ok ? "日志已复制" : "复制失败",
                      variant: ok ? "success" : "destructive",
                    })
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                  复制日志
                </Button>

                <Button size="sm" variant="outline" onClick={() => void loadRuntime()}>
                  <RefreshCw className="h-3.5 w-3.5" />
                  刷新
                </Button>
              </div>
            </CardHeader>

            <CardContent className="p-4">
              <ScrollArea className="h-[400px] rounded-md border bg-muted/40 p-3">
                {filteredLogs.length === 0 ? (
                  <div className="flex h-[360px] items-center justify-center text-[12px] text-muted-foreground">
                    暂无日志记录
                  </div>
                ) : (
                  <div className="space-y-1 font-mono text-[11px] leading-relaxed">
                    {filteredLogs.map((line, index) => (
                      <div key={`${line.at}-${index}`} className="flex items-start gap-2 break-all">
                        <span className="shrink-0 text-muted-foreground/75">
                          {line.at.slice(11, 19)}
                        </span>
                        <span
                          className={cn(
                            "w-12 shrink-0 text-[10px] uppercase",
                            line.stream === "stderr"
                              ? "text-destructive"
                              : line.stream === "system"
                                ? "text-primary"
                                : "text-muted-foreground"
                          )}
                        >
                          {line.stream}
                        </span>
                        <span className="min-w-0 flex-1 text-foreground">{line.text}</span>
                      </div>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {actionBusy && (
        <div className="fixed bottom-4 right-4 z-40 flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-[12px] text-muted-foreground shadow-elevated">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          {actionBusy === "download-binary" ? "正在下载最新 Mihomo 内核…" : "正在执行…"}
        </div>
      )}

      <ProxyChannelDialog
        open={dialog.open}
        onOpenChange={(open) => setDialog((prev) => ({ ...prev, open }))}
        channel={dialog.channel}
        prefillNodeIds={dialog.prefillNodeIds}
        prefillGroupIds={dialog.prefillGroupIds}
        onSaved={() => {
          void loadChannels()
          void loadRuntime()
        }}
      />
    </div>
  )
}

export default function ProxyGatewayPage() {
  return (
    <Suspense fallback={<PageLoading />}>
      <ProxyGatewayContent />
    </Suspense>
  )
}
