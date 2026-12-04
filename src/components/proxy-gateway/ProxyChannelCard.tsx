"use client"

import { useState } from "react"
import {
  Copy,
  Globe2,
  Loader2,
  Pencil,
  PlugZap,
  RefreshCw,
  Trash2,
  Unplug,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { showToast } from "@/components/ui/toast"
import { copyToClipboard } from "@/lib/utils"
import {
  PROXY_CHANNEL_PROTOCOL_LABELS,
  PROXY_STRATEGY_LABELS,
  type ProxyChannel,
  type ProxyChannelRuntimeStatus,
  type ProxyGatewaySettings,
} from "@/lib/types"

function formatBytes(bytes: number): string {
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

export function ProxyChannelCard({
  channel,
  status,
  gateway,
  onEdit,
  onDelete,
  onChanged,
}: ProxyChannelCardProps) {
  const [busy, setBusy] = useState<string | null>(null)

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

  const handleTest = () =>
    runAction(
      "test",
      () =>
        fetch(`/api/proxy-gateway/channels/${channel.id}/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "nodes" }),
        }),
      "真代理测速完成"
    )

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

  return (
    <Card>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <p className="truncate text-[14px] font-medium text-foreground">{channel.name}</p>
              <Badge variant="mono">
                {channel.accessMode === "gateway" ? "共享网关" : "独立端口"}
              </Badge>
              {channel.accessMode === "standalone" && (
                <Badge variant="outline">
                  {PROXY_CHANNEL_PROTOCOL_LABELS[channel.protocol]}
                </Badge>
              )}
              <Badge variant="outline">{PROXY_STRATEGY_LABELS[channel.strategy]}</Badge>
              {!channel.enabled && <Badge variant="secondary">已停用</Badge>}
              {channelStatus?.running ? (
                <Badge variant="success">运行中</Badge>
              ) : channel.enabled ? (
                <Badge variant="warning">未运行</Badge>
              ) : null}
            </div>
            <p className="mt-1.5 font-mono text-[12px] tabular-nums text-muted-foreground">
              {endpoint}
              {channel.username ? ` · 账号 ${channel.username}` : ""}
            </p>
            {channel.remark && (
              <p className="mt-1 text-[12px] text-muted-foreground">{channel.remark}</p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-1">
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  onClick={async () => {
                    const ok = await copyToClipboard(copyTarget(channel, gateway))
                    showToast({
                      title: ok ? "代理地址已复制" : "复制失败",
                      variant: ok ? "success" : "destructive",
                    })
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
              </TooltipTrigger>
              <TooltipContent>复制代理地址</TooltipContent>
            </Tooltip>
            <Button variant="ghost" size="icon-sm" onClick={() => onEdit(channel)}>
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button variant="ghost" size="icon-sm" onClick={() => onDelete(channel)}>
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        </div>

        {channelStatus?.lastError && (
          <p className="rounded-md bg-destructive-soft px-2 py-1.5 text-[11px] text-destructive">
            {channelStatus.lastError}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
          <span>节点 {channelStatus?.nodeCount ?? 0}</span>
          <span>连接 {channelStatus?.connections ?? 0}</span>
          <span>
            上行 {formatBytes(channelStatus?.upload ?? 0)} / 下行{" "}
            {formatBytes(channelStatus?.download ?? 0)}
          </span>
          {channelStatus?.activeNodeName && (
            <span className="truncate">当前出口 {channelStatus.activeNodeName}</span>
          )}
        </div>

        {channel.strategy === "manual" && (channelStatus?.nodes.length ?? 0) > 0 && (
          <select
            className="flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"
            value={channelStatus?.activeNodeId ?? ""}
            disabled={busy !== null}
            onChange={(e) => {
              if (e.target.value) handleSwitch(e.target.value)
            }}
          >
            <option value="">手动切换出口节点</option>
            {channelStatus?.nodes.map((node) => (
              <option key={node.nodeId} value={node.nodeId}>
                {node.nodeName}
              </option>
            ))}
          </select>
        )}

        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            variant="outline"
            size="sm"
            className="h-7 px-2 text-[11px]"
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
            className="h-7 px-2 text-[11px]"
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
            className="h-7 px-2 text-[11px]"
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
            variant="outline"
            size="sm"
            className="h-7 px-2 text-[11px]"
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
        </div>
      </CardContent>
    </Card>
  )
}
