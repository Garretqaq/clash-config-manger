"use client"

import { useState } from "react"
import {
  useDraggable,
  useDroppable,
} from "@dnd-kit/core"
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { Badge } from "@/components/ui/badge"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Server,
  Folder,
  FolderTree,
  Layers,
  Rss,
  Cloud,
  ChevronRight,
  GripVertical,
  Trash2,
  SlidersHorizontal,
} from "lucide-react"
import { cn } from "@/lib/utils"
import type {
  ProxyNode,
  NodeGroupMount,
  Subscription,
  SubscriptionProviderMount,
} from "@/lib/types"
import type { ProxyGroupMeta } from "@/lib/clash-proxy-providers"
import {
  extractNodeTestResult,
  formatRelativeTestTime,
  getLatencyTone,
  getMethodLabel,
} from "@/lib/node-test-utils"
import { RESERVED_GROUP_NAMES, type ConfigDndData } from "./shared-utils"

function NodeLastTestHint({ node }: { node: ProxyNode }) {
  const result = extractNodeTestResult(node)
  if (!result) return null

  const relativeTime = formatRelativeTestTime(result.testedAt)
  const timeSuffix = relativeTime ? `（${relativeTime}）` : ""

  if (result.status === "connected") {
    const tone = getLatencyTone(result.latency)
    const label = typeof result.latency === "number" ? `${result.latency}ms` : "正常"
    const title = `${getMethodLabel(result.method)} 探测 ${label}${timeSuffix}`
    return (
      <span
        className={cn(
          "shrink-0 font-mono text-[10px] tabular-nums",
          tone === "fast" ? "text-success" : "text-warning"
        )}
        title={title}
      >
        {label}
      </span>
    )
  }

  if (result.status === "failed") {
    const title = `${result.error || "最近测试失败"}${timeSuffix}`
    return (
      <span
        className="shrink-0 text-[10px] font-medium text-destructive"
        title={title}
      >
        失败
      </span>
    )
  }

  return null
}

// ============== 可拖拽的节点卡片 ==============
export function DraggablePoolNode({ node }: { node: ProxyNode }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `pool-node-${node.id}`,
    data: { node },
  })

  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...listeners}
      className={cn(
        "flex cursor-grab items-center gap-2 rounded px-2.5 py-1.5 text-[12px] transition-[background-color,border-color,opacity,transform] duration-150 ease-out hover:bg-accent active:cursor-grabbing",
        isDragging && "bg-accent opacity-45 scale-[0.985]"
      )}
    >
      <GripVertical className="h-3 w-3 shrink-0 text-muted-foreground/40" />
      <span className="min-w-0 flex-1 truncate text-foreground">{node.name}</span>
      <NodeLastTestHint node={node} />
      <Badge variant="mono" className="shrink-0">
        {node.type}
      </Badge>
    </div>
  )
}

// ============== 可拖拽的远程订阅（proxy-provider） ==============
export function DraggableSubscriptionProvider({
  subscription,
}: {
  subscription: Subscription
}) {
  const effectiveMode: "direct" | "relay" =
    subscription.proxyMode === "relay" || !subscription.url?.trim() ? "relay" : "direct"

  const mount: SubscriptionProviderMount = {
    type: "subscription",
    id: subscription.id,
    name: subscription.name,
    proxyMode: effectiveMode,
    enabled: subscription.enabled,
    namePrefix: subscription.namePrefix,
  }

  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: `pool-sub-${subscription.id}`,
    data: { subscriptionProvider: mount },
    disabled: !subscription.enabled,
  })

  return (
    <div
      ref={setNodeRef}
      {...(subscription.enabled ? attributes : {})}
      {...(subscription.enabled ? listeners : {})}
      className={cn(
        "flex items-center gap-2 rounded-md border bg-muted/30 px-2.5 py-2 text-[12px] transition-[background-color,border-color,opacity,transform] duration-150 ease-out",
        subscription.enabled
          ? "cursor-grab hover:bg-accent active:cursor-grabbing"
          : "cursor-not-allowed opacity-50",
        isDragging && "bg-accent opacity-45 scale-[0.985]"
      )}
      title={
        subscription.enabled
          ? "拖拽到右侧分组，通过 Mihomo proxy-providers 动态拉取该机场节点"
          : "该订阅已禁用"
      }
    >
      <GripVertical className="h-3 w-3 shrink-0 text-muted-foreground/40" />
      <Rss className="h-3.5 w-3.5 shrink-0 text-primary/80" />
      <span className="min-w-0 flex-1 truncate font-medium text-foreground">
        {subscription.name}
      </span>
      <Badge variant="secondary" className="shrink-0 text-[10px]">
        {effectiveMode === "relay" ? "中转" : "直连"}
      </Badge>
      {!subscription.enabled && (
        <Badge variant="destructive" className="shrink-0 text-[10px]">
          禁用
        </Badge>
      )}
    </div>
  )
}

// ============== 嵌套分组项 ==============
export function NestedGroupItem({
  groupName,
  nodes,
  providerNames = [],
  onRemove,
  isJustAdded = false,
}: {
  groupName: string
  nodes: ProxyNode[]
  providerNames?: string[]
  onRemove: () => void
  isJustAdded?: boolean
}) {
  const [isExpanded, setIsExpanded] = useState(false)
  const isBuiltinPolicy = RESERVED_GROUP_NAMES.has(groupName)
  const hasDetails = !isBuiltinPolicy && (nodes.length > 0 || providerNames.length > 0)

  return (
    <div
      className={cn(
        "mb-1.5 rounded-md border bg-muted/30 p-2",
        isJustAdded && "animate-dnd-item-in"
      )}
    >
      <div className="flex items-center gap-2">
        <FolderTree className="h-3 w-3 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">{groupName}</span>
        <Badge variant="mono" className="shrink-0">
          {isBuiltinPolicy
            ? "内置策略"
            : providerNames.length > 0
              ? `${providerNames.length}订阅${nodes.length > 0 ? `+${nodes.length}` : ""}`
              : nodes.length}
        </Badge>
        {!isBuiltinPolicy && (
          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            aria-label={isExpanded ? "折叠嵌套分组" : "展开嵌套分组"}
          >
            <ChevronRight
              className={cn(
                "h-3 w-3 transition-transform duration-200 ease-out",
                isExpanded && "rotate-90"
              )}
            />
          </button>
        )}
        <button
          type="button"
          onClick={onRemove}
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
          title="移除嵌套分组"
          aria-label={`移除嵌套分组 ${groupName}`}
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
      {hasDetails && (
        <div
          className={cn(
            "grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)]",
            isExpanded ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0"
          )}
          aria-hidden={!isExpanded}
        >
          <div className="overflow-hidden">
            <div className="mt-1.5 ml-4 space-y-0.5 rounded border border-dashed p-1.5">
              {providerNames.map((providerName) => (
                <div key={providerName} className="flex items-center gap-2 py-0.5 text-[11px]">
                  <Cloud className="h-3 w-3 shrink-0 text-primary/70" />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{providerName}</span>
                  <span className="shrink-0 font-mono text-[10px] text-muted-foreground/70">
                    代理集
                  </span>
                </div>
              ))}
              {nodes.map((node) => (
                <div key={node.id} className="flex items-center gap-2 py-0.5 text-[11px]">
                  <Server className="h-3 w-3 shrink-0 text-muted-foreground/60" />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{node.name}</span>
                  <span className="shrink-0 font-mono text-[10px] uppercase text-muted-foreground/70">
                    {node.type}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ============== 远程订阅代理集挂载项（use 引用） ==============
export function ProxyProviderItem({
  provider,
  onRemove,
  isJustAdded = false,
}: {
  provider: SubscriptionProviderMount
  onRemove: () => void
  isJustAdded?: boolean
}) {
  return (
    <div
      className={cn(
        "mb-1.5 rounded-md border border-sky-500/25 bg-sky-500/[0.05] p-2",
        isJustAdded && "animate-dnd-item-in"
      )}
    >
      <div className="flex items-center gap-2">
        <Cloud className="h-3.5 w-3.5 shrink-0 text-sky-600 dark:text-sky-400" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5">
            <span className="truncate text-[12px] font-medium text-foreground">
              {provider.name}
            </span>
            <Badge variant="secondary" className="shrink-0 text-[10px]">
              {provider.proxyMode === "relay" ? "中转" : "直连"}
            </Badge>
            {provider.enabled === false && (
              <Badge variant="destructive" className="shrink-0 text-[10px]">
                已禁用
              </Badge>
            )}
          </div>
          {provider.namePrefix ? (
            <p className="truncate font-mono text-[10px] text-muted-foreground">
              前缀: {provider.namePrefix}
            </p>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onRemove}
          className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
          title="移除远程订阅代理集"
          aria-label={`移除远程订阅代理集 ${provider.name}`}
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
    </div>
  )
}

// ============== 可排序的分组节点 ==============
export function SortableGroupNode({
  node,
  groupName,
  onRemove,
  isJustAdded = false,
}: {
  node: ProxyNode
  groupName: string
  onRemove: (nodeId: string) => void
  isJustAdded?: boolean
}) {
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({
    id: `sort-${groupName}-${node.id}`,
    data: { node, groupName, fromGroup: true },
  })

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
  }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "flex items-center gap-2 rounded border bg-muted/30 px-2.5 py-2 transition-[border-color,background-color,box-shadow,opacity] duration-150",
        isDragging && "border-dashed border-primary/40 bg-primary/[0.04] opacity-40",
        isJustAdded && !isDragging && "animate-dnd-item-in"
      )}
    >
      <button
        type="button"
        aria-label={`拖拽排序节点 ${node.name}`}
        {...attributes}
        {...listeners}
        className="shrink-0 cursor-grab touch-none text-muted-foreground/50 transition-colors hover:text-muted-foreground active:cursor-grabbing"
      >
        <GripVertical className="h-3 w-3" />
      </button>
      <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">{node.name}</span>
      <NodeLastTestHint node={node} />
      <button
        type="button"
        aria-label={`从 ${groupName} 移除 ${node.name}`}
        onClick={() => onRemove(node.id)}
        className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
      >
        <Trash2 className="h-3 w-3" />
      </button>
    </div>
  )
}

// ============== 整组挂载项（节点池分组整组引用） ==============
export function MountedGroupItem({
  mount,
  onRemove,
  isJustAdded = false,
}: {
  mount: NodeGroupMount
  onRemove: () => void
  isJustAdded?: boolean
}) {
  const [isExpanded, setIsExpanded] = useState(false)

  return (
    <div
      className={cn(
        "mb-1.5 rounded-md border border-primary/25 bg-primary/[0.04] p-2",
        isJustAdded && "animate-dnd-item-in"
      )}
    >
      <div className="flex items-center gap-2">
        <Layers className="h-3 w-3 shrink-0 text-primary/80" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
          {mount.name}
        </span>
        <Badge variant="mono" className="shrink-0">
          {mount.nodes.length}
        </Badge>
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label={isExpanded ? "折叠整组引用分组" : "展开整组引用分组"}
        >
          <ChevronRight
            className={cn(
              "h-3 w-3 transition-transform duration-200 ease-out",
              isExpanded && "rotate-90"
            )}
          />
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
          title="移除整组引用分组"
          aria-label={`移除整组引用分组 ${mount.name}`}
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
      {mount.nodes.length > 0 && (
        <div
          className={cn(
            "grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)]",
            isExpanded ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0"
          )}
          aria-hidden={!isExpanded}
        >
          <div className="overflow-hidden">
            <div className="mt-1.5 ml-4 space-y-0.5 rounded border border-dashed p-1.5">
              {mount.nodes.map((node) => (
                <div key={node.id} className="flex items-center gap-2 py-0.5 text-[11px]">
                  <Server className="h-3 w-3 shrink-0 text-muted-foreground/60" />
                  <span className="min-w-0 flex-1 truncate text-muted-foreground">{node.name}</span>
                  <span className="shrink-0 font-mono text-[10px] uppercase text-muted-foreground/70">
                    {node.type}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

// ============== 可拖拽且可放置的分组卡片 ==============
export function DraggableGroupCard({
  groupName,
  groupMeta,
  nodes,
  nestedGroups,
  subscriptionProviders,
  mountedGroups,
  onRemoveNode,
  onRemoveGroup,
  onRemoveNestedGroup,
  onRemoveSubscriptionProvider,
  onRemoveMountedGroup,
  onEditGroupMeta,
  justDroppedNonce,
  justAddedItemKey,
}: {
  groupName: string
  groupMeta?: ProxyGroupMeta
  nodes: ProxyNode[]
  nestedGroups: Array<{ name: string; nodes: ProxyNode[]; providerNames?: string[] }>
  subscriptionProviders: SubscriptionProviderMount[]
  mountedGroups: NodeGroupMount[]
  onRemoveNode: (nodeId: string) => void
  onRemoveGroup: () => void
  onRemoveNestedGroup: (nestedGroupName: string) => void
  onRemoveSubscriptionProvider: (subscriptionId: string, subscriptionName: string) => void
  onRemoveMountedGroup: (nodeGroupId: string, nodeGroupName: string) => void
  onEditGroupMeta?: () => void
  justDroppedNonce?: number
  justAddedItemKey?: string
}) {
  const { attributes: dragAttributes, listeners: dragListeners, setNodeRef: setDragRef, isDragging } = useDraggable({
    id: `group-card-${groupName}`,
    data: { isGroupCard: true, groupName },
  })

  const { setNodeRef: setDropRef, isOver, active } = useDroppable({
    id: `config-group-${groupName}`,
    data: { groupName, isGroupContainer: true },
  })

  const activeData = active?.data.current as ConfigDndData | undefined
  const canAcceptDrop = Boolean(
    activeData &&
      (activeData.nodeGroup ||
        activeData.subscriptionProvider ||
        (activeData.node && !activeData.fromGroup) ||
        (activeData.isGroupCard && activeData.groupName !== groupName))
  )
  const isDropTargetActive = isOver && !isDragging && canAcceptDrop
  const dropHintLabel = activeData?.isGroupCard ? "松手嵌套" : "松手加入"

  const groupLevelCount =
    nestedGroups.length + subscriptionProviders.length + mountedGroups.length
  const effectiveType = groupMeta?.type ?? "select"
  const hasFilter = Boolean(groupMeta?.filter?.trim() || groupMeta?.excludeFilter?.trim())
  const isEmpty =
    nodes.length === 0 &&
    nestedGroups.length === 0 &&
    subscriptionProviders.length === 0 &&
    mountedGroups.length === 0

  return (
    <div
      ref={setDropRef}
      className={cn(
        "relative min-h-[112px] rounded-md border p-3 transition-[border-color,background-color,box-shadow,transform,opacity] duration-200 ease-out",
        canAcceptDrop && !isDropTargetActive && "border-dashed border-primary/35 bg-primary/[0.015]",
        isDropTargetActive && "border-primary/70 bg-primary/[0.06] ring-2 ring-primary/20 shadow-elevated",
        isDragging && "border-dashed border-primary/35 bg-muted/20 opacity-45 scale-[0.985]"
      )}
    >
      {justDroppedNonce !== undefined && (
        <span
          key={justDroppedNonce}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit] animate-dnd-land"
        />
      )}
      <div className="mb-2.5 flex items-center gap-1.5">
        <div
          ref={setDragRef}
          {...dragAttributes}
          {...dragListeners}
          className="shrink-0 cursor-grab touch-none text-muted-foreground/50 transition-colors hover:text-muted-foreground active:cursor-grabbing"
          title="拖拽嵌套到其他分组"
        >
          <GripVertical className="h-4 w-4" />
        </div>
        <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <h4 className="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground">{groupName}</h4>
        {isDropTargetActive && (
          <span className="animate-dnd-hint shrink-0 rounded-full bg-primary-soft px-1.5 py-0.5 text-[10px] font-medium">
            {dropHintLabel}
          </span>
        )}
        {effectiveType !== "select" && (
          <Badge variant="secondary" className="shrink-0 font-mono text-[10px]">
            {effectiveType}
          </Badge>
        )}
        {hasFilter && (
          <Badge variant="mono" className="shrink-0 text-[10px]">
            筛选
          </Badge>
        )}
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {groupLevelCount > 0 ? `${groupLevelCount}组+${nodes.length}` : `${nodes.length} 节点`}
        </span>
        {onEditGroupMeta && (
          <button
            type="button"
            onClick={onEditGroupMeta}
            className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            title="分组策略与正则筛选设置"
            aria-label={`设置分组 ${groupName}`}
          >
            <SlidersHorizontal className="h-3 w-3" />
          </button>
        )}
        <button
          type="button"
          onClick={onRemoveGroup}
          className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
          title="删除分组"
          aria-label={`删除分组 ${groupName}`}
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>

      <SortableContext
        items={nodes.map((n) => `sort-${groupName}-${n.id}`)}
        strategy={verticalListSortingStrategy}
      >
        <div className="space-y-1.5">
          {/* 嵌套分组优先显示 */}
          {nestedGroups.map((nestedGroup) => (
            <NestedGroupItem
              key={nestedGroup.name}
              groupName={nestedGroup.name}
              nodes={nestedGroup.nodes}
              providerNames={nestedGroup.providerNames}
              onRemove={() => onRemoveNestedGroup(nestedGroup.name)}
              isJustAdded={justAddedItemKey === `group:${nestedGroup.name}`}
            />
          ))}

          {/* 远程订阅代理集（use 引用） */}
          {subscriptionProviders.map((provider) => (
            <ProxyProviderItem
              key={provider.id}
              provider={provider}
              onRemove={() => onRemoveSubscriptionProvider(provider.id, provider.name)}
              isJustAdded={justAddedItemKey === `sub:${provider.id}`}
            />
          ))}

          {/* 节点池整组引用 */}
          {mountedGroups.map((mount) => (
            <MountedGroupItem
              key={mount.id}
              mount={mount}
              onRemove={() => onRemoveMountedGroup(mount.id, mount.name)}
              isJustAdded={justAddedItemKey === `nodeGroup:${mount.id}`}
            />
          ))}

          {/* 普通节点 */}
          {isEmpty ? (
            <div
              className={cn(
                "rounded border border-dashed py-4 text-center text-[11px] transition-colors duration-150",
                isDropTargetActive
                  ? "border-primary/50 bg-primary/[0.04] text-primary"
                  : "text-muted-foreground/70"
              )}
            >
              {isDropTargetActive
                ? "松开鼠标即可放入此分组"
                : "拖拽远程订阅、分组或节点到此处（留空时自动兜底 DIRECT）"}
            </div>
          ) : (
            nodes.map((node) => (
              <SortableGroupNode
                key={node.id}
                node={node}
                groupName={groupName}
                onRemove={onRemoveNode}
                isJustAdded={justAddedItemKey === `node:${node.id}`}
              />
            ))
          )}
        </div>
      </SortableContext>
    </div>
  )
}

// ============== 节点池分组 ==============
export function NodePoolGroup({
  groupId,
  groupName,
  nodes,
  isFromSubscription = false,
}: {
  groupId?: string
  groupName: string
  nodes: ProxyNode[]
  isFromSubscription?: boolean
  groupColor?: string
}) {
  const [isExpanded, setIsExpanded] = useState(true)

  // 只有真实分组能被整组引用（"未分组"是伪分组）
  const mount: NodeGroupMount | null =
    groupId && groupId !== "ungrouped"
      ? { type: "nodeGroup", id: groupId, name: groupName, nodes }
      : null

  const {
    attributes: dragAttributes,
    listeners: dragListeners,
    setNodeRef: setDragRef,
    isDragging,
  } = useDraggable({
    id: `pool-group-${groupId ?? groupName}`,
    data: mount ? { nodeGroup: mount } : {},
    disabled: !mount,
  })

  if (nodes.length === 0) return null

  return (
    <div
      className={cn(
        "overflow-hidden rounded-md border transition-[opacity,transform,border-color] duration-150 ease-out",
        isDragging && "border-dashed border-primary/40 opacity-50 scale-[0.985]"
      )}
    >
      <div className="flex items-center gap-1.5 bg-muted/40 px-2 py-1.5 transition-colors hover:bg-muted/70">
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          aria-label={isExpanded ? `折叠分组 ${groupName}` : `展开分组 ${groupName}`}
        >
          <ChevronRight
            className={cn(
              "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out",
              isExpanded && "rotate-90"
            )}
          />
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
            {groupName}
          </span>
        </button>
        {isFromSubscription && (
          <Badge variant="secondary" className="shrink-0 text-[10px]">
            订阅
          </Badge>
        )}
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {nodes.length}
        </span>
        {mount && (
          <button
            type="button"
            ref={setDragRef}
            {...dragAttributes}
            {...dragListeners}
            title="拖拽整组加入配置分组"
            aria-label={`拖拽分组 ${groupName} 整体加入配置分组`}
            className="flex h-5 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/50 transition-colors hover:bg-accent hover:text-muted-foreground active:cursor-grabbing"
          >
            <GripVertical className="h-3 w-3" />
          </button>
        )}
      </div>
      <div
        className={cn(
          "grid transition-[grid-template-rows,opacity] duration-200 ease-[cubic-bezier(0.32,0.72,0,1)]",
          isExpanded ? "grid-rows-[1fr] opacity-100" : "pointer-events-none grid-rows-[0fr] opacity-0"
        )}
        aria-hidden={!isExpanded}
      >
        <div className="overflow-hidden">
          <div className="space-y-0.5 p-1.5">
            {nodes.map((node) => (
              <DraggablePoolNode key={node.id} node={node} />
            ))}
          </div>
        </div>
      </div>
    </div>
  )
}

// ============== 可放置的节点池 ==============
export function DroppableNodePool({
  poolGroupList,
  subscriptions = [],
  justDroppedNonce,
}: {
  poolGroupList: {
    id: string
    name: string
    nodes: ProxyNode[]
    subscriptionId?: string | null
  }[]
  subscriptions?: Subscription[]
  justDroppedNonce?: number
}) {
  const { setNodeRef, isOver, active } = useDroppable({
    id: "config-node-pool",
    data: { isPool: true },
  })

  const isDraggingFromGroup = Boolean((active?.data.current as ConfigDndData | undefined)?.fromGroup)
  const canDropBack = isOver && isDraggingFromGroup

  return (
    <Card
      ref={setNodeRef}
      className={cn(
        "relative h-fit max-h-[55vh] transition-[border-color,background-color,box-shadow] duration-200 ease-out lg:max-h-[calc(100vh-200px)]",
        isDraggingFromGroup && !canDropBack && "border-dashed border-primary/40",
        canDropBack && "border-primary bg-primary/[0.05] ring-2 ring-primary/25 shadow-elevated"
      )}
    >
      {justDroppedNonce !== undefined && (
        <span
          key={justDroppedNonce}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit] animate-dnd-land"
        />
      )}
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center text-base">
          <span>节点与代理集</span>
          {canDropBack && (
            <span className="animate-dnd-hint ml-2 inline-flex items-center rounded-full bg-primary-soft px-2 py-0.5 text-[11px] font-medium">
              松开以放回
            </span>
          )}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ScrollArea className="h-[45vh] pr-4 lg:h-[calc(100vh-280px)]">
          <div className="space-y-3">
            {subscriptions.length > 0 && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-medium text-muted-foreground">
                    远程订阅（代理集）
                  </span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {subscriptions.length}
                  </span>
                </div>
                <div className="space-y-1">
                  {subscriptions.map((sub) => (
                    <DraggableSubscriptionProvider key={sub.id} subscription={sub} />
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              {subscriptions.length > 0 && (
                <div className="flex items-center justify-between px-0.5">
                  <span className="text-[11px] font-medium text-muted-foreground">节点池</span>
                  <span className="font-mono text-[10px] text-muted-foreground">
                    {poolGroupList.length} 组
                  </span>
                </div>
              )}

              {poolGroupList.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">暂无可用节点</p>
              ) : (
                poolGroupList.map((group, index) => (
                  <NodePoolGroup
                    key={group.id}
                    groupId={group.id}
                    groupName={group.name}
                    nodes={group.nodes}
                    isFromSubscription={Boolean(group.subscriptionId)}
                    groupColor={
                      group.id === "ungrouped"
                        ? "border-l-muted"
                        : index === 1
                          ? "border-l-primary"
                          : index === 2
                            ? "border-l-blue-500"
                            : "border-l-purple-500"
                    }
                  />
                ))
              )}
            </div>
          </div>
        </ScrollArea>
      </CardContent>
    </Card>
  )
}
