"use client"

import { useDroppable } from "@dnd-kit/core"
import { useCallback, useMemo, useState } from "react"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Inbox, Wifi, Loader2, Trash2 } from "lucide-react"
import type { ProxyNode } from "@/lib/types"
import { NodeCard } from "./NodeCard"

interface NodePoolProps {
  nodes: ProxyNode[]
  onDeleteNode?: (id: string) => void
  onBatchDelete?: (ids: string[]) => void
  onEditNode?: (node: ProxyNode) => void
  onTestNodes?: (ids: string[]) => Promise<void> | void
  connections?: Record<string, { connected: boolean; port: number }>
  testingNodes?: Set<string>
  selectionMode?: boolean
  selectedNodes?: Set<string>
  lastSelectedId?: string | null
  onSelectionChange?: (selected: Set<string>, lastSelected: string | null) => void
}

export function NodePool({
  nodes,
  onDeleteNode,
  onBatchDelete,
  onEditNode,
  onTestNodes,
  connections = {},
  testingNodes = new Set(),
  selectionMode = false,
  selectedNodes = new Set(),
  lastSelectedId = null,
  onSelectionChange,
}: NodePoolProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: "node-pool",
    data: { isPool: true },
  })

  const [isBatchTesting, setIsBatchTesting] = useState(false)

  const isContainerTesting = useMemo(
    () => isBatchTesting || nodes.some((n) => testingNodes.has(n.id)),
    [isBatchTesting, nodes, testingNodes]
  )

  const handleBatchTest = useCallback(async () => {
    if (!onTestNodes || nodes.length === 0) return

    setIsBatchTesting(true)
    try {
      await onTestNodes(nodes.map((n) => n.id))
    } finally {
      setIsBatchTesting(false)
    }
  }, [nodes, onTestNodes])

  // 只统计属于节点池的已选节点
  const selectedIdsInPool = useMemo(
    () => nodes.filter((n) => selectedNodes.has(n.id)).map((n) => n.id),
    [nodes, selectedNodes]
  )
  const selectedCount = selectedIdsInPool.length

  const handleSelectAll = (checked: boolean) => {
    if (!onSelectionChange) return
    const next = new Set(selectedNodes)
    if (checked) nodes.forEach((n) => next.add(n.id))
    else nodes.forEach((n) => next.delete(n.id))
    onSelectionChange(next, null)
  }

  const handleSelect = useCallback(
    (nodeId: string, shiftKey: boolean) => {
      if (!onSelectionChange) return

      if (shiftKey && lastSelectedId) {
        const nodeIds = nodes.map((n) => n.id)
        const currentIndex = nodeIds.indexOf(nodeId)
        const lastIndex = nodeIds.indexOf(lastSelectedId)

        if (lastIndex >= 0 && currentIndex >= 0) {
          const start = Math.min(lastIndex, currentIndex)
          const end = Math.max(lastIndex, currentIndex)
          const newSelected = new Set(selectedNodes)
          for (let i = start; i <= end; i++) {
            newSelected.add(nodeIds[i])
          }
          onSelectionChange(newSelected, nodeId)
          return
        }
      }

      const newSelected = new Set(selectedNodes)
      if (newSelected.has(nodeId)) {
        newSelected.delete(nodeId)
      } else {
        newSelected.add(nodeId)
      }
      onSelectionChange(newSelected, nodeId)
    },
    [nodes, selectedNodes, lastSelectedId, onSelectionChange]
  )

  const handleBatchDelete = () => {
    if (selectedIdsInPool.length === 0) return
    if (onBatchDelete) {
      onBatchDelete(selectedIdsInPool)
      return
    }
    if (onDeleteNode && selectedIdsInPool.length === 1) {
      onDeleteNode(selectedIdsInPool[0])
    }
  }

  const handleSingleTest = useCallback(
    (id: string) => {
      onTestNodes?.([id])
    },
    [onTestNodes]
  )

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "rounded-lg border bg-card transition-colors",
        isOver && "border-primary/50 bg-primary/[0.03]"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex items-center gap-2">
          <Inbox className="h-4 w-4 text-muted-foreground" />
          <h3 className="text-[13px] font-semibold text-foreground">节点池</h3>
          <Badge variant="mono">{nodes.length}</Badge>
          <span className="text-[11px] text-muted-foreground">未分组的节点</span>
        </div>

        <div className="flex items-center gap-1.5">
          {selectionMode ? (
            <>
              <Checkbox
                checked={selectedCount === nodes.length && nodes.length > 0}
                aria-label="全选节点池节点"
                onCheckedChange={(checked) => handleSelectAll(checked === true)}
              />
              <span className="mr-1 font-mono text-[11px] tabular-nums text-muted-foreground">
                {selectedCount}/{nodes.length}
              </span>
              {selectedCount > 0 && (
                <button
                  type="button"
                  onClick={handleBatchDelete}
                  className="flex h-7 items-center gap-1 rounded-md bg-destructive px-2 text-[12px] font-medium text-destructive-foreground transition-colors hover:bg-destructive/90"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  删除 {selectedCount}
                </button>
              )}
            </>
          ) : (
            onTestNodes &&
            nodes.length > 0 && (
              <button
                type="button"
                onClick={handleBatchTest}
                disabled={isContainerTesting}
                className="flex h-7 items-center gap-1 rounded-md border border-input px-2 text-[12px] font-medium text-foreground transition-colors hover:border-foreground/20 hover:bg-accent disabled:opacity-50"
              >
                {isContainerTesting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Wifi className="h-3.5 w-3.5" />
                )}
                测试连通
              </button>
            )
          )}
        </div>
      </div>

      <div className="min-h-[120px] p-4">
        {nodes.length === 0 ? (
          <div className="flex h-28 flex-col items-center justify-center gap-1.5 rounded-md border border-dashed text-center">
            <Inbox className="h-4 w-4 text-muted-foreground/60" />
            <p className="text-[13px] text-muted-foreground">暂无节点</p>
            <p className="text-[11px] text-muted-foreground/70">添加订阅或手动添加节点后这里会显示</p>
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
            {nodes.map((node) => (
              <NodeCard
                key={node.id}
                node={node}
                onDelete={selectionMode ? undefined : onDeleteNode}
                onEdit={selectionMode ? undefined : onEditNode}
                connected={connections[node.id]?.connected}
                testPort={connections[node.id]?.port}
                isTesting={testingNodes.has(node.id)}
                onTest={selectionMode ? undefined : onTestNodes ? handleSingleTest : undefined}
                selectable={selectionMode}
                selected={selectedNodes.has(node.id)}
                onSelect={handleSelect}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
