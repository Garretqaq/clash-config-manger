"use client"

import { useEffect, useMemo, useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { useAuth } from "@/contexts/AuthContext"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export type FetchProxyMode = "direct" | "node" | "manual" | "channel"

export interface FetchProxyValue {
  mode: FetchProxyMode
  nodeId: string
  nodeName?: string
  nodeType?: string
  nodeServer?: string
  /** channel 模式：代理网关通道 */
  channelId: string
  channelName?: string
  /** manual 模式：直接填写的 http / socks5 代理 */
  type: "http" | "socks5"
  host: string
  port: string
  username: string
  password: string
  hasPassword?: boolean
}

export interface ProxyNodeOption {
  id: string
  name: string
  type: string
  server: string
  port: number
}

export interface ProxyChannelOption {
  id: string
  name: string
  enabled: boolean
  accessMode: "gateway" | "standalone"
  listenPort: number | null
}

/** Node.js 可直接建隧道的协议；其余支持协议自动经内置 Mihomo 回环转发 */
const DIRECT_NODE_TYPES = new Set(["http", "socks5"])
/** Mihomo 内核不支持的节点协议 */
const UNSUPPORTED_NODE_TYPES = new Set(["gost-relay"])

export const EMPTY_FETCH_PROXY: FetchProxyValue = {
  mode: "direct",
  nodeId: "",
  channelId: "",
  type: "http",
  host: "",
  port: "7890",
  username: "",
  password: "",
}

/** 服务器返回的配置 → 表单值 */
export function toFetchProxyValue(raw: unknown): FetchProxyValue {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_FETCH_PROXY }
  const data = raw as Record<string, unknown>

  if (data.mode === "manual") {
    return {
      ...EMPTY_FETCH_PROXY,
      mode: "manual",
      type: data.type === "socks5" ? "socks5" : "http",
      host: typeof data.host === "string" ? data.host : "",
      port: String(data.port ?? EMPTY_FETCH_PROXY.port),
      username: typeof data.username === "string" ? data.username : "",
      hasPassword: Boolean(data.hasPassword),
    }
  }

  if (data.mode === "channel") {
    const channelId = typeof data.channelId === "string" ? data.channelId : ""
    if (!channelId) return { ...EMPTY_FETCH_PROXY }
    return {
      ...EMPTY_FETCH_PROXY,
      mode: "channel",
      channelId,
      channelName: typeof data.channelName === "string" ? data.channelName : "",
    }
  }

  const nodeId = typeof data.nodeId === "string" ? data.nodeId : ""
  if (data.mode !== "node" || !nodeId) return { ...EMPTY_FETCH_PROXY }
  return {
    ...EMPTY_FETCH_PROXY,
    mode: "node",
    nodeId,
    nodeName: typeof data.nodeName === "string" ? data.nodeName : "",
    nodeType: typeof data.nodeType === "string" ? data.nodeType : "",
    nodeServer: typeof data.nodeServer === "string" ? data.nodeServer : "",
  }
}

/** 表单值 → 提交给接口的结构 */
export function toFetchProxyPayload(value: FetchProxyValue) {
  if (value.mode === "node") return { mode: "node" as const, nodeId: value.nodeId }
  if (value.mode === "channel") {
    return { mode: "channel" as const, channelId: value.channelId }
  }
  if (value.mode === "manual") {
    return {
      mode: "manual" as const,
      type: value.type,
      host: value.host.trim(),
      port: Number(value.port),
      username: value.username.trim(),
      ...(value.password ? { password: value.password } : {}),
    }
  }
  return { mode: "direct" as const }
}

interface FetchProxyFieldsProps {
  value: FetchProxyValue
  onChange: (value: FetchProxyValue) => void
  idPrefix: string
  description?: string
  helperText?: string
}

/**
 * 拉取代理表单：直连（默认）、节点管理 http/socks5 节点、代理网关通道或手动代理
 * @author sgz
 * @since 2026-12-03
 */
export function FetchProxyFields({
  value,
  onChange,
  idPrefix,
  description = "仅服务端拉取该订阅时生效",
  helperText = "机场按来源 ASN 封禁机房 IP 时，用节点或代理网关通道换个出口；固定代理可手填地址",
}: FetchProxyFieldsProps) {
  const { canRead } = useAuth()
  const canReadNodes = canRead("nodes")
  const canReadGateway = canRead("proxy-gateway")
  const [nodes, setNodes] = useState<ProxyNodeOption[]>([])
  const [channels, setChannels] = useState<ProxyChannelOption[]>([])
  const [nodeQuery, setNodeQuery] = useState("")
  const [nodesLoaded, setNodesLoaded] = useState(false)

  useEffect(() => {
    if (!canReadNodes && !canReadGateway) {
      return
    }
    let cancelled = false
    if (canReadNodes) {
      fetch("/api/nodes")
        .then(async (res) => {
          if (!res.ok) throw new Error("获取节点失败")
          const data = await res.json()
          if (cancelled || !Array.isArray(data)) return
          setNodes(
            (data as ProxyNodeOption[]).filter((node) => !UNSUPPORTED_NODE_TYPES.has(node.type))
          )
        })
        .catch((error) => {
          if (!cancelled) console.error("获取可作为代理的节点失败:", error)
        })
        .finally(() => {
          if (!cancelled) setNodesLoaded(true)
        })
    }

    if (canReadGateway) {
      fetch("/api/proxy-gateway/channels")
        .then(async (res) => {
          if (!res.ok) throw new Error("获取代理通道失败")
          const data = await res.json()
          if (cancelled || !data || !Array.isArray(data.channels)) return
          setChannels(
            (data.channels as ProxyChannelOption[]).filter((channel) => channel.enabled)
          )
        })
        .catch((error) => {
          if (!cancelled) console.error("获取代理网关通道失败:", error)
        })
    }

    return () => {
      cancelled = true
    }
  }, [canReadNodes, canReadGateway])

  const loading = canReadNodes && !nodesLoaded
  const visibleNodes = useMemo(() => (canReadNodes ? nodes : []), [canReadNodes, nodes])
  const visibleChannels = useMemo(
    () => (canReadGateway ? channels : []),
    [canReadGateway, channels]
  )

  const selected = useMemo(
    () => visibleNodes.find((node) => node.id === value.nodeId),
    [visibleNodes, value.nodeId]
  )
  const filteredNodes = useMemo(() => {
    const q = nodeQuery.trim().toLowerCase()
    if (!q) return visibleNodes
    return visibleNodes.filter((node) => {
      if (node.id === value.nodeId) return true
      const hay = `${node.name} ${node.type} ${node.server}:${node.port}`.toLowerCase()
      return hay.includes(q)
    })
  }, [visibleNodes, nodeQuery, value.nodeId])
  const selectedNodeType = selected?.type ?? value.nodeType ?? ""
  const usesInternalMihomo = Boolean(selectedNodeType && !DIRECT_NODE_TYPES.has(selectedNodeType))
  const selectedChannel = useMemo(
    () => visibleChannels.find((channel) => channel.id === value.channelId),
    [visibleChannels, value.channelId]
  )

  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-[12px]">拉取代理</Label>
        <span className="text-[11px] text-muted-foreground">{description}</span>
      </div>

      <Select
        value={value.mode}
        onValueChange={(mode) => {
          const next: FetchProxyValue = { ...EMPTY_FETCH_PROXY, mode: mode as FetchProxyMode }
          if (next.mode === "node") {
            next.nodeId = value.nodeId
            next.nodeName = value.nodeName
            next.nodeType = value.nodeType
            next.nodeServer = value.nodeServer
          } else if (next.mode === "channel") {
            next.channelId = value.channelId
            next.channelName = value.channelName
          } else if (next.mode === "manual") {
            next.type = value.type
            next.host = value.host
            next.port = value.port
            next.username = value.username
            next.password = value.password
            next.hasPassword = value.hasPassword
          }
          onChange(next)
        }}
      >
        <SelectTrigger className="h-8 text-[12px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="direct">直连（默认）</SelectItem>
          <SelectItem value="node" disabled={!canReadNodes}>
            使用节点管理中的节点{!canReadNodes ? "（需节点管理只读权限）" : ""}
          </SelectItem>
          <SelectItem value="channel" disabled={!canReadGateway}>
            使用代理网关通道{!canReadGateway ? "（需代理网关只读权限）" : ""}
          </SelectItem>
          <SelectItem value="manual">手动填写代理地址</SelectItem>
        </SelectContent>
      </Select>

      {value.mode === "node" && (
        <div className="space-y-1.5">
          {!canReadNodes ? (
            <p className="text-[11px] text-muted-foreground">
              当前账号无「节点管理」只读权限，无法拉取节点列表。请联系管理员授权或改用直连/手动代理。
            </p>
          ) : visibleNodes.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {loading
                ? "正在读取节点…"
                : "节点管理里暂无可用节点，请先在节点管理中添加或同步节点"}
            </p>
          ) : (
            <>
              <Label htmlFor={`${idPrefix}-proxy-node`} className="text-[12px]">
                代理节点
              </Label>
              {visibleNodes.length > 8 && (
                <Input
                  className="h-8 text-[12px]"
                  placeholder="搜索节点名、协议或地址…"
                  value={nodeQuery}
                  onChange={(e) => setNodeQuery(e.target.value)}
                />
              )}
              <Select
                value={value.nodeId}
                onValueChange={(nodeId) => {
                  const node = visibleNodes.find((item) => item.id === nodeId)
                  onChange({
                    ...EMPTY_FETCH_PROXY,
                    mode: "node",
                    nodeId,
                    nodeName: node?.name ?? "",
                    nodeType: node?.type ?? "",
                    nodeServer: node ? `${node.server}:${node.port}` : "",
                  })
                }}
              >
                <SelectTrigger id={`${idPrefix}-proxy-node`} className="h-8 text-[12px]">
                  <SelectValue placeholder="选择节点" />
                </SelectTrigger>
                <SelectContent>
                  {filteredNodes.map((node) => (
                    <SelectItem key={node.id} value={node.id}>
                      {node.name}（{node.type} · {node.server}:{node.port}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {usesInternalMihomo && (
                <p className="text-[11px] text-muted-foreground">
                  非 HTTP/SOCKS5 协议将自动通过内置 Mihomo 在本机回环转发，无需手动建代理通道
                </p>
              )}
              {value.nodeId && !selected && value.nodeName ? (
                <p className="text-[11px] text-muted-foreground">
                  当前节点：{value.nodeName}（{value.nodeType} {value.nodeServer}）
                </p>
              ) : null}
            </>
          )}
        </div>
      )}

      {value.mode === "channel" && (
        <div className="space-y-1.5">
          {!canReadGateway ? (
            <p className="text-[11px] text-muted-foreground">
              当前账号无「代理网关」只读权限，无法拉取代理通道列表。请联系管理员授权或改用直连/手动代理。
            </p>
          ) : visibleChannels.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              暂无已启用的代理通道，请先在「代理网关」中创建并启用一个通道
            </p>
          ) : (
            <>
              <Label htmlFor={`${idPrefix}-proxy-channel`} className="text-[12px]">
                代理网关通道
              </Label>
              <Select
                value={value.channelId}
                onValueChange={(channelId) => {
                  const channel = visibleChannels.find((item) => item.id === channelId)
                  onChange({
                    ...EMPTY_FETCH_PROXY,
                    mode: "channel",
                    channelId,
                    channelName: channel?.name ?? "",
                  })
                }}
              >
                <SelectTrigger id={`${idPrefix}-proxy-channel`} className="h-8 text-[12px]">
                  <SelectValue placeholder="选择通道" />
                </SelectTrigger>
                <SelectContent>
                  {visibleChannels.map((channel) => (
                    <SelectItem key={channel.id} value={channel.id}>
                      {channel.name}
                      {channel.accessMode === "standalone" && channel.listenPort
                        ? `（独立端口 ${channel.listenPort}）`
                        : "（共享网关）"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {value.channelId && !selectedChannel ? (
                <p className="text-[11px] text-muted-foreground">
                  {value.channelName
                    ? `当前通道：${value.channelName}（已停用）`
                    : "当前所选通道已不存在，请重新选择"}
                </p>
              ) : null}
            </>
          )}
        </div>
      )}

      {value.mode === "manual" && (
        <div className="space-y-2">
          <div className="grid grid-cols-[110px_1fr] gap-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-manual-type`} className="text-[12px]">
                类型
              </Label>
              <Select
                value={value.type}
                onValueChange={(type) => onChange({ ...value, type: type as "http" | "socks5" })}
              >
                <SelectTrigger id={`${idPrefix}-manual-type`} className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="http">HTTP</SelectItem>
                  <SelectItem value="socks5">SOCKS5</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-manual-host`} className="text-[12px]">
                主机与端口
              </Label>
              <div className="flex gap-2">
                <Input
                  id={`${idPrefix}-manual-host`}
                  className="h-8 text-[12px]"
                  placeholder="172.17.0.1"
                  value={value.host}
                  onChange={(e) => onChange({ ...value, host: e.target.value })}
                />
                <Input
                  className="h-8 w-24 text-[12px]"
                  placeholder="7890"
                  value={value.port}
                  onChange={(e) => onChange({ ...value, port: e.target.value })}
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label className="text-[12px]">用户名（可选）</Label>
              <Input
                className="h-8 text-[12px]"
                placeholder="留空表示无认证"
                value={value.username}
                onChange={(e) => onChange({ ...value, username: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[12px]">密码（可选）</Label>
              <Input
                type="password"
                className="h-8 text-[12px]"
                placeholder={value.hasPassword ? "已保存，留空不修改" : "留空表示无认证"}
                value={value.password}
                onChange={(e) => onChange({ ...value, password: e.target.value })}
              />
            </div>
          </div>
          <p className="text-[11px] text-muted-foreground">
            容器部署时宿主机上的代理填 172.17.0.1（或 host.docker.internal），填 127.0.0.1 指的是容器自己
          </p>
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">{helperText}</p>
    </div>
  )
}
