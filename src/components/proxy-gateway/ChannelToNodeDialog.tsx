"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { AlertTriangle, KeyRound, Loader2, Network, RefreshCw } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { showToast } from "@/components/ui/toast"
import {
  PROXY_CHANNEL_PROTOCOL_LABELS,
  type Group,
  type ProxyChannel,
  type ProxyGatewaySettings,
  type ProxyNode,
} from "@/lib/types"

const UNGROUPED_VALUE = "__ungrouped__"
const EXPORT_HOST_STORAGE_KEY = "proxy-gateway:node-export-host"
const WILDCARD_HOSTS = new Set(["0.0.0.0", "::", "[::]"])

type NodeProxyType = "socks5" | "http"

interface ChannelToNodeDialogProps {
  open: boolean
  channel: ProxyChannel | null
  gateway: ProxyGatewaySettings
  onOpenChange: (open: boolean) => void
}

function readCachedExportHost(): string {
  try {
    return (window.localStorage.getItem(EXPORT_HOST_STORAGE_KEY) ?? "").trim()
  } catch {
    return ""
  }
}

function writeCachedExportHost(host: string): void {
  try {
    window.localStorage.setItem(EXPORT_HOST_STORAGE_KEY, host)
  } catch {
    // 忽略隐私模式或存储受限错误
  }
}

function resolveInitialHost(rawHost: string): { host: string; isWildcard: boolean } {
  const trimmed = rawHost.trim()
  const isWildcard = !trimmed || WILDCARD_HOSTS.has(trimmed)
  if (!isWildcard) {
    return { host: trimmed, isWildcard: false }
  }

  const cached = typeof window !== "undefined" ? readCachedExportHost() : ""
  if (cached && !WILDCARD_HOSTS.has(cached)) {
    return { host: cached, isWildcard: true }
  }

  const browserHost = typeof window !== "undefined" ? window.location.hostname.trim() : ""
  if (browserHost && !WILDCARD_HOSTS.has(browserHost)) {
    return { host: browserHost, isWildcard: true }
  }

  return { host: "127.0.0.1", isWildcard: true }
}

async function readApiError(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown }
    return typeof data.error === "string" && data.error ? data.error : fallback
  } catch {
    return fallback
  }
}

export function ChannelToNodeDialog({
  open,
  channel,
  gateway,
  onOpenChange,
}: ChannelToNodeDialogProps) {
  const [name, setName] = useState("")
  const [nodeType, setNodeType] = useState<NodeProxyType>("socks5")
  const [server, setServer] = useState("")
  const [port, setPort] = useState("")
  const [groupId, setGroupId] = useState(UNGROUPED_VALUE)
  const [enableUdp, setEnableUdp] = useState(true)

  const [groups, setGroups] = useState<Group[]>([])
  const [existingNodeNames, setExistingNodeNames] = useState<Set<string>>(() => new Set())
  const [password, setPassword] = useState("")
  const [loadingPassword, setLoadingPassword] = useState(false)
  const [passwordError, setPasswordError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const passwordAbortRef = useRef<AbortController | null>(null)

  const effectiveProtocol = useMemo(() => {
    if (!channel) return "mixed"
    return channel.accessMode === "gateway" ? gateway.protocol : channel.protocol
  }, [channel, gateway.protocol])

  const rawListenHost = useMemo(() => {
    if (!channel) return ""
    return channel.accessMode === "gateway" ? gateway.listenAddress : channel.listenAddress
  }, [channel, gateway.listenAddress])

  const isSourceWildcard = useMemo(
    () => !rawListenHost.trim() || WILDCARD_HOSTS.has(rawListenHost.trim()),
    [rawListenHost]
  )

  const fetchChannelPassword = useCallback(async (targetId: string, signal?: AbortSignal) => {
    setLoadingPassword(true)
    setPasswordError(null)
    try {
      const res = await fetch(
        `/api/proxy-gateway/channels/${encodeURIComponent(targetId)}/password`,
        { signal }
      )
      if (!res.ok) {
        const message = await readApiError(res, `读取通道密码失败 (${res.status})`)
        if (!signal?.aborted) setPasswordError(message)
        return
      }
      const data = (await res.json()) as { password?: unknown }
      if (!signal?.aborted) {
        setPassword(typeof data.password === "string" ? data.password : "")
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return
      if (!signal?.aborted) {
        setPasswordError("网络错误，无法读取通道密码")
      }
    } finally {
      if (!signal?.aborted) {
        setLoadingPassword(false)
      }
    }
  }, [])

  useEffect(() => {
    passwordAbortRef.current?.abort()
    if (!open || !channel) return

    const protocol = channel.accessMode === "gateway" ? gateway.protocol : channel.protocol
    const listenHost =
      channel.accessMode === "gateway" ? gateway.listenAddress : channel.listenAddress
    const listenPort =
      channel.accessMode === "gateway" ? gateway.listenPort : channel.listenPort
    const initialHost = resolveInitialHost(listenHost)

    setName(channel.name)
    setNodeType(protocol === "http" ? "http" : "socks5")
    setServer(initialHost.host)
    setPort(listenPort ? String(listenPort) : "")
    setGroupId(UNGROUPED_VALUE)
    setEnableUdp(true)
    setPassword("")
    setPasswordError(null)
    setLoadingPassword(Boolean(channel.hasPassword))

    const controller = new AbortController()
    passwordAbortRef.current = controller

    void (async () => {
      try {
        const [groupsRes, nodesRes] = await Promise.all([
          fetch("/api/groups", { signal: controller.signal }),
          fetch("/api/nodes", { signal: controller.signal }),
        ])
        if (!controller.signal.aborted && groupsRes.ok) {
          const data = (await groupsRes.json()) as unknown
          if (Array.isArray(data)) setGroups(data as Group[])
        }
        if (!controller.signal.aborted && nodesRes.ok) {
          const data = (await nodesRes.json()) as unknown
          if (Array.isArray(data)) {
            setExistingNodeNames(new Set((data as ProxyNode[]).map((item) => item.name)))
          }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return
      }
    })()

    if (channel.hasPassword) {
      void fetchChannelPassword(channel.id, controller.signal)
    }

    return () => {
      controller.abort()
    }
  }, [open, channel, gateway, fetchChannelPassword])

  const handleRetryPassword = () => {
    if (!channel || loadingPassword) return
    passwordAbortRef.current?.abort()
    const controller = new AbortController()
    passwordAbortRef.current = controller
    void fetchChannelPassword(channel.id, controller.signal)
  }

  const trimmedName = name.trim()
  const isDuplicateName = Boolean(trimmedName && existingNodeNames.has(trimmedName))
  const isGroupLoopRisk = Boolean(
    channel && groupId !== UNGROUPED_VALUE && channel.groupIds.includes(groupId)
  )

  const handleSubmit = async () => {
    if (!channel || submitting) return

    if (!trimmedName) {
      showToast({ title: "请输入节点名称", variant: "destructive" })
      return
    }

    const trimmedServer = server.trim()
    if (!trimmedServer || /[\s/]/.test(trimmedServer)) {
      showToast({
        title: "服务器地址无效",
        description: "服务器地址不能为空，且不能包含空白或斜杠",
        variant: "destructive",
      })
      return
    }
    if (WILDCARD_HOSTS.has(trimmedServer)) {
      showToast({
        title: "不能使用通配地址作为节点地址",
        description: "请填写当前机器可被客户端访问的 IP 或域名（如 127.0.0.1 或局域网 IP）",
        variant: "destructive",
      })
      return
    }

    const trimmedPort = port.trim()
    const parsedPort = /^\d+$/.test(trimmedPort) ? Number(trimmedPort) : NaN
    if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
      showToast({
        title: "端口号无效",
        description: "端口号必须为 1-65535 的整数",
        variant: "destructive",
      })
      return
    }

    if (channel.hasPassword && (loadingPassword || passwordError)) {
      showToast({
        title: "通道密码未就绪",
        description: passwordError || "正在读取通道密码，请稍候重试",
        variant: "destructive",
      })
      return
    }

    const nodeConfig: Record<string, unknown> = {}
    const trimmedUsername = channel.username.trim()
    if (trimmedUsername) nodeConfig.username = trimmedUsername
    if (channel.hasPassword && password) nodeConfig.password = password
    if (nodeType === "socks5") nodeConfig.udp = enableUdp

    const targetGroupId = groupId === UNGROUPED_VALUE ? null : groupId
    const targetGroupName = targetGroupId
      ? groups.find((g) => g.id === targetGroupId)?.name || "目标分组"
      : "未分组"

    setSubmitting(true)
    try {
      const res = await fetch("/api/nodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName,
          type: nodeType,
          server: trimmedServer,
          port: parsedPort,
          config: nodeConfig,
          groupId: targetGroupId,
        }),
      })

      if (!res.ok) {
        const message = await readApiError(res, `添加节点失败 (${res.status})`)
        showToast({ title: "添加到节点管理失败", description: message, variant: "destructive" })
        return
      }

      if (isSourceWildcard) {
        writeCachedExportHost(trimmedServer)
      }

      onOpenChange(false)
      showToast({
        title: "已添加到节点管理",
        description: `节点「${trimmedName}」已存入${targetGroupName}`,
        variant: "success",
      })
    } catch (error) {
      console.error("添加代理通道为节点失败:", error)
      showToast({
        title: "添加到节点管理失败",
        description: "网络错误，请稍后重试",
        variant: "destructive",
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => !submitting && onOpenChange(nextOpen)}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Network className="h-4 w-4 text-primary" />
            添加到节点管理
          </DialogTitle>
          <DialogDescription>
            将代理通道「{channel?.name || ""}」保存为节点池中的代理节点，可直接拖入配置或作为上游使用。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3.5 py-1">
          <div className="space-y-1.5">
            <Label htmlFor="channel-node-name">节点名称</Label>
            <Input
              id="channel-node-name"
              value={name}
              disabled={submitting}
              placeholder="例如：内网代理通道"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleSubmit()
                }
              }}
            />
            {isDuplicateName && (
              <p className="flex items-center gap-1.5 text-[11px] text-amber-600 dark:text-amber-400">
                <AlertTriangle className="h-3 w-3 shrink-0" />
                节点管理中已存在同名节点，建议修改名称以便区分。
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="channel-node-type">节点协议</Label>
              <Select
                value={nodeType}
                disabled={submitting || effectiveProtocol !== "mixed"}
                onValueChange={(value) => setNodeType(value as NodeProxyType)}
              >
                <SelectTrigger id="channel-node-type">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="socks5">SOCKS5</SelectItem>
                  <SelectItem value="http">HTTP</SelectItem>
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">
                {effectiveProtocol === "mixed"
                  ? "混合端口支持 SOCKS5 与 HTTP"
                  : `由通道协议（${PROXY_CHANNEL_PROTOCOL_LABELS[effectiveProtocol]}）决定`}
              </p>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="channel-node-group">目标分组</Label>
              <Select value={groupId} disabled={submitting} onValueChange={setGroupId}>
                <SelectTrigger id="channel-node-group">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={UNGROUPED_VALUE}>未分组</SelectItem>
                  {groups.map((g) => (
                    <SelectItem key={g.id} value={g.id}>
                      {g.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          {isGroupLoopRisk && (
            <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-2.5 py-2 text-[11.5px] text-amber-700 dark:text-amber-300">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>该分组已被当前代理通道作为出口池引用，加入后请避免在通道内再选中自身造成回环。</span>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-[1fr_110px]">
            <div className="space-y-1.5">
              <Label htmlFor="channel-node-server">服务器地址</Label>
              <Input
                id="channel-node-server"
                className="font-mono text-[13px]"
                value={server}
                disabled={submitting}
                placeholder="127.0.0.1 或局域网 IP / 域名"
                onChange={(e) => setServer(e.target.value)}
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="channel-node-port">端口</Label>
              <Input
                id="channel-node-port"
                className="font-mono text-[13px] tabular-nums"
                value={port}
                disabled={submitting}
                placeholder="10808"
                onChange={(e) => setPort(e.target.value)}
              />
            </div>
          </div>

          {isSourceWildcard && (
            <p className="text-[11px] leading-relaxed text-muted-foreground">
              当前通道监听在通配地址（{rawListenHost || "0.0.0.0"}），请确认上方地址为目标设备可达的 IP 或域名。
            </p>
          )}

          {nodeType === "socks5" && (
            <label className="flex cursor-pointer select-none items-center gap-2 text-[12.5px] text-foreground">
              <Checkbox
                checked={enableUdp}
                disabled={submitting}
                onCheckedChange={(checked) => setEnableUdp(checked === true)}
              />
              启用 UDP 转发（udp: true）
            </label>
          )}

          <div className="rounded-md border border-border/70 bg-muted/30 px-3 py-2 text-[12px]">
            <div className="flex items-center gap-1.5 font-medium text-foreground">
              <KeyRound className="h-3.5 w-3.5 text-muted-foreground" />
              认证凭据
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11.5px] text-muted-foreground">
              <span>
                账号：
                <span className="font-mono text-foreground">{channel?.username || "无"}</span>
              </span>
              <span>
                密码：
                {!channel?.hasPassword ? (
                  <span className="text-foreground">无密码</span>
                ) : loadingPassword ? (
                  <span className="inline-flex items-center gap-1 text-foreground">
                    <Loader2 className="h-3 w-3 animate-spin" />
                    正在获取…
                  </span>
                ) : passwordError ? (
                  <span className="inline-flex items-center gap-1.5 text-destructive">
                    {passwordError}
                    <button
                      type="button"
                      className="inline-flex items-center gap-0.5 underline underline-offset-2 hover:text-foreground"
                      onClick={handleRetryPassword}
                    >
                      <RefreshCw className="h-2.5 w-2.5" />
                      重试
                    </button>
                  </span>
                ) : (
                  <span className="text-foreground">已自动携带通道密码</span>
                )}
              </span>
            </div>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button
            onClick={() => void handleSubmit()}
            disabled={
              submitting ||
              !channel ||
              (channel.hasPassword && (loadingPassword || Boolean(passwordError)))
            }
          >
            {submitting && <Loader2 className="animate-spin" />}
            添加到节点管理
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
