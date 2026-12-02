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
  ChevronDown,
  ChevronRight,
  GripVertical,
  Trash2,
} from "lucide-react"
import { cn } from "@/lib/utils"
import type { ProxyNode, NodeGroupMount } from "@/lib/types"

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
        "flex cursor-grab items-center gap-2 rounded px-2.5 py-1.5 text-[12px] transition-colors hover:bg-accent active:cursor-grabbing",
        isDragging && "bg-accent opacity-50"
      )}
    >
      <GripVertical className="h-3 w-3 shrink-0 text-muted-foreground/40" />
      <span className="min-w-0 flex-1 truncate text-foreground">{node.name}</span>
      <Badge variant="mono" className="shrink-0">
        {node.type}
      </Badge>
    </div>
  )
}

// ============== 嵌套分组项 ==============
export function NestedGroupItem({
  groupName,
  nodes,
  onRemove,
}: {
  groupName: string
  nodes: ProxyNode[]
  onRemove: () => void
}) {
  const [isExpanded, setIsExpanded] = useState(false)

  return (
    <div className="mb-1.5 rounded-md border bg-muted/30 p-2">
      <div className="flex items-center gap-2">
        <FolderTree className="h-3 w-3 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">{groupName}</span>
        <Badge variant="mono" className="shrink-0">
          {nodes.length}
        </Badge>
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          aria-label={isExpanded ? "折叠嵌套分组" : "展开嵌套分组"}
        >
          {isExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </button>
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
      {isExpanded && nodes.length > 0 && (
        <div className="mt-1.5 ml-4 space-y-0.5 rounded border border-dashed p-1.5">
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
      )}
    </div>
  )
}

// ============== 可排序的分组节点 ==============
export function SortableGroupNode({
  node,
  groupName,
  onRemove,
}: {
  node: ProxyNode
  groupName: string
  onRemove: (nodeId: string) => void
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
        "flex items-center gap-2 rounded border bg-muted/30 px-2.5 py-2 transition-colors",
        isDragging && "border-primary/40 bg-primary/[0.06] opacity-60"
      )}
    >
      <button
        type="button"
        aria-label={`拖拽排序节点 ${node.name}`}
        {...attributes}
        {...listeners}
        className="shrink-0 text-muted-foreground/50 transition-colors hover:text-muted-foreground active:cursor-grabbing"
      >
        <GripVertical className="h-3 w-3" />
      </button>
      <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">{node.name}</span>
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

// ============== 整组挂载项（节点池分组整体引用） ==============
export function MountedGroupItem({
  mount,
  onRemove,
}: {
  mount: NodeGroupMount
  onRemove: () => void
}) {
  const [isExpanded, setIsExpanded] = useState(false)

  return (
    <div className="mb-1.5 rounded-md border border-primary/25 bg-primary/[0.04] p-2">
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
          aria-label={isExpanded ? "折叠整体引用分组" : "展开整体引用分组"}
        >
          {isExpanded ? <ChevronDown className="h-3 w-3" /> : <ChevronRight className="h-3 w-3" />}
        </button>
        <button
          type="button"
          onClick={onRemove}
          className="flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
          title="移除整体引用分组"
          aria-label={`移除整体引用分组 ${mount.name}`}
        >
          <Trash2 className="h-3 w-3" />
        </button>
      </div>
      {isExpanded && mount.nodes.length > 0 && (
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
      )}
    </div>
  )
}

// ============== 可拖拽且可放置的分组卡片 ==============
export function DraggableGroupCard({
  groupName,
  nodes,
  nestedGroups,
  mountedGroups,
  onRemoveNode,
  onRemoveGroup,
  onRemoveNestedGroup,
  onRemoveMountedGroup,
}: {
  groupName: string
  nodes: ProxyNode[]
  nestedGroups: Array<{ name: string; nodes: ProxyNode[] }>
  mountedGroups: NodeGroupMount[]
  onRemoveNode: (nodeId: string) => void
  onRemoveGroup: () => void
  onRemoveNestedGroup: (nestedGroupName: string) => void
  onRemoveMountedGroup: (nodeGroupId: string, nodeGroupName: string) => void
}) {
  const { attributes: dragAttributes, listeners: dragListeners, setNodeRef: setDragRef, isDragging } = useDraggable({
    id: `group-card-${groupName}`,
    data: { isGroupCard: true, groupName },
  })

  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `config-group-${groupName}`,
    data: { groupName },
  })

  return (
    <div
      ref={setDropRef}
      className={cn(
        "min-h-[112px] rounded-md border p-3 transition-colors",
        isOver && "border-primary/50 bg-primary/[0.04]",
        isDragging && "opacity-50"
      )}
    >
      <div className="mb-2.5 flex items-center gap-1.5">
        <div
          ref={setDragRef}
          {...dragAttributes}
          {...dragListeners}
          className="shrink-0 text-muted-foreground/50 transition-colors hover:text-muted-foreground active:cursor-grabbing"
          title="拖拽嵌套到其他分组"
        >
          <GripVertical className="h-4 w-4" />
        </div>
        <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
        <h4 className="min-w-0 flex-1 truncate text-[12px] font-semibold text-foreground">{groupName}</h4>
        <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
          {nestedGroups.length + mountedGroups.length > 0
            ? `${nestedGroups.length + mountedGroups.length}组+${nodes.length}`
            : `${nodes.length} 节点`}
        </span>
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
              onRemove={() => onRemoveNestedGroup(nestedGroup.name)}
            />
          ))}

          {/* 整组挂载优先显示（位于嵌套分组之后） */}
          {mountedGroups.map((mount) => (
            <MountedGroupItem
              key={mount.id}
              mount={mount}
              onRemove={() => onRemoveMountedGroup(mount.id, mount.name)}
            />
          ))}

          {/* 普通节点 */}
          {nodes.length === 0 && nestedGroups.length === 0 && mountedGroups.length === 0 ? (
            <div className="rounded border border-dashed py-4 text-center text-[11px] text-muted-foreground/70">
              拖拽节点或分组到此处
            </div>
          ) : (
            nodes.map((node) => (
              <SortableGroupNode
                key={node.id}
                node={node}
                groupName={groupName}
                onRemove={onRemoveNode}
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
  groupColor = "border-l-primary",
}: {
  groupId?: string
  groupName: string
  nodes: ProxyNode[]
  groupColor?: string
}) {
  const [isExpanded, setIsExpanded] = useState(true)

  // 只有真实分组能被整体挂载（"未分组"是伪分组）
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
    <div className={cn("overflow-hidden rounded-md border", isDragging && "opacity-50")}>
      <div className="flex items-center gap-1.5 bg-muted/40 px-2 py-1.5 transition-colors hover:bg-muted/70">
        <button
          type="button"
          onClick={() => setIsExpanded(!isExpanded)}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
          aria-label={isExpanded ? `折叠分组 ${groupName}` : `展开分组 ${groupName}`}
        >
          {isExpanded ? (
            <ChevronDown className="h-4 w-4 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" />
          )}
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
            {groupName}
          </span>
        </button>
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
            className="flex h-5 w-5 shrink-0 cursor-grab items-center justify-center rounded text-muted-foreground/50 transition-colors hover:bg-accent hover:text-muted-foreground active:cursor-grabbing"
          >
            <GripVertical className="h-3 w-3" />
          </button>
        )}
      </div>
      {isExpanded && (
        <div className="space-y-0.5 p-1.5">
          {nodes.map((node) => (
            <DraggablePoolNode key={node.id} node={node} />
          ))}
        </div>
      )}
    </div>
  )
}

// ============== 可放置的节点池 ==============
export function DroppableNodePool({
  poolGroupList,
}: {
  poolGroupList: { id: string; name: string; nodes: ProxyNode[] }[]
}) {
  const { setNodeRef, isOver, active } = useDroppable({
    id: "config-node-pool",
    data: { isPool: true },
  })

  const canDropBack = isOver && Boolean((active?.data.current as { fromGroup?: boolean } | undefined)?.fromGroup)

  return (
    <Card
      ref={setNodeRef}
      className={cn(
        "h-fit max-h-[calc(100vh-200px)] transition-all",
        canDropBack && "ring-2 ring-primary border-primary bg-primary/5"
      )}
    >
      <CardHeader className="pb-3">
        <CardTitle className="text-base">
          节点池
          {canDropBack && <span className="text-xs text-primary ml-2">(松开以放回)</span>}
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ScrollArea className="h-[calc(100vh-280px)] pr-4">
          <div className="space-y-2">
            {poolGroupList.length === 0 ? (
              <p className="text-sm text-muted-foreground text-center py-8">
                暂无可用节点
              </p>
            ) : (
              poolGroupList.map((group, index) => (
                <NodePoolGroup
                  key={group.id}
                  groupId={group.id}
                  groupName={group.name}
                  nodes={group.nodes}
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
        </ScrollArea>
      </CardContent>
    </Card>
  )
}
