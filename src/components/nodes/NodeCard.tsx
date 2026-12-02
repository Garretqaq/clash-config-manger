"use client"

import { memo, useRef } from "react"
import { useDraggable } from "@dnd-kit/core"
import { CSS } from "@dnd-kit/utilities"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import {
  GripVertical,
  Trash2,
  Wifi,
  WifiOff,
  Loader2,
  Pencil,
} from "lucide-react"
import type { ProxyNode } from "@/lib/types"

interface NodeCardProps {
  node: ProxyNode
  onDelete?: (id: string) => void
  onEdit?: (node: ProxyNode) => void
  connected?: boolean | null
  testPort?: number
  isTesting?: boolean
  onTest?: (id: string) => void
  selectable?: boolean
  selected?: boolean
  onSelect?: (id: string, shiftKey: boolean) => void
}

/* 协议用统一的中性徽标区分，不靠 14 种颜色 —— 颜色只留给连通状态 */
const PROTOCOL_LABELS: Record<string, string> = {
  ss: "SS",
  ssr: "SSR",
  vmess: "VMess",
  vless: "VLESS",
  trojan: "Trojan",
  socks5: "SOCKS5",
  http: "HTTP",
  hysteria: "Hysteria",
  hysteria2: "Hysteria2",
  anytls: "AnyTLS",
  trusttunnel: "TrustTunnel",
  openvpn: "OpenVPN",
  tailscale: "Tailscale",
  "gost-relay": "GOST",
}

export const NodeCard = memo(function NodeCard({
  node,
  onDelete,
  onEdit,
  connected,
  testPort,
  isTesting = false,
  onTest,
  selectable = false,
  selected = false,
  onSelect,
}: NodeCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: node.id,
    data: { node },
  })
  const shiftKeyRef = useRef(false)

  const style = {
    transform: CSS.Translate.toString(transform),
  }

  // 确定显示状态
  let status: "connected" | "disconnected" | "testing" | null = null
  if (isTesting) {
    status = "testing"
  } else if (connected !== undefined && connected !== null) {
    status = connected ? "connected" : "disconnected"
  }

  // 显示的端口号与节点地址（兼容 Tailscale 无 host/port 场景）
  const displayPort = testPort || node.port
  const tailscaleHostname =
    typeof node.config?.hostname === "string" && node.config.hostname.trim()
      ? node.config.hostname.trim()
      : ""
  const displayEndpoint = node.server
    ? displayPort > 0
      ? `${node.server}:${displayPort}`
      : node.server
    : node.type === "tailscale"
      ? tailscaleHostname
        ? `tailscale · ${tailscaleHostname}`
        : "tailscale"
      : displayPort > 0
        ? `:${displayPort}`
        : "—"

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "group/node flex h-12 items-center gap-2.5 rounded-md border bg-card px-2.5 transition-[border-color,background-color,box-shadow]",
        isDragging
          ? "opacity-60 shadow-elevated ring-1 ring-primary"
          : "hover:border-foreground/15 hover:bg-accent/40",
        selectable && selected && "border-primary/40 bg-primary/[0.06] ring-1 ring-primary/30"
      )}
    >
      {selectable && onSelect ? (
        <Checkbox
          checked={selected}
          aria-label={`选择节点 ${node.name}`}
          onMouseDown={(e) => {
            e.stopPropagation()
            shiftKeyRef.current = e.shiftKey
          }}
          onKeyDown={(e) => {
            shiftKeyRef.current = e.shiftKey
          }}
          onClick={(e) => {
            e.stopPropagation()
          }}
          onCheckedChange={() => {
            const isShift = shiftKeyRef.current
            shiftKeyRef.current = false
            onSelect(node.id, isShift)
          }}
        />
      ) : (
        <button
          type="button"
          aria-label={`拖拽节点 ${node.name}`}
          {...attributes}
          {...listeners}
          className="-ml-1 flex h-7 w-5 shrink-0 cursor-grab items-center justify-center text-muted-foreground/40 transition-colors hover:text-muted-foreground active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
      )}

      <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        <p className="truncate text-[13px] font-medium text-foreground">{node.name}</p>
        <p className="truncate font-mono text-[11px] tabular-nums text-muted-foreground">
          {displayEndpoint}
        </p>
      </div>

      {/* 连通状态：颜色只在这一处出现 */}
      {status && (
        <span
          className={cn(
            "flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium tabular-nums",
            status === "connected" && "bg-success-soft",
            status === "disconnected" && "bg-destructive-soft",
            status === "testing" && "bg-muted text-muted-foreground"
          )}
        >
          {status === "testing" ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : status === "connected" ? (
            <Wifi className="h-3 w-3" />
          ) : (
            <WifiOff className="h-3 w-3" />
          )}
          {status === "testing" ? "测试中" : status === "connected" ? "正常" : "失败"}
        </span>
      )}

      <Badge variant="mono" className="hidden shrink-0 sm:inline-flex">
        {PROTOCOL_LABELS[node.type] || node.type}
      </Badge>

      {/* 操作区：默认低对比，悬停或聚焦时提亮，避免每行都是三个实心图标 */}
      <div className="flex shrink-0 items-center opacity-60 transition-opacity group-hover/node:opacity-100 group-focus-within/node:opacity-100">
        {onTest && (
          <button
            type="button"
            aria-label={`测试节点 ${node.name}`}
            title="测试连通"
            className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-primary disabled:opacity-50"
            onClick={(e) => {
              e.stopPropagation()
              onTest(node.id)
            }}
            disabled={isTesting}
          >
            {isTesting ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Wifi className="h-3.5 w-3.5" />
            )}
          </button>
        )}

        {onEdit && (
          <button
            type="button"
            aria-label={`编辑节点 ${node.name}`}
            title="编辑"
            className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-primary"
            onClick={(e) => {
              e.stopPropagation()
              onEdit(node)
            }}
          >
            <Pencil className="h-3.5 w-3.5" />
          </button>
        )}

        {onDelete && (
          <button
            type="button"
            aria-label={`删除节点 ${node.name}`}
            title="删除"
            className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
            onClick={(e) => {
              e.stopPropagation()
              onDelete(node.id)
            }}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  )
})
