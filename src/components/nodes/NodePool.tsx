"use client"

import { useDroppable } from "@dnd-kit/core"
import { useCallback, useMemo, useState } from "react"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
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
        "rounded-lg border bg-card transition-all",
        isOver && "ring-2 ring-primary border-primary"
      )}
    >
      {/* Pool Header */}
      <div className="flex items-center justify-between p-4 border-b">
        <div className="flex items-center gap-3">
          <Inbox className="h-5 w-5 text-muted-foreground" />
          <div>
            <h3 className="font-semibold">节点池</h3>
            <p className="text-xs text-muted-foreground">未分组的节点</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          {selectionMode ? (
            <div className="flex items-center gap-2">
              <Checkbox
                checked={selectedCount === nodes.length && nodes.length > 0}
                aria-label="全选节点池节点"
                onChange={(e) => handleSelectAll(e.target.checked)}
              />
              <span className="text-sm text-muted-foreground">
                {selectedCount}/{nodes.length}
              </span>
              {selectedCount > 0 && (
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={handleBatchDelete}
                >
                  <Trash2 className="h-4 w-4 mr-1" />
                  删除 ({selectedCount})
                </Button>
              )}
            </div>
          ) : (
            <>
              <Badge variant="outline">{nodes.length} 节点</Badge>
              {onTestNodes && nodes.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleBatchTest}
                  disabled={isContainerTesting}
                >
                  {isContainerTesting ? (
                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                  ) : (
                    <Wifi className="h-4 w-4 mr-1" />
                  )}
                  测试连通
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Nodes Grid */}
      <div className="p-4 min-h-[200px]">
        {nodes.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-40 text-muted-foreground">
            <Inbox className="h-12 w-12 mb-2 opacity-50" />
            <p className="text-sm">暂无节点</p>
            <p className="text-xs">添加订阅或手动添加节点</p>
          </div>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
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
