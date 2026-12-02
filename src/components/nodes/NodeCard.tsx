"use client"

import { memo, useRef } from "react"
import { useDraggable } from "@dnd-kit/core"
import { CSS } from "@dnd-kit/utilities"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import {
  GripVertical,
  Server,
  Trash2,
  Wifi,
  WifiOff,
  Loader2,
  Pencil,
} from "lucide-react"
import type { ProxyNode } from "@/lib/types"
import {
  CONNECTION_STATUS_COLORS,
  CONNECTION_STATUS_BG_COLORS,
} from "@/lib/types"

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

const typeColors: Record<string, string> = {
  ss: "bg-blue-500/20 text-blue-400",
  ssr: "bg-violet-500/20 text-violet-400",
  vmess: "bg-green-500/20 text-green-400",
  vless: "bg-emerald-500/20 text-emerald-400",
  trojan: "bg-purple-500/20 text-purple-400",
  socks5: "bg-pink-500/20 text-pink-400",
  http: "bg-slate-500/20 text-slate-400",
  hysteria: "bg-orange-500/20 text-orange-400",
  hysteria2: "bg-amber-500/20 text-amber-400",
  anytls: "bg-cyan-500/20 text-cyan-400",
  trusttunnel: "bg-teal-500/20 text-teal-400",
  openvpn: "bg-indigo-500/20 text-indigo-400",
  tailscale: "bg-sky-500/20 text-sky-400",
  "gost-relay": "bg-rose-500/20 text-rose-400",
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
  let status: "connected" | "disconnected" | "testing" = "testing"
  if (isTesting) {
    status = "testing"
  } else if (connected !== undefined && connected !== null) {
    status = connected ? "connected" : "disconnected"
  }

  const statusColor = CONNECTION_STATUS_COLORS[status]
  const statusBgColor = CONNECTION_STATUS_BG_COLORS[status]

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
        ? `Tailscale (${tailscaleHostname})`
        : "Tailscale 节点"
      : displayPort > 0
        ? `:${displayPort}`
        : "-"

  const showStatusBadge = isTesting || (connected !== undefined && connected !== null)

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "flex items-center gap-3 rounded-lg border bg-card p-3 transition-all",
        isDragging ? "opacity-50 shadow-lg ring-2 ring-primary" : "hover:bg-accent",
        selectable && selected && "ring-2 ring-primary bg-primary/5"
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
          onChange={() => {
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
          className="cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground"
        >
          <GripVertical className="h-4 w-4" />
        </button>
      )}

      <Server className="h-4 w-4 shrink-0 text-muted-foreground" />

      <div className="flex-1 min-w-0">
        <p className="font-medium truncate text-sm">{node.name}</p>
        <p className="text-xs text-muted-foreground truncate">
          {displayEndpoint}
        </p>
      </div>

      {/* 连通性状态显示 */}
      {showStatusBadge && (
        <div
          className={cn(
            "flex items-center gap-1 px-2 py-1 rounded-md text-xs font-mono min-w-[70px] justify-center",
            statusBgColor,
            statusColor
          )}
        >
          {isTesting ? (
            <Loader2 className="h-3 w-3 animate-spin" />
          ) : connected ? (
            <Wifi className="h-3 w-3" />
          ) : (
            <WifiOff className="h-3 w-3" />
          )}
          <span>{isTesting ? "测试中" : connected ? "正常" : "失败"}</span>
        </div>
      )}

      <Badge
        variant="secondary"
        className={cn("text-xs shrink-0", typeColors[node.type] || "bg-gray-500/20 text-gray-400")}
      >
        {node.type.toUpperCase()}
      </Badge>

      {/* 测试按钮 */}
      {onTest && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`测试节点 ${node.name}`}
          className="h-8 w-8 text-muted-foreground hover:text-primary"
          onClick={(e) => {
            e.stopPropagation()
            onTest(node.id)
          }}
          disabled={isTesting}
        >
          {isTesting ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Wifi className="h-4 w-4" />
          )}
        </Button>
      )}

      {onEdit && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`编辑节点 ${node.name}`}
          className="h-8 w-8 text-muted-foreground hover:text-primary"
          onClick={(e) => {
            e.stopPropagation()
            onEdit(node)
          }}
        >
          <Pencil className="h-4 w-4" />
        </Button>
      )}

      {onDelete && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label={`删除节点 ${node.name}`}
          className="h-8 w-8 text-muted-foreground hover:text-destructive"
          onClick={(e) => {
            e.stopPropagation()
            onDelete(node.id)
          }}
        >
          <Trash2 className="h-4 w-4" />
        </Button>
      )}
    </div>
  )
})
