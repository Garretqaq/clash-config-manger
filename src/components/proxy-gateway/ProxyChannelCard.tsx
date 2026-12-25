"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  CheckCircle2,
  Copy,
  Eye,
  EyeOff,
  Globe2,
  Loader2,
  MoreHorizontal,
  Network,
  Pencil,
  PlugZap,
  Power,
  RefreshCw,
  Trash2,
  Unplug,
  X,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Switch } from "@/components/ui/switch"
import {
  Card,
  CardContent,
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
  type ProxyEgressInfo,
  type ProxyGatewaySettings,
  type ProxyNodeTestState,
  type ProxyProbeResult,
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

export function formatSpeed(bytesPerSec: number): string {
  return `${formatBytes(bytesPerSec)}/s`
}

function resolveScheme(channel: ProxyChannel, gateway: ProxyGatewaySettings): "http" | "socks5" {
  const protocol = channel.accessMode === "gateway" ? gateway.protocol : channel.protocol
  return protocol === "http" ? "http" : "socks5"
}

function copyTarget(
  channel: ProxyChannel,
  gateway: ProxyGatewaySettings,
  password?: string
): string {
  const scheme = resolveScheme(channel, gateway)
  const host = channel.accessMode === "gateway" ? gateway.listenAddress : channel.listenAddress
  const port = channel.accessMode === "gateway" ? gateway.listenPort : channel.listenPort
  const authPrefix = channel.username
    ? password
      ? `${encodeURIComponent(channel.username)}:${encodeURIComponent(password)}@`
      : `${channel.username}@`
    : ""
  return `${scheme}://${authPrefix}${host}:${port ?? "-"}`
}

interface ProxyChannelCardProps {
  channel: ProxyChannel
  status?: ProxyChannelRuntimeStatus
  gateway: ProxyGatewaySettings
  canWrite?: boolean
  canExportNode?: boolean
  onEdit: (channel: ProxyChannel) => void
  onAddToNodes: (channel: ProxyChannel) => void
  onDelete: (channel: ProxyChannel) => void
  onChanged: () => void
}

interface LocalNodeTest {
  ok: boolean
  latency: number | null
  error: string | null
}

interface ProbeRecord extends ProxyProbeResult {
  checkedAt: string
  nodeName: string | null
}

interface EgressRecord extends ProxyEgressInfo {
  checkedAt: string
  nodeName: string | null
}

interface ActionNotice {
  tone: "success" | "destructive"
  title: string
  detail?: string
  at: string
}

interface RunActionOptions {
  successToast?: string
  silentErrorToast?: boolean
}

interface RunActionResult {
  ok: boolean
  data?: Record<string, unknown>
  error?: string
}

const BUSY_ACTION_LABELS: Record<string, string> = {
  test: "正在执行真代理测速...",
  probe: "正在连通探测...",
  ip: "正在查询出口 IP...",
  disconnect: "正在断开连接...",
}

function formatCheckedTime(): string {
  return new Date().toLocaleTimeString("zh-CN", { hour12: false })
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

function DismissButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-label={label}
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
      onClick={onClick}
    >
      <X className="h-3 w-3" />
    </button>
  )
}

interface ChannelDiagnosticPanelProps {
  busy: string | null
  probeRecord: ProbeRecord | null
  egressRecord: EgressRecord | null
  actionNotice: ActionNotice | null
  copiedIp: boolean
  activeNodeName: string | null
  onCopyIp: (ip: string) => void
  onDismissProbe: () => void
  onDismissEgress: () => void
  onDismissNotice: () => void
}

function ChannelDiagnosticPanel({
  busy,
  probeRecord,
  egressRecord,
  actionNotice,
  copiedIp,
  activeNodeName,
  onCopyIp,
  onDismissProbe,
  onDismissEgress,
  onDismissNotice,
}: ChannelDiagnosticPanelProps) {
  const busyLabel = busy ? BUSY_ACTION_LABELS[busy] : undefined
  const showEgress = Boolean(egressRecord && busy !== "ip")
  const showProbe = Boolean(probeRecord && busy !== "probe")
  const showNotice = Boolean(actionNotice && busy !== "test" && busy !== "disconnect")

  if (!busyLabel && !showEgress && !showProbe && !showNotice) {
    return null
  }

  const egressIp = egressRecord?.ip ?? null
  const egressMetaParts = egressRecord
    ? [egressRecord.country, egressRecord.city, egressRecord.isp].filter(Boolean)
    : []
  const egressStaleNode = Boolean(
    egressRecord?.nodeName && activeNodeName && egressRecord.nodeName !== activeNodeName
  )
  const probeStaleNode = Boolean(
    probeRecord?.nodeName && activeNodeName && probeRecord.nodeName !== activeNodeName
  )

  return (
    <div className="animate-fade-in divide-y divide-border/60 rounded-md border border-border/80 bg-muted/25 text-[12px]">
      {busyLabel && (
        <div className="flex items-center gap-2 px-2.5 py-2 text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
          <span>{busyLabel}</span>
        </div>
      )}

      {showEgress && egressRecord && (
        <div className="px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {egressRecord.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-destructive" />
            )}
            <span className="font-medium text-foreground">
              {egressRecord.ok ? "出口 IP" : "出口 IP 查询失败"}
            </span>
            {egressRecord.ok && (
              <>
                <span className="select-all font-mono font-semibold text-foreground">
                  {egressIp ?? "未知"}
                </span>
                {egressIp && (
                  <button
                    type="button"
                    className="inline-flex items-center gap-1 rounded border border-border/70 bg-background/80 px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                    onClick={() => onCopyIp(egressIp)}
                  >
                    {copiedIp ? (
                      <>
                        <Check className="h-2.5 w-2.5 text-success" />
                        <span className="text-success">已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy className="h-2.5 w-2.5" />
                        <span>复制</span>
                      </>
                    )}
                  </button>
                )}
                {renderLatencyBadge("ok", egressRecord.latency)}
              </>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                {egressRecord.checkedAt}
              </span>
              <DismissButton label="关闭出口 IP 结果" onClick={onDismissEgress} />
            </div>
          </div>
          {egressRecord.ok && (egressMetaParts.length > 0 || egressStaleNode) && (
            <p className="mt-1 pl-5 text-[11px] text-muted-foreground">
              {[
                egressMetaParts.join(" · "),
                egressStaleNode ? `（原出口：${egressRecord.nodeName}）` : "",
              ]
                .filter(Boolean)
                .join(" ")}
            </p>
          )}
          {!egressRecord.ok && (
            <p className="mt-1 break-all pl-5 text-[11px] text-destructive">
              {egressRecord.error || "无法获取出口 IP"}
            </p>
          )}
        </div>
      )}

      {showProbe && probeRecord && (
        <div className="px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {probeRecord.ok ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-destructive" />
            )}
            <span className="font-medium text-foreground">
              {probeRecord.ok ? "连通正常" : "探测失败"}
            </span>
            {probeRecord.ok && (
              <>
                {renderLatencyBadge("ok", probeRecord.latency)}
                {typeof probeRecord.status === "number" && probeRecord.status > 0 && (
                  <span className="rounded border border-border/60 bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                    HTTP {probeRecord.status}
                  </span>
                )}
                {probeStaleNode && (
                  <span className="text-[11px] text-muted-foreground">
                    （原出口：{probeRecord.nodeName}）
                  </span>
                )}
              </>
            )}
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                {probeRecord.checkedAt}
              </span>
              <DismissButton label="关闭连通探测结果" onClick={onDismissProbe} />
            </div>
          </div>
          {!probeRecord.ok && (
            <p className="mt-1 break-all pl-5 text-[11px] text-destructive">
              {probeRecord.error || "连接失败"}
            </p>
          )}
        </div>
      )}

      {showNotice && actionNotice && (
        <div className="px-2.5 py-2">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {actionNotice.tone === "success" ? (
              <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" />
            ) : (
              <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-destructive" />
            )}
            <span className="font-medium text-foreground">{actionNotice.title}</span>
            <div className="ml-auto flex shrink-0 items-center gap-1">
              <span className="font-mono text-[10px] tabular-nums text-muted-foreground">
                {actionNotice.at}
              </span>
              <DismissButton label="关闭操作提示" onClick={onDismissNotice} />
            </div>
          </div>
          {actionNotice.detail && (
            <p
              className={cn(
                "mt-1 break-all pl-5 text-[11px]",
                actionNotice.tone === "destructive" ? "text-destructive" : "text-muted-foreground"
              )}
            >
              {actionNotice.detail}
            </p>
          )}
        </div>
      )}
    </div>
  )
}

type CopyKey = "address" | "username" | "password" | "ip"

export function ProxyChannelCard({
  channel,
  status,
  gateway,
  canWrite = true,
  canExportNode = true,
  onEdit,
  onAddToNodes,
  onDelete,
  onChanged,
}: ProxyChannelCardProps) {
  const [busy, setBusy] = useState<string | null>(null)
  const [localTests, setLocalTests] = useState<Record<string, LocalNodeTest>>({})
  const [preferLocal, setPreferLocal] = useState(false)
  const [showAllLatencies, setShowAllLatencies] = useState(false)
  const [probeRecord, setProbeRecord] = useState<ProbeRecord | null>(null)
  const [egressRecord, setEgressRecord] = useState<EgressRecord | null>(null)
  const [actionNotice, setActionNotice] = useState<ActionNotice | null>(null)
  const [showPassword, setShowPassword] = useState(false)
  const [cachedPassword, setCachedPassword] = useState<string | null>(null)
  const [loadingPassword, setLoadingPassword] = useState(false)
  const [optimisticEnabled, setOptimisticEnabled] = useState<boolean | null>(null)
  const [copiedFlags, setCopiedFlags] = useState<Partial<Record<CopyKey, boolean>>>({})
  const copiedTimersRef = useRef<Partial<Record<CopyKey, ReturnType<typeof setTimeout>>>>({})

  const effectiveEnabled = optimisticEnabled ?? channel.enabled
  const copiedAddress = Boolean(copiedFlags.address)
  const copiedUsername = Boolean(copiedFlags.username)
  const copiedPassword = Boolean(copiedFlags.password)
  const copiedIp = Boolean(copiedFlags.ip)

  useEffect(() => {
    setPreferLocal(false)
  }, [status])

  useEffect(() => {
    setOptimisticEnabled(null)
  }, [channel.id, channel.enabled])

  useEffect(() => {
    setCachedPassword(null)
    setShowPassword(false)
    setLoadingPassword(false)
  }, [channel.id, channel.updatedAt, channel.hasPassword])

  useEffect(() => {
    const timers = copiedTimersRef.current
    return () => {
      Object.values(timers).forEach((timer) => {
        if (timer) clearTimeout(timer)
      })
    }
  }, [])

  const triggerCopiedFlag = (key: CopyKey) => {
    const timers = copiedTimersRef.current
    const prev = timers[key]
    if (prev) clearTimeout(prev)
    setCopiedFlags((current) => ({ ...current, [key]: true }))
    timers[key] = setTimeout(() => {
      setCopiedFlags((current) => ({ ...current, [key]: false }))
      delete timers[key]
    }, 1800)
  }

  const runAction = async (
    key: string,
    request: () => Promise<Response>,
    options?: RunActionOptions
  ): Promise<RunActionResult> => {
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
        if (!options?.silentErrorToast) {
          showToast({ title: message, variant: "destructive" })
        }
        return { ok: false, error: message }
      }
      if (options?.successToast) {
        showToast({ title: options.successToast, variant: "success" })
      }
      onChanged()
      const data = (await res.json()) as Record<string, unknown>
      return { ok: true, data }
    } catch {
      const message = "网络错误"
      if (!options?.silentErrorToast) {
        showToast({ title: message, variant: "destructive" })
      }
      return { ok: false, error: message }
    } finally {
      setBusy(null)
    }
  }

  const resolvedPassword = channel.password !== undefined ? channel.password : cachedPassword

  const ensurePassword = async (): Promise<string | null> => {
    if (resolvedPassword !== null) return resolvedPassword
    if (loadingPassword) return null
    setLoadingPassword(true)
    try {
      const res = await fetch(`/api/proxy-gateway/channels/${channel.id}/password`)
      if (!res.ok) {
        let message = "获取密码失败"
        try {
          const data = (await res.json()) as { error?: unknown }
          if (typeof data.error === "string" && data.error) message = data.error
        } catch {
          // 忽略
        }
        showToast({ title: message, variant: "destructive" })
        return null
      }
      const data = (await res.json()) as { password?: unknown }
      const pwd = typeof data.password === "string" ? data.password : ""
      setCachedPassword(pwd)
      return pwd
    } catch {
      showToast({ title: "网络错误，获取密码失败", variant: "destructive" })
      return null
    } finally {
      setLoadingPassword(false)
    }
  }

  const handleTogglePassword = async () => {
    if (showPassword) {
      setShowPassword(false)
      return
    }
    if (resolvedPassword !== null) {
      setShowPassword(true)
      return
    }
    const pwd = await ensurePassword()
    if (pwd !== null) {
      setShowPassword(true)
    }
  }

  const handleCopyAddress = async () => {
    if (channel.hasPassword) {
      const pwd = resolvedPassword !== null ? resolvedPassword : await ensurePassword()
      if (pwd === null) return
      const ok = await copyToClipboard(copyTarget(channel, gateway, pwd || undefined))
      if (ok) {
        triggerCopiedFlag("address")
        showToast({ title: "代理地址（含密码）已复制", variant: "success" })
      } else {
        setShowPassword(true)
        showToast({ title: "密码已展开，请再次点击复制" })
      }
      return
    }
    const ok = await copyToClipboard(copyTarget(channel, gateway))
    if (ok) {
      triggerCopiedFlag("address")
    }
    showToast({
      title: ok ? "代理地址已复制" : "复制失败",
      variant: ok ? "success" : "destructive",
    })
  }

  const handleCopyUsername = async () => {
    if (!channel.username) return
    const ok = await copyToClipboard(channel.username)
    if (ok) {
      triggerCopiedFlag("username")
    }
    showToast({
      title: ok ? "账号已复制" : "复制失败",
      variant: ok ? "success" : "destructive",
    })
  }

  const handleCopyPassword = async () => {
    const pwd = resolvedPassword !== null ? resolvedPassword : await ensurePassword()
    if (pwd === null) return
    const ok = await copyToClipboard(pwd)
    if (ok) {
      triggerCopiedFlag("password")
      showToast({ title: "密码已复制", variant: "success" })
    } else {
      // 浏览器收回剪贴板权限时，自动展开方便用户再次点击或手动复制
      setShowPassword(true)
      showToast({ title: "密码已展开，请再次点击复制" })
    }
  }

  const handleCopyIp = async (ip: string) => {
    const ok = await copyToClipboard(ip)
    if (ok) {
      triggerCopiedFlag("ip")
    } else {
      showToast({ title: "复制出口 IP 失败", variant: "destructive" })
    }
  }

  const handleTest = async () => {
    const result = await runAction(
      "test",
      () =>
        fetch(`/api/proxy-gateway/channels/${channel.id}/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "nodes" }),
        }),
      { silentErrorToast: true }
    )
    const checkedAt = formatCheckedTime()
    if (!result.ok || !result.data) {
      setActionNotice({
        tone: "destructive",
        title: "真代理测速失败",
        detail: result.error,
        at: checkedAt,
      })
      return
    }

    const results = Array.isArray(result.data.results)
      ? (result.data.results as Array<{
          nodeId: string
          nodeName?: string
          ok: boolean
          latency: number | null
          error: string | null
        }>)
      : []

    if (results.length === 0) {
      setActionNotice({
        tone: "destructive",
        title: "没有可测速的节点",
        at: checkedAt,
      })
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
        setActionNotice({
          tone: "success",
          title: `真代理测速完成 · ${item.latency}ms`,
          detail: name,
          at: checkedAt,
        })
      } else {
        setActionNotice({
          tone: "destructive",
          title: "真代理测速失败",
          detail: `${name}：${item.error || "测速超时或节点不可达"}`,
          at: checkedAt,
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
      setActionNotice({
        tone: "success",
        title: `真代理测速完成 · ${okResults.length}/${results.length} 可用`,
        detail: `最快 ${bestName} ${best.latency}ms${failCount > 0 ? `，${failCount} 个失败` : ""}`,
        at: checkedAt,
      })
    } else {
      setActionNotice({
        tone: "destructive",
        title: `真代理测速失败（0/${results.length} 可用）`,
        detail: results[0]?.error || "全部节点测速超时或不可达",
        at: checkedAt,
      })
    }
  }

  const handleProbe = async () => {
    const nodeName = channelStatus?.activeNodeName ?? null
    const result = await runAction(
      "probe",
      () =>
        fetch(`/api/proxy-gateway/channels/${channel.id}/test`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "probe" }),
        }),
      { silentErrorToast: true }
    )
    const checkedAt = formatCheckedTime()
    if (!result.ok || !result.data) {
      setProbeRecord({
        ok: false,
        latency: null,
        status: null,
        error: result.error ?? "探测失败",
        checkedAt,
        nodeName,
      })
      return
    }
    const probe = (result.data.probe ?? {}) as Partial<ProxyProbeResult>
    setProbeRecord({
      ok: Boolean(probe.ok),
      latency: typeof probe.latency === "number" ? probe.latency : null,
      status: typeof probe.status === "number" ? probe.status : null,
      error: typeof probe.error === "string" ? probe.error : null,
      checkedAt,
      nodeName,
    })
  }

  const handleIpLookup = async () => {
    const nodeName = channelStatus?.activeNodeName ?? null
    const result = await runAction(
      "ip",
      () => fetch(`/api/proxy-gateway/channels/${channel.id}/ip-lookup`, { method: "POST" }),
      { silentErrorToast: true }
    )
    const checkedAt = formatCheckedTime()
    if (!result.ok || !result.data) {
      setEgressRecord({
        ok: false,
        ip: null,
        country: null,
        city: null,
        isp: null,
        source: null,
        latency: null,
        status: null,
        error: result.error ?? "出口 IP 查询失败",
        checkedAt,
        nodeName,
      })
      return
    }
    const egress = (result.data.egress ?? {}) as Partial<ProxyEgressInfo>
    setEgressRecord({
      ok: Boolean(egress.ok),
      ip: egress.ip ?? null,
      country: egress.country ?? null,
      city: egress.city ?? null,
      isp: egress.isp ?? null,
      source: egress.source ?? null,
      latency: typeof egress.latency === "number" ? egress.latency : null,
      status: typeof egress.status === "number" ? egress.status : null,
      error: typeof egress.error === "string" ? egress.error : null,
      checkedAt,
      nodeName,
    })
  }

  const handleDisconnect = async () => {
    const result = await runAction(
      "disconnect",
      () => fetch(`/api/proxy-gateway/channels/${channel.id}/disconnect`, { method: "POST" }),
      { silentErrorToast: true }
    )
    const at = formatCheckedTime()
    if (result.ok) {
      setActionNotice({
        tone: "success",
        title: "已断开该通道的全部连接",
        at,
      })
    } else {
      setActionNotice({
        tone: "destructive",
        title: "断开连接失败",
        detail: result.error,
        at,
      })
    }
  }

  const handleSwitch = async (nodeId: string) => {
    const result = await runAction(
      "switch",
      () =>
        fetch(`/api/proxy-gateway/channels/${channel.id}/switch`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nodeId }),
        }),
      { successToast: "已切换出口节点" }
    )
    if (result.ok) {
      setProbeRecord(null)
      setEgressRecord(null)
      setActionNotice(null)
    }
  }

  const handleToggleEnabled = async (nextEnabled: boolean) => {
    if (busy !== null || nextEnabled === effectiveEnabled) return
    setOptimisticEnabled(nextEnabled)
    const result = await runAction(
      "toggle",
      () =>
        fetch(`/api/proxy-gateway/channels/${channel.id}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ enabled: nextEnabled }),
        }),
      {
        successToast: nextEnabled
          ? `已启用通道「${channel.name}」`
          : `已停用通道「${channel.name}」`,
      }
    )
    if (!result.ok) {
      setOptimisticEnabled(null)
    }
  }

  const scheme = resolveScheme(channel, gateway)
  const endpoint =
    channel.accessMode === "gateway"
      ? `${gateway.listenAddress}:${gateway.listenPort}`
      : `${channel.listenAddress}:${channel.listenPort ?? "-"}`
  const proxyUrl = `${scheme}://${endpoint}`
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
    <Card className="flex h-full flex-col overflow-hidden transition-colors hover:border-foreground/15">
      <CardHeader className="p-3.5 pb-2.5">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <CardTitle className="truncate text-[13.5px] font-semibold leading-5">
                {channel.name}
              </CardTitle>
              {!effectiveEnabled ? (
                <Badge variant="secondary" className="shrink-0">
                  已停用
                </Badge>
              ) : channelStatus?.running ? (
                <Badge variant="success" className="shrink-0">
                  <span className="h-1.5 w-1.5 rounded-full bg-current" />
                  运行中
                </Badge>
              ) : (
                <Badge variant="warning" className="shrink-0">
                  未运行
                </Badge>
              )}
            </div>

            <div className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
              <span className="shrink-0">
                {channel.accessMode === "gateway" ? "共享网关" : "独立端口"}
              </span>
              {channel.accessMode === "standalone" && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="shrink-0">{PROXY_CHANNEL_PROTOCOL_LABELS[channel.protocol]}</span>
                </>
              )}
              <span aria-hidden="true">·</span>
              <span className="shrink-0">{PROXY_STRATEGY_LABELS[channel.strategy]}</span>
              <span aria-hidden="true">·</span>
              <span className="min-w-0 truncate font-mono tabular-nums" title={proxyUrl}>
                {endpoint}
              </span>
            </div>

            {channel.remark && (
              <p className="mt-1 truncate text-[11px] text-muted-foreground/80">{channel.remark}</p>
            )}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            {canWrite && (
              <>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex items-center">
                      <Switch
                        size="sm"
                        checked={effectiveEnabled}
                        disabled={busy !== null}
                        onCheckedChange={(checked) => void handleToggleEnabled(checked)}
                        aria-label={effectiveEnabled ? "停用通道" : "启用通道"}
                      />
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>
                    {effectiveEnabled ? "点击停用通道" : "点击启用通道"}
                  </TooltipContent>
                </Tooltip>
                <span className="mx-1 h-3.5 w-px bg-border/70" aria-hidden="true" />
              </>
            )}
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="h-6 w-6"
                  aria-label="复制代理地址"
                  onClick={handleCopyAddress}
                >
                  {copiedAddress ? (
                    <Check className="h-3.5 w-3.5 text-success" />
                  ) : (
                    <Copy className="h-3.5 w-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent>
                {copiedAddress
                  ? "已复制"
                  : channel.hasPassword
                    ? "复制代理地址（含密码）"
                    : "复制代理地址"}
              </TooltipContent>
            </Tooltip>
            {canExportNode && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="h-6 w-6"
                    aria-label="添加到节点管理"
                    onClick={() => onAddToNodes(channel)}
                  >
                    <Network className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>添加到节点管理</TooltipContent>
              </Tooltip>
            )}
            {canWrite && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    className="h-6 w-6"
                    aria-label="编辑通道"
                    onClick={() => onEdit(channel)}
                  >
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                </TooltipTrigger>
                <TooltipContent>编辑通道</TooltipContent>
              </Tooltip>
            )}
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="h-6 w-6" aria-label="更多操作">
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {canWrite && (
                  <>
                    <DropdownMenuItem
                      disabled={busy !== null}
                      onSelect={() => void handleToggleEnabled(!effectiveEnabled)}
                    >
                      <Power className="h-3.5 w-3.5" />
                      {effectiveEnabled ? "停用通道" : "启用通道"}
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => onEdit(channel)}>
                      <Pencil className="h-3.5 w-3.5" />
                      编辑通道
                    </DropdownMenuItem>
                  </>
                )}
                {canExportNode && (
                  <DropdownMenuItem onSelect={() => onAddToNodes(channel)}>
                    <Network className="h-3.5 w-3.5" />
                    添加到节点管理
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => void handleCopyAddress()}>
                  <Copy className="h-3.5 w-3.5" />
                  {channel.hasPassword ? "复制代理地址（含密码）" : "复制代理地址"}
                </DropdownMenuItem>
                {channel.hasPassword && (
                  <DropdownMenuItem onSelect={() => void handleCopyPassword()}>
                    <Copy className="h-3.5 w-3.5" />
                    复制代理密码
                  </DropdownMenuItem>
                )}
                {canWrite && (
                  <>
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
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </CardHeader>

      <CardContent
        className={cn(
          "flex flex-1 flex-col gap-2.5 px-3.5 pb-3 pt-0 transition-opacity",
          !effectiveEnabled && "opacity-75"
        )}
      >
        {channelStatus?.lastError && (
          <p className="rounded-md bg-destructive-soft px-2.5 py-1.5 text-[11px] text-destructive">
            {channelStatus.lastError}
          </p>
        )}

        <div className="rounded-md border border-border/60 bg-muted/25 px-2.5 py-1.5 text-[11.5px]">
          {channel.username || channel.hasPassword ? (
            <div>
              <div className="flex min-w-0 items-center gap-2">
                <span className="w-7 shrink-0 text-[11px] text-muted-foreground">账号</span>
                <span className="min-w-0 flex-1 select-all truncate font-mono text-foreground">
                  {channel.username || "—"}
                </span>
                {channel.username && (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type="button"
                        aria-label="复制代理账号"
                        className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                        onClick={() => void handleCopyUsername()}
                      >
                        {copiedUsername ? (
                          <Check className="h-3 w-3 text-success" />
                        ) : (
                          <Copy className="h-3 w-3" />
                        )}
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>{copiedUsername ? "已复制账号" : "复制代理账号"}</TooltipContent>
                  </Tooltip>
                )}
              </div>

              <div className="mt-1.5 flex min-w-0 items-center gap-1.5 border-t border-border/50 pt-1.5">
                <span className="w-7 shrink-0 text-[11px] text-muted-foreground">密码</span>
                {channel.hasPassword ? (
                  <>
                    <span
                      className={cn(
                        "min-w-0 flex-1 truncate font-mono",
                        showPassword
                          ? "select-all text-foreground"
                          : "tracking-[0.16em] text-muted-foreground"
                      )}
                    >
                      {showPassword ? resolvedPassword ?? "" : "••••••••"}
                    </span>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label={showPassword ? "隐藏密码" : "查看密码"}
                          disabled={loadingPassword}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                          onClick={() => void handleTogglePassword()}
                        >
                          {loadingPassword ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : showPassword ? (
                            <EyeOff className="h-3 w-3" />
                          ) : (
                            <Eye className="h-3 w-3" />
                          )}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>{showPassword ? "隐藏密码" : "查看密码"}</TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          aria-label="复制代理密码"
                          disabled={loadingPassword}
                          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                          onClick={() => void handleCopyPassword()}
                        >
                          {copiedPassword ? (
                            <Check className="h-3 w-3 text-success" />
                          ) : (
                            <Copy className="h-3 w-3" />
                          )}
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>{copiedPassword ? "已复制密码" : "复制代理密码"}</TooltipContent>
                    </Tooltip>
                  </>
                ) : (
                  <span className="text-[11px] text-muted-foreground">未设置</span>
                )}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <span className="w-7 shrink-0 text-[11px] text-muted-foreground">认证</span>
              <span className="text-[11px] text-muted-foreground">无认证（免密访问）</span>
            </div>
          )}
        </div>

        <div className="space-y-1 rounded-md border border-border/60 bg-muted/20 px-2.5 py-1.5 text-[11px] text-muted-foreground">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
            <div className="flex items-center gap-3">
              <span>
                节点{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {channelStatus?.nodeCount ?? 0}
                </span>
              </span>
              <span>
                连接{" "}
                <span className="font-mono font-semibold tabular-nums text-foreground">
                  {channelStatus?.connections ?? 0}
                </span>
              </span>
            </div>
            <div
              className="flex items-center gap-2 font-mono tabular-nums text-foreground"
              title="本次运行累计流量"
            >
              <span className="inline-flex items-center gap-0.5">
                <ArrowUp className="h-3 w-3 text-muted-foreground" />
                {formatBytes(channelStatus?.upload ?? 0)}
              </span>
              <span className="inline-flex items-center gap-0.5">
                <ArrowDown className="h-3 w-3 text-muted-foreground" />
                {formatBytes(channelStatus?.download ?? 0)}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 border-t border-border/50 pt-1">
            <span>实时速率</span>
            <div className="flex items-center gap-2 font-mono tabular-nums">
              <span
                className={cn(
                  "inline-flex items-center gap-0.5",
                  (channelStatus?.uploadSpeed ?? 0) > 0 ? "text-foreground" : "text-muted-foreground"
                )}
              >
                <ArrowUp className="h-3 w-3 text-muted-foreground" />
                {formatSpeed(channelStatus?.uploadSpeed ?? 0)}
              </span>
              <span
                className={cn(
                  "inline-flex items-center gap-0.5",
                  (channelStatus?.downloadSpeed ?? 0) > 0
                    ? "text-foreground"
                    : "text-muted-foreground"
                )}
              >
                <ArrowDown className="h-3 w-3 text-muted-foreground" />
                {formatSpeed(channelStatus?.downloadSpeed ?? 0)}
              </span>
            </div>
          </div>
        </div>

        {(channel.strategy === "manual" && mergedNodes.length > 0) || channelStatus?.activeNodeName ? (
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <span className="text-muted-foreground">当前出口</span>
              {activeNodeStatus &&
                renderLatencyBadge(
                  activeNodeStatus.testStatus,
                  activeNodeStatus.latency,
                  activeNodeStatus.testError
                )}
            </div>
            {canWrite && channel.strategy === "manual" && mergedNodes.length > 0 ? (
              <Select
                value={channelStatus?.activeNodeId || undefined}
                disabled={busy !== null}
                onValueChange={(value) => {
                  if (value) void handleSwitch(value)
                }}
              >
                <SelectTrigger className="h-7 bg-background text-[12px]">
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
            ) : (
              channelStatus?.activeNodeName && (
                <div className="flex h-7 items-center gap-1.5 rounded-md border border-border/70 bg-background px-2 text-[12px]">
                  <span
                    className={cn(
                      "h-1.5 w-1.5 shrink-0 rounded-full",
                      channelStatus.running ? "bg-[hsl(var(--success))]" : "bg-muted-foreground/50"
                    )}
                  />
                  <span className="truncate font-medium text-foreground">
                    {channelStatus.activeNodeName}
                  </span>
                </div>
              )
            )}
          </div>
        ) : null}

        {showLatencyList && (
          <div className="flex flex-wrap items-center gap-1">
            {visibleTestedNodes.map((node) => {
              const isActive = Boolean(
                channelStatus?.activeNodeId && node.nodeId === channelStatus.activeNodeId
              )
              return (
                <span
                  key={node.nodeId}
                  className={cn(
                    "inline-flex max-w-full items-center gap-1 rounded border px-1.5 py-0.5 text-[11px]",
                    isActive
                      ? "border-primary/35 bg-primary/5"
                      : "border-border/70 bg-muted/25"
                  )}
                >
                  <span className="max-w-[120px] truncate text-foreground">{node.nodeName}</span>
                  {renderLatencyBadge(node.testStatus, node.latency, node.testError)}
                </span>
              )
            })}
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

        <ChannelDiagnosticPanel
          busy={busy}
          probeRecord={probeRecord}
          egressRecord={egressRecord}
          actionNotice={actionNotice}
          copiedIp={copiedIp}
          activeNodeName={channelStatus?.activeNodeName ?? null}
          onCopyIp={handleCopyIp}
          onDismissProbe={() => setProbeRecord(null)}
          onDismissEgress={() => setEgressRecord(null)}
          onDismissNotice={() => setActionNotice(null)}
        />
      </CardContent>

      {canWrite && (
        <CardFooter
          className={cn(
            "mt-auto flex flex-wrap items-center gap-1 border-t border-border/70 bg-muted/20 px-3 py-2 transition-opacity",
            !effectiveEnabled && "opacity-75"
          )}
        >
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-7 bg-background px-2 text-[11px]"
              disabled={busy !== null || !channelStatus?.running}
              onClick={handleTest}
            >
              {busy === "test" ? (
                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
              ) : (
                <RefreshCw className="mr-1 h-3 w-3" />
              )}
              测速
            </Button>
          </TooltipTrigger>
          <TooltipContent>真代理测速</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-7 bg-background px-2 text-[11px]"
              disabled={busy !== null || !channelStatus?.running}
              onClick={handleProbe}
            >
              {busy === "probe" ? (
                <Loader2 className="mr-1 h-3 w-3 animate-spin" />
              ) : (
                <PlugZap className="mr-1 h-3 w-3" />
              )}
              探测
            </Button>
          </TooltipTrigger>
          <TooltipContent>连通探测</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="outline"
              size="sm"
              className="h-7 bg-background px-2 text-[11px]"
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
          </TooltipTrigger>
          <TooltipContent>查询出口 IP</TooltipContent>
        </Tooltip>

        <Tooltip>
          <TooltipTrigger asChild>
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
              断开
            </Button>
          </TooltipTrigger>
          <TooltipContent>断开该通道全部连接</TooltipContent>
        </Tooltip>
      </CardFooter>
      )}
    </Card>
  )
}
