"use client"

import { Suspense, useCallback, useEffect, useRef, useState } from "react"
import { useSearchParams } from "next/navigation"
import {
  Copy,
  Download,
  Loader2,
  Play,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  ScrollText,
  Square,
} from "lucide-react"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Card, CardContent } from "@/components/ui/card"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { EmptyState, PageLoading } from "@/components/ui/states"
import { showToast } from "@/components/ui/toast"
import { showConfirm } from "@/components/ui/confirm-dialog"
import { copyToClipboard } from "@/lib/utils"
import { ProxyChannelCard } from "@/components/proxy-gateway/ProxyChannelCard"
import { ProxyChannelDialog } from "@/components/proxy-gateway/ProxyChannelDialog"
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
  const [showLogs, setShowLogs] = useState(false)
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
      showToast({ title: "操作已完成", variant: "success" })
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

  if (loading) return <PageLoading />

  const scheme = settings.protocol === "http" ? "http" : "socks5"
  const gatewayUrl = `${scheme}://${settings.listenAddress}:${settings.listenPort}`
  const isDirty =
    draft.listenAddress.trim() !== settings.listenAddress ||
    draft.listenPort.trim() !== String(settings.listenPort) ||
    draft.protocol !== settings.protocol
  const hasEnabledGatewayChannel = channels.some(
    (item) => item.enabled && item.accessMode === "gateway"
  )
  const busy = savingSettings || actionBusy !== null
  const statusByChannel = new Map(
    (runtime?.channels ?? []).map((item) => [item.channelId, item])
  )
  const unbuiltErrors = (runtime?.buildErrors ?? []).filter(
    (item) => !statusByChannel.has(item.channelId)
  )

  return (
    <div>
      <PageHeader
        title="代理网关"
        description="用内置 Mihomo 内核把节点池变成标准的 HTTP/SOCKS5 代理出口：共享网关按账号分流，也可为每个通道开独立端口。"
      >
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => runRuntimeAction("reload")}
        >
          <RefreshCw className="mr-1.5 h-3.5 w-3.5" />
          重载配置
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={busy}
          onClick={() => runRuntimeAction("restart")}
        >
          <RotateCcw className="mr-1.5 h-3.5 w-3.5" />
          重启内核
        </Button>
        <Button size="sm" onClick={() => setDialog({ open: true, channel: null })}>
          <Plus className="mr-1.5 h-3.5 w-3.5" />
          新建通道
        </Button>
      </PageHeader>

      <div className="mb-5 grid gap-4 lg:grid-cols-[1.1fr_0.9fr]">
        <Card>
          <CardContent className="space-y-3 p-4">
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-[13px] font-medium text-foreground">共享网关</p>
              {!runtime?.installed ? (
                <Badge variant="warning">未安装内核</Badge>
              ) : settings.enabled ? (
                runtime.running ? (
                  <Badge variant="success">运行中</Badge>
                ) : hasEnabledGatewayChannel ? (
                  <Badge variant="warning">未运行</Badge>
                ) : (
                  <Badge variant="secondary">已开启 · 待建通道</Badge>
                )
              ) : (
                <>
                  <Badge variant="secondary">未启动</Badge>
                  {runtime.running && <Badge variant="success">独立端口运行中</Badge>}
                </>
              )}
              {runtime?.version && (
                <span className="font-mono text-[11px] text-muted-foreground">
                  {runtime.version}
                </span>
              )}
            </div>

            <div className="grid gap-2 sm:grid-cols-[1fr_92px_168px]">
              <div className="space-y-1">
                <Label className="text-[11px]">监听地址</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  value={draft.listenAddress}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, listenAddress: e.target.value }))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">端口</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  value={draft.listenPort}
                  onChange={(e) =>
                    setDraft((prev) => ({ ...prev, listenPort: e.target.value }))
                  }
                />
              </div>
              <div className="space-y-1">
                <Label className="text-[11px]">协议</Label>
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

            <div className="flex flex-wrap items-center gap-2">
              {!runtime?.installed ? (
                <>
                  <Button
                    size="sm"
                    disabled={busy}
                    onClick={() => runRuntimeAction("download-binary")}
                  >
                    {actionBusy === "download-binary" ? (
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Download className="mr-1.5 h-3.5 w-3.5" />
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
                      <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Play className="mr-1.5 h-3.5 w-3.5" />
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
                      <Square className="mr-1.5 h-3.5 w-3.5" />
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
                    <Square className="mr-1.5 h-3.5 w-3.5" />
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
                    <Play className="mr-1.5 h-3.5 w-3.5" />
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
            </div>

            {settings.enabled && !runtime?.running && !hasEnabledGatewayChannel && (
              <p className="text-[11px] text-muted-foreground">
                共享网关已开启，新建并启用一个共享网关通道后将自动启动内核。
              </p>
            )}

            <p className="flex flex-wrap items-center gap-2 rounded-md bg-muted/50 px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">
              {gatewayUrl}
              <button
                type="button"
                className="text-muted-foreground transition-colors hover:text-foreground"
                onClick={async () => {
                  const ok = await copyToClipboard(gatewayUrl)
                  showToast({ title: ok ? "已复制" : "复制失败", variant: ok ? "success" : "destructive" })
                }}
              >
                <Copy className="h-3 w-3" />
              </button>
              <span className="font-sans">账号见各通道，密码即通道密码</span>
            </p>

            <button
              type="button"
              className="flex items-center gap-1 text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              onClick={() => setShowLogs((prev) => !prev)}
            >
              <ScrollText className="h-3 w-3" />
              {showLogs ? "收起内核日志" : "查看内核日志"}
            </button>
            {showLogs && (
              <pre className="max-h-48 overflow-auto rounded-md bg-muted/60 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
                {logs.length === 0
                  ? "暂无日志"
                  : logs
                      .slice(-60)
                      .map((line) => `${line.at.slice(11, 19)} ${line.text}`)
                      .join("\n")}
              </pre>
            )}

            {runtime?.lastError && (
              <p className="rounded-md bg-warning-soft px-2 py-1.5 text-[11px]">
                {runtime.lastError}
              </p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardContent className="space-y-3 p-4">
            <p className="text-[13px] font-medium text-foreground">使用说明</p>
            <ol className="list-decimal space-y-1.5 pl-4 text-[12px] leading-relaxed text-muted-foreground">
              <li>先在节点管理里准备节点，可按分组或正则圈定出口。</li>
              <li>新建通道：共享网关用「账号 + 密码」区分，独立端口各有自己的监听。</li>
              <li>客户端填 {gatewayUrl}，账号填通道账号；独立端口直接填对应端口。</li>
              <li>订阅拉取代理可直接选通道，让机场订阅走真实代理出口。</li>
            </ol>
            <p className="text-[11px] text-muted-foreground">
              Docker 部署时监听地址填 0.0.0.0，并在 docker-compose 里映射端口。
            </p>
            {runtime && (
              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
                <span>通道 {runtime.channels.length}</span>
                <span>构建失败 {runtime.buildErrors.length}</span>
                {runtime.updatedAt && (
                  <span>更新于 {new Date(runtime.updatedAt).toLocaleTimeString()}</span>
                )}
              </div>
            )}
          </CardContent>
        </Card>
      </div>

      {unbuiltErrors.length > 0 && (
        <div className="mb-4 space-y-1 rounded-md border border-warning/40 bg-warning-soft px-3 py-2">
          {unbuiltErrors.map((item) => (
            <p key={item.channelId} className="text-[11px]">
              「{item.channelName}」未生效：{item.error}
            </p>
          ))}
        </div>
      )}

      {channels.length === 0 ? (
        <EmptyState
          icon={Power}
          title="还没有代理通道"
          description="创建第一个通道，把节点池暴露成 HTTP/SOCKS5 代理。"
          action={
            <Button size="sm" onClick={() => setDialog({ open: true, channel: null })}>
              <Plus className="mr-1.5 h-3.5 w-3.5" />
              新建通道
            </Button>
          }
        />
      ) : (
        <div className="grid gap-3 xl:grid-cols-2">
          {channels.map((channel) => (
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

      {actionBusy && (
        <div className="fixed bottom-4 right-4 flex items-center gap-2 rounded-md border bg-card px-3 py-2 text-[12px] text-muted-foreground shadow-elevated">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          正在执行…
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
