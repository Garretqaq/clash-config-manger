"use client"

import { memo, useRef } from "react"
import Link from "next/link"
import { useDraggable } from "@dnd-kit/core"
import { CSS } from "@dnd-kit/utilities"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  GripVertical,
  Trash2,
  Wifi,
  WifiOff,
  Loader2,
  Pencil,
  MinusCircle,
  Waypoints,
} from "lucide-react"
import type { NodeTestResultInfo, ProxyNode } from "@/lib/types"
import {
  formatRelativeTestTime,
  getLatencyTone,
  getMethodLabel,
  getShortErrorLabel,
} from "@/lib/node-test-utils"

interface NodeCardProps {
  node: ProxyNode
  onDelete?: (id: string) => void
  onEdit?: (node: ProxyNode) => void
  testResult?: NodeTestResultInfo | null
  isTesting?: boolean
  onTest?: (id: string) => void
  selectable?: boolean
  selected?: boolean
  onSelect?: (id: string, shiftKey: boolean) => void
  draggable?: boolean
  showGatewayLink?: boolean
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
  ssh: "SSH",
  tuic: "TUIC",
  "gost-relay": "GOST",
}

export const NodeCard = memo(function NodeCard({
  node,
  onDelete,
  onEdit,
  testResult,
  isTesting = false,
  onTest,
  selectable = false,
  selected = false,
  onSelect,
  draggable = true,
  showGatewayLink = true,
}: NodeCardProps) {
  const { attributes, listeners, setNodeRef, transform, isDragging } = useDraggable({
    id: node.id,
    data: { node },
    disabled: !draggable,
  })
  const shiftKeyRef = useRef(false)

  const style = {
    transform: CSS.Translate.toString(transform),
  }

  // 显示的端口号与节点地址（兼容 Tailscale 无 host/port 场景）
  const displayPort = testResult?.port || node.port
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

  const relativeTime = formatRelativeTestTime(testResult?.testedAt)
  const methodLabel = getMethodLabel(testResult?.method)
  const latencyTone = getLatencyTone(testResult?.latency)

  const renderStatusBadge = () => {
    if (isTesting) {
      return (
        <span className="flex shrink-0 items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
          <Loader2 className="h-3 w-3 animate-spin" />
          测试中
        </span>
      )
    }

    if (!testResult) return null

    const badgeElement =
      testResult.status === "connected" ? (
        <span
          className={cn(
            "flex shrink-0 cursor-default items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] font-medium tabular-nums",
            latencyTone === "fast" ? "bg-success-soft" : "bg-warning-soft"
          )}
        >
          <Wifi className="h-3 w-3" />
          {typeof testResult.latency === "number" ? `${testResult.latency}ms` : "正常"}
        </span>
      ) : testResult.status === "unsupported" ? (
        <span className="flex shrink-0 cursor-default items-center gap-1 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
          <MinusCircle className="h-3 w-3" />
          不支持
        </span>
      ) : (
        <span className="flex shrink-0 cursor-default items-center gap-1 rounded bg-destructive-soft px-1.5 py-0.5 text-[11px] font-medium tabular-nums">
          <WifiOff className="h-3 w-3" />
          {getShortErrorLabel(testResult.error)}
        </span>
      )

    return (
      <Tooltip>
        <TooltipTrigger asChild>{badgeElement}</TooltipTrigger>
        <TooltipContent side="top" className="max-w-xs space-y-0.5">
          <div className="flex items-center gap-2 font-medium">
            <span>{methodLabel} 探测</span>
            {testResult.port > 0 && (
              <span className="font-mono text-[11px] text-muted-foreground">
                :{testResult.port}
              </span>
            )}
            {testResult.status === "connected" && typeof testResult.latency === "number" && (
              <span className="font-mono text-[11px]">{testResult.latency} ms</span>
            )}
          </div>
          {testResult.status !== "connected" && testResult.error && (
            <p className="text-[11px] text-muted-foreground">{testResult.error}</p>
          )}
          {relativeTime && (
            <p className="text-[10px] text-muted-foreground/80">测试于 {relativeTime}</p>
          )}
        </TooltipContent>
      </Tooltip>
    )
  }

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
      ) : draggable ? (
        <button
          type="button"
          aria-label={`拖拽节点 ${node.name}`}
          {...attributes}
          {...listeners}
          className="-ml-1 flex h-7 w-5 shrink-0 cursor-grab items-center justify-center text-muted-foreground/40 transition-colors hover:text-muted-foreground active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
      ) : null}

      <div className="flex min-w-0 flex-1 flex-col gap-0.5 leading-tight">
        <p className="truncate text-[13px] font-medium text-foreground">{node.name}</p>
        <p className="truncate font-mono text-[11px] tabular-nums text-muted-foreground">
          {displayEndpoint}
        </p>
      </div>

      {/* 连通状态：颜色只在这一处出现 */}
      {renderStatusBadge()}

      <Badge variant="mono" className="hidden shrink-0 sm:inline-flex">
        {PROTOCOL_LABELS[node.type] || node.type}
      </Badge>

      {/* 操作区：默认低对比，悬停或聚焦时提亮，避免每行都是三个实心图标 */}
      <div className="flex shrink-0 items-center opacity-60 transition-opacity group-hover/node:opacity-100 group-focus-within/node:opacity-100">
        {showGatewayLink && (
          <Link
            href={`/proxy-gateway?nodeId=${encodeURIComponent(node.id)}`}
            aria-label={`将节点 ${node.name} 暴露为代理`}
            title="暴露为代理"
            onClick={(e) => e.stopPropagation()}
            className="flex h-7 w-7 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-primary"
          >
            <Waypoints className="h-3.5 w-3.5" />
          </Link>
        )}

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
