"use client"

import { useEffect, useMemo, useState } from "react"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export type FetchProxyMode = "direct" | "node"

export interface FetchProxyValue {
  mode: FetchProxyMode
  nodeId: string
  nodeName?: string
  nodeType?: string
  nodeServer?: string
}

export interface ProxyNodeOption {
  id: string
  name: string
  type: string
  server: string
  port: number
}

/** 能直接当代理出口的节点协议 */
const SUPPORTED_NODE_TYPES = new Set(["http", "socks5"])

export const EMPTY_FETCH_PROXY: FetchProxyValue = { mode: "direct", nodeId: "" }

/** 服务器返回的配置 → 表单值 */
export function toFetchProxyValue(raw: unknown): FetchProxyValue {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_FETCH_PROXY }
  const data = raw as Record<string, unknown>
  const nodeId = typeof data.nodeId === "string" ? data.nodeId : ""
  if (data.mode !== "node" || !nodeId) return { ...EMPTY_FETCH_PROXY }
  return {
    mode: "node",
    nodeId,
    nodeName: typeof data.nodeName === "string" ? data.nodeName : "",
    nodeType: typeof data.nodeType === "string" ? data.nodeType : "",
    nodeServer: typeof data.nodeServer === "string" ? data.nodeServer : "",
  }
}

/** 表单值 → 提交给接口的结构 */
export function toFetchProxyPayload(value: FetchProxyValue) {
  return value.mode === "node" ? { mode: "node" as const, nodeId: value.nodeId } : { mode: "direct" as const }
}

interface FetchProxyFieldsProps {
  value: FetchProxyValue
  onChange: (value: FetchProxyValue) => void
  idPrefix: string
}

/**
 * 订阅级拉取代理表单：直连（默认）或使用节点管理里的 http / socks5 节点
 * @author sgz
 * @since 2026-12-03
 */
export function FetchProxyFields({ value, onChange, idPrefix }: FetchProxyFieldsProps) {
  const [nodes, setNodes] = useState<ProxyNodeOption[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    fetch("/api/nodes")
      .then(async (res) => {
        if (!res.ok) throw new Error("获取节点失败")
        const data = await res.json()
        if (cancelled || !Array.isArray(data)) return
        setNodes(
          (data as ProxyNodeOption[]).filter((node) => SUPPORTED_NODE_TYPES.has(node.type))
        )
      })
      .catch((error) => {
        if (!cancelled) console.error("获取可作为代理的节点失败:", error)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [])

  const selected = useMemo(
    () => nodes.find((node) => node.id === value.nodeId),
    [nodes, value.nodeId]
  )

  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-[12px]">拉取代理</Label>
        <span className="text-[11px] text-muted-foreground">仅服务端拉取该订阅时生效</span>
      </div>

      <Select
        value={value.mode}
        onValueChange={(mode) => {
          if (mode === "direct") {
            onChange({ ...EMPTY_FETCH_PROXY })
          } else {
            onChange({ mode: "node", nodeId: value.nodeId })
          }
        }}
      >
        <SelectTrigger className="h-8 text-[12px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="direct">直连（默认）</SelectItem>
          <SelectItem value="node">使用节点管理中的节点</SelectItem>
        </SelectContent>
      </Select>

      {value.mode === "node" && (
        <div className="space-y-1.5">
          {nodes.length === 0 ? (
            <p className="text-[11px] text-muted-foreground">
              {loading
                ? "正在读取节点…"
                : "节点管理里没有 http / socks5 协议的节点。请先在节点管理中添加一个可直连的 http 或 socks5 代理节点（其他协议无法作为拉取出口）"}
            </p>
          ) : (
            <>
              <Label htmlFor={`${idPrefix}-proxy-node`} className="text-[12px]">
                代理节点（仅 http / socks5）
              </Label>
              <Select
                value={value.nodeId}
                onValueChange={(nodeId) => {
                  const node = nodes.find((item) => item.id === nodeId)
                  onChange({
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
                  {nodes.map((node) => (
                    <SelectItem key={node.id} value={node.id}>
                      {node.name}（{node.type} {node.server}:{node.port}）
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {value.nodeId && !selected && value.nodeName ? (
                <p className="text-[11px] text-muted-foreground">
                  当前节点：{value.nodeName}（{value.nodeType} {value.nodeServer}）
                </p>
              ) : null}
            </>
          )}
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        机场按来源 ASN 封禁机房 IP 时，选一个 http / socks5 节点（例如自建跳板）作为拉取出口
      </p>
    </div>
  )
}
