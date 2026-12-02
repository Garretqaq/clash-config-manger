"use client"

import { useDroppable } from "@dnd-kit/core"
import { useCallback, useMemo } from "react"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Folder, Trash2, Wifi, Loader2 } from "lucide-react"
import type { Group, ProxyNode } from "@/lib/types"
import { NodeCard } from "@/components/nodes/NodeCard"

interface GroupCardProps {
  group: Group
  nodes: ProxyNode[]
  onDeleteGroup?: (id: string) => void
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

export function GroupCard({
  group,
  nodes,
  onDeleteGroup,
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
}: GroupCardProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `group-${group.id}`,
    data: { group },
  })

  const isGroupTesting = useMemo(
    () => nodes.some((n) => testingNodes.has(n.id)),
    [nodes, testingNodes]
  )

  const handleGroupTest = () => {
    if (onTestNodes && nodes.length > 0) {
      onTestNodes(nodes.map((n) => n.id))
    }
  }

  // 只统计属于当前分组的已选节点
  const selectedIdsInGroup = useMemo(
    () => nodes.filter((n) => selectedNodes.has(n.id)).map((n) => n.id),
    [nodes, selectedNodes]
  )
  const selectedCount = selectedIdsInGroup.length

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
    if (selectedIdsInGroup.length === 0) return
    if (onBatchDelete) {
      onBatchDelete(selectedIdsInGroup)
      return
    }
    if (onDeleteNode && selectedIdsInGroup.length === 1) {
      onDeleteNode(selectedIdsInGroup[0])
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
      {/* Group Header */}
      <div className="flex items-center justify-between p-4 border-b">
        <div className="flex items-center gap-3 min-w-0">
          <Folder className="h-5 w-5 shrink-0 text-primary" />
          <div className="min-w-0">
            <h3 className="font-semibold truncate">{group.name}</h3>
            <p className="text-xs text-muted-foreground">{group.type}</p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {selectionMode ? (
            <div className="flex items-center gap-2">
              <Checkbox
                checked={selectedCount === nodes.length && nodes.length > 0}
                aria-label={`全选分组 ${group.name} 的节点`}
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
                  variant="ghost"
                  size="sm"
                  onClick={handleGroupTest}
                  disabled={isGroupTesting}
                >
                  {isGroupTesting ? (
                    <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                  ) : (
                    <Wifi className="h-4 w-4 mr-1" />
                  )}
                  测试
                </Button>
              )}
              {onDeleteGroup && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`删除分组 ${group.name}`}
                  className="h-8 w-8 text-muted-foreground hover:text-destructive"
                  onClick={() => onDeleteGroup(group.id)}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Nodes List */}
      <div className="p-4 space-y-2 min-h-[100px]">
        {nodes.length === 0 ? (
          <div className="flex items-center justify-center h-20 text-muted-foreground text-sm border-2 border-dashed rounded-lg">
            拖拽节点到此处
          </div>
        ) : (
          nodes.map((node) => (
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
          ))
        )}
      </div>
    </div>
  )
}
