"use client"

import { useEffect, useMemo, useState } from "react"
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Globe2,
  Loader2,
  MoreHorizontal,
  Pencil,
  PlugZap,
  RefreshCw,
  Trash2,
  Unplug,
} from "lucide-react"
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { showToast } from "@/components/ui/toast"
import { getLatencyTone, getShortErrorLabel } from "@/lib/node-test-utils"
import { cn, copyToClipboard } from "@/lib/utils"
import {
  PROXY_CHANNEL_PROTOCOL_LABELS,
  PROXY_STRATEGY_LABELS,
  type ProxyChannel,
  type ProxyChannelNodeStatus,
  type ProxyChannelRuntimeStatus,
  type ProxyGatewaySettings,
  type ProxyNodeTestState,
} from "@/lib/types"

export function formatBytes(bytes: number): string {
  if (!bytes) return "0 B"
  const units = ["B", "KB", "MB", "GB", "TB"]
  let value = bytes
  let index = 0
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024
    index += 1
  }
  return `${value.toFixed(value >= 100 || index === 0 ? 0 : 1)} ${units[index]}`
}

function copyTarget(channel: ProxyChannel, gateway: ProxyGatewaySettings): string {
  const authPrefix = channel.username ? `${channel.username}@` : ""
  if (channel.accessMode === "gateway") {
    const scheme = gateway.protocol === "http" ? "http" : "socks5"
    return `${scheme}://${authPrefix}${gateway.listenAddress}:${gateway.listenPort}`
  }
  const scheme = channel.protocol === "http" ? "http" : "socks5"
  return `${scheme}://${authPrefix}${channel.listenAddress}:${channel.listenPort}`
}

interface ProxyChannelCardProps {
  channel: ProxyChannel
  status?: ProxyChannelRuntimeStatus
  gateway: ProxyGatewaySettings
  onEdit: (channel: ProxyChannel) => void
  onDelete: (channel: ProxyChannel) => void
  onChanged: () => void
}

interface LocalNodeTest {
  ok: boolean
  latency: number | null
  error: string | null
}

function renderLatencyBadge(
  testStatus?: ProxyNodeTestState,
  latency?: number | null,
  testError?: string | null
) {
  if (testStatus === "ok" && typeof latency === "number") {
    const tone = getLatencyTone(latency)
    return (
      <span
        className={cn(
          "inline-flex shrink-0 items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums",
          tone === "fast" ? "bg-success-soft" : "bg-warning-soft"
        )}
      >
        {latency}ms
      </span>
    )
  }
  if (testStatus === "failed") {
    const badge = (
      <span className="inline-flex shrink-0 cursor-default items-center rounded bg-destructive-soft px-1.5 py-0.5 text-[10px] font-medium">
        {getShortErrorLabel(testError)}
      </span>
    )
    return (
      <Tooltip>
        <TooltipTrigger asChild>{badge}</TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs">
          {testError || "测速超时或节点不可达"}
        </TooltipContent>
      </Tooltip>
    )
  }
  return null
}

export function ProxyChannelCard({
  channel,
  status,
  gateway,
  onEdit,
  onDelete,
  onChanged,
}: ProxyChannelCardProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const [localTests, setLocalTests] = useState<Record<string, LocalNodeTest>>({})
  const [preferLocal, setPreferLocal] = useState(false)
  const [showAllLatencies, setShowAllLatencies] = useState(false)

  useEffect(() => {
    setPreferLocal(false)
  }, [status])

  const runAction = async (key: string, request: () => Promise<Response>, success?: string) => {
    setBusy(key)
    try {
      const res = await request()
      if (!res.ok) {
        let message = "操作失败"
        try {
          const data = (await res.json()) as { error?: unknown }
          if (typeof data.error === "string" && data.error) message = data.error
        } catch {
          // 忽略
        }
        showToast({ title: message, variant: "destructive" })
        return null
      }
      if (success) showToast({ title: success, variant: "success" })
      onChanged()
      return (await res.json()) as Record<string, unknown>
    } catch {
      showToast({ title: "网络错误", variant: "destructive" })
      return null
    } finally {
      setBusy(null)
    }
  }

  const handleCopyAddress = async () => {
    const ok = await copyToClipboard(copyTarget(channel, gateway))
    showToast({
      title: ok ? "代理地址已复制" : "复制失败",
      variant: ok ? "success" : "destructive",
    })
  }

  const handleTest = async () => {
    const data = await runAction("test", () =>
      fetch(`/api/proxy-gateway/channels/${channel.id}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "nodes" }),
      })
    )
    if (!data) return

    const results = Array.isArray(data.results)
      ? (data.results as Array<{
          nodeId: string
          nodeName?: string
          ok: boolean
          latency: number | null
          error: string | null
        }>)
      : []

    if (results.length === 0) {
      showToast({ title: "没有可测速的节点", variant: "destructive" })
      return
    }

    setLocalTests((prev) => {
      const next = { ...prev }
      for (const item of results) {
        next[item.nodeId] = { ok: item.ok, latency: item.latency, error: item.error }
      }
      return next
    })
    setPreferLocal(true)

    const resolveName = (nodeId: string, fallbackName?: string) =>
      fallbackName ||
      channelStatus?.nodes.find((item) => item.nodeId === nodeId)?.nodeName ||
      "节点"

    if (results.length === 1) {
      const item = results[0]
      const name = resolveName(item.nodeId, item.nodeName)
      if (item.ok && typeof item.latency === "number") {
        showToast({
          title: `真代理测速完成 · ${item.latency}ms`,
          description: name,
          variant: "success",
        })
      } else {
        showToast({
          title: "真代理测速失败",
          description: `${name}：${item.error || "测速超时或节点不可达"}`,
          variant: "destructive",
        })
      }
      return
    }

    const okResults = results.filter((item) => item.ok && typeof item.latency === "number")
    if (okResults.length > 0) {
      const best = okResults.reduce((min, cur) =>
        (cur.latency ?? Infinity) < (min.latency ?? Infinity) ? cur : min
      )
      const bestName = resolveName(best.nodeId, best.nodeName)
      const failCount = results.length - okResults.length
      showToast({
        title: `真代理测速完成 · ${okResults.length}/${results.length} 可用`,
        description: `最快 ${bestName} ${best.latency}ms${failCount > 0 ? `，${failCount} 个失败` : ""}`,
        variant: "success",
      })
    } else {
      showToast({
        title: `真代理测速失败（0/${results.length} 可用）`,
        description: results[0]?.error || "全部节点测速超时或不可达",
        variant: "destructive",
      })
    }
  }

  const handleProbe = async () => {
    const data = await runAction("probe", () =>
      fetch(`/api/proxy-gateway/channels/${channel.id}/test`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "probe" }),
      })
    )
    if (!data) return
    const probe = data.probe as { ok?: boolean; latency?: number | null; error?: string | null }
    showToast({
      title: probe?.ok ? `探测成功 ${probe.latency ?? "?"}ms` : "探测失败",
      description: probe?.ok ? undefined : probe?.error ?? undefined,
      variant: probe?.ok ? "success" : "destructive",
    })
  }

  const handleIpLookup = async () => {
    const data = await runAction("ip", () =>
      fetch(`/api/proxy-gateway/channels/${channel.id}/ip-lookup`, { method: "POST" })
    )
    if (!data) return
    const egress = data.egress as {
      ok?: boolean
      ip?: string | null
      country?: string | null
      city?: string | null
      isp?: string | null
      latency?: number | null
      error?: string | null
    }
    if (egress?.ok) {
      showToast({
        title: `出口 IP ${egress.ip ?? "未知"}`,
        description: [egress.country, egress.city, egress.isp, egress.latency ? `${egress.latency}ms` : null]
          .filter(Boolean)
          .join(" · "),
        variant: "success",
      })
    } else {
      showToast({
        title: "出口 IP 查询失败",
        description: egress?.error ?? undefined,
        variant: "destructive",
      })
    }
  }

  const handleDisconnect = () =>
    runAction(
      "disconnect",
      () => fetch(`/api/proxy-gateway/channels/${channel.id}/disconnect`, { method: "POST" }),
      "已断开该通道的全部连接"
    )

  const handleSwitch = (nodeId: string) =>
    runAction(
      "switch",
      () =>
        fetch(`/api/proxy-gateway/channels/${channel.id}/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nodeId }),
        }),
      "已切换出口节点"
    )

  const endpoint =
    channel.accessMode === "gateway"
      ? `${gateway.listenAddress}:${gateway.listenPort}`
      : `${channel.listenAddress}:${channel.listenPort ?? "-"}`
  const channelStatus = status

  const mergedNodes = useMemo<ProxyChannelNodeStatus[]>(() => {
    return (channelStatus?.nodes ?? []).map((node) => {
      const local = localTests[node.nodeId]
      const hasServer = node.testStatus && node.testStatus !== "untested"
      if ((preferLocal || !hasServer) && local) {
        return {
          ...node,
          latency: local.ok ? local.latency : null,
          testStatus: local.ok ? "ok" : "failed",
          testError: local.ok ? null : local.error,
        }
      }
      return node
    })
  }, [channelStatus?.nodes, localTests, preferLocal])

  const activeNodeStatus = useMemo(() => {
    if (channelStatus?.activeNodeId) {
      const matched = mergedNodes.find((item) => item.nodeId === channelStatus.activeNodeId)
      if (matched) return matched
    }
    if (channelStatus?.activeTestStatus && channelStatus.activeTestStatus !== "untested") {
      return {
        nodeId: channelStatus.activeNodeId ?? "",
        nodeName: channelStatus.activeNodeName ?? "",
        latency: channelStatus.activeLatency ?? null,
        testStatus: channelStatus.activeTestStatus,
        testError: channelStatus.activeTestError ?? null,
      }
    }
    return null
  }, [channelStatus, mergedNodes])

  const testedNodes = useMemo(
    () => mergedNodes.filter((node) => node.testStatus && node.testStatus !== "untested"),
    [mergedNodes]
  )
  const showLatencyList =
    testedNodes.length > 0 &&
    (channel.strategy !== "manual" || mergedNodes.length > 1 || !channelStatus?.activeNodeName)
  const visibleTestedNodes = showAllLatencies ? testedNodes : testedNodes.slice(0, 6)

  return (
    <Card>
      <CardHeader className="p-4 pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <CardTitle className="truncate text-[14px]">{channel.name}</CardTitle>
              {!channel.enabled ? (
                <Badge variant="secondary">已停用</Badge>
              ) : channelStatus?.running ? (
                <Badge variant="success">运行中</Badge>
              ) : (
                <Badge variant="warning">未运行</Badge>
              )}
              <Badge variant="mono">
                {channel.accessMode === "gateway" ? "共享网关" : "独立端口"}
              </Badge>
              {channel.accessMode === "standalone" && (
                <Badge variant="outline">
                  {PROXY_CHANNEL_PROTOCOL_LABELS[channel.protocol]}
                </Badge>
              )}
              <Badge variant="outline">{PROXY_STRATEGY_LABELS[channel.strategy]}</Badge>
            </div>
            <CardDescription className="space-y-0.5 text-[12px]">
              <span className="block font-mono tabular-nums text-muted-foreground">
                {endpoint}
                {channel.username ? ` · 账号 ${channel.username}` : ""}
              </span>
              {channel.remark && <span className="block truncate">{channel.remark}</span>}
            </CardDescription>
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="复制代理地址" onClick={handleCopyAddress}>
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>复制代理地址</TooltipContent>
            </Tooltip>
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="编辑通道" onClick={() => onEdit(channel)}>
                  <Pencil className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>编辑通道</TooltipContent>
            </Tooltip>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="更多操作">
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => onEdit(channel)}>
                  <Pencil className="h-3.5 w-3.5" />
                  编辑通道
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void handleCopyAddress()}>
                  <Copy className="h-3.5 w-3.5" />
                  复制代理地址
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={busy !== null || !channelStatus?.running}
                  onSelect={() => void handleDisconnect()}
                >
                  <Unplug className="h-3.5 w-3.5" />
                  断开全部连接
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                  onSelect={() => onDelete(channel)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除通道
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </CardHeader>

      <CardContent className="space-y-3 px-4 pb-3 pt-0">
        {channelStatus?.lastError && (
          <p className="rounded-md bg-destructive-soft px-2.5 py-1.5 text-[11px] text-destructive">
            {channelStatus.lastError}
          </p>
        )}

        <div className="grid grid-cols-3 gap-2 rounded-md bg-muted/35 px-3 py-2">
          <div className="min-w-0">
            <span className="block text-[11px] text-muted-foreground">出口节点</span>
            <span className="mt-0.5 block font-mono text-[13px] font-medium tabular-nums text-foreground">
              {channelStatus?.nodeCount ?? 0}
            </span>
          </div>
          <div className="min-w-0">
            <span className="block text-[11px] text-muted-foreground">活跃连接</span>
            <span className="mt-0.5 block font-mono text-[13px] font-medium tabular-nums text-foreground">
              {channelStatus?.connections ?? 0}
            </span>
          </div>
          <div className="min-w-0">
            <span className="block text-[11px] text-muted-foreground">累计流量</span>
            <span className="mt-0.5 flex flex-wrap items-center gap-x-2 font-mono text-[11px] font-medium tabular-nums text-foreground">
              <span className="inline-flex items-center gap-0.5">
                <ArrowUp className="h-3 w-3 text-muted-foreground" />
                {formatBytes(channelStatus?.upload ?? 0)}
              </span>
              <span className="inline-flex items-center gap-0.5">
                <ArrowDown className="h-3 w-3 text-muted-foreground" />
                {formatBytes(channelStatus?.download ?? 0)}
              </span>
            </span>
          </div>
        </div>

        {channel.strategy === "manual" && mergedNodes.length > 0 ? (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-muted-foreground">当前出口</span>
              {activeNodeStatus &&
                renderLatencyBadge(
                  activeNodeStatus.testStatus,
                  activeNodeStatus.latency,
                  activeNodeStatus.testError
                )}
            </div>
            <Select
              value={channelStatus?.activeNodeId || undefined}
              disabled={busy !== null}
              onValueChange={(value) => {
                if (value) void handleSwitch(value)
              }}
            >
              <SelectTrigger className="h-8 text-xs">
                <SelectValue placeholder="选择出口节点" />
              </SelectTrigger>
              <SelectContent className="max-h-72">
                {mergedNodes.map((node) => (
                  <SelectItem key={node.nodeId} value={node.nodeId}>
                    <span className="flex items-center gap-2">
                      <span>{node.nodeName}</span>
                      {node.testStatus === "ok" && typeof node.latency === "number" ? (
                        <span
                          className={cn(
                            "font-mono text-[11px] tabular-nums",
                            getLatencyTone(node.latency) === "fast"
                              ? "text-success"
                              : "text-warning"
                          )}
                        >
                          {node.latency}ms
                        </span>
                      ) : node.testStatus === "failed" ? (
                        <span className="text-[11px] text-destructive">
                          {getShortErrorLabel(node.testError)}
                        </span>
                      ) : null}
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : (
          channelStatus?.activeNodeName && (
            <div className="flex items-center justify-between gap-2 rounded-md border bg-muted/20 px-2.5 py-1.5 text-[11px]">
              <span className="truncate text-muted-foreground">
                当前出口 <span className="font-medium text-foreground">{channelStatus.activeNodeName}</span>
              </span>
              {activeNodeStatus &&
                renderLatencyBadge(
                  activeNodeStatus.testStatus,
                  activeNodeStatus.latency,
                  activeNodeStatus.testError
                )}
            </div>
          )
        )}

        {showLatencyList && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-md bg-muted/40 px-2 py-1.5">
            {visibleTestedNodes.map((node) => (
              <span
                key={node.nodeId}
                className="inline-flex max-w-full items-center gap-1 rounded border border-border/60 bg-background/80 px-1.5 py-0.5 text-[11px]"
              >
                <span className="max-w-[140px] truncate text-foreground">{node.nodeName}</span>
                {renderLatencyBadge(node.testStatus, node.latency, node.testError)}
              </span>
            ))}
            {testedNodes.length > 6 && (
              <button
                type="button"
                className="text-[11px] text-primary hover:underline"
                onClick={() => setShowAllLatencies((prev) => !prev)}
              >
                {showAllLatencies ? "收起" : `展开全部（${testedNodes.length}）`}
              </button>
            )}
          </div>
        )}
      </CardContent>

      <Separator />

      <CardFooter className="flex-wrap items-center gap-1.5 px-4 py-2.5">
        <Button
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-[11px]"
          disabled={busy !== null || !channelStatus?.running}
          onClick={handleTest}
        >
          {busy === "test" ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          ) : (
            <RefreshCw className="mr-1 h-3 w-3" />
          )}
          真代理测速
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-[11px]"
          disabled={busy !== null || !channelStatus?.running}
          onClick={handleProbe}
        >
          {busy === "probe" ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          ) : (
            <PlugZap className="mr-1 h-3 w-3" />
          )}
          连通探测
        </Button>
        <Button
          variant="outline"
          size="sm"
          className="h-7 px-2.5 text-[11px]"
          disabled={busy !== null || !channelStatus?.running}
          onClick={handleIpLookup}
        >
          {busy === "ip" ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          ) : (
            <Globe2 className="mr-1 h-3 w-3" />
          )}
          出口 IP
        </Button>
        <Button
          variant="ghost"
          size="sm"
          className="ml-auto h-7 px-2 text-[11px] text-muted-foreground hover:text-foreground"
          disabled={busy !== null || !channelStatus?.running}
          onClick={handleDisconnect}
        >
          {busy === "disconnect" ? (
            <Loader2 className="mr-1 h-3 w-3 animate-spin" />
          ) : (
            <Unplug className="mr-1 h-3 w-3" />
          )}
          断开连接
        </Button>
      </CardFooter>
    </Card>
  )
}
