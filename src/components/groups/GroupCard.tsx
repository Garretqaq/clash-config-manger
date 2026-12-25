"use client"

import { useDroppable } from "@dnd-kit/core"
import { useCallback, useMemo } from "react"
import Link from "next/link"
import { cn } from "@/lib/utils"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Folder, Trash2, Wifi, Loader2, RefreshCw, Waypoints } from "lucide-react"
import type { Group, NodeTestResultInfo, ProxyNode } from "@/lib/types"
import { summarizeNodeTestResults } from "@/lib/node-test-utils"
import { GROUP_CARD_LOAD_MORE_STEP, GROUP_CARD_MAX_VISIBLE } from "@/lib/node-display-limit"
import { NodeCard } from "@/components/nodes/NodeCard"
import { NodeListExpandFooter, useNodeDisplayLimit } from "@/components/nodes/NodeListExpandFooter"

interface GroupCardProps {
  group: Group
  nodes: ProxyNode[]
  totalCount?: number
  maxVisible?: number
  loadMoreStep?: number
  resetKey?: string
  onDeleteGroup?: (id: string) => void
  onSyncGroup?: (id: string) => void
  isSyncingGroup?: boolean
  onDeleteNode?: (id: string) => void
  onBatchDelete?: (ids: string[]) => void
  onBatchTest?: (ids: string[]) => void
  onEditNode?: (node: ProxyNode) => void
  onTestNodes?: (ids: string[]) => Promise<void> | void
  testResults?: Record<string, NodeTestResultInfo>
  testingNodes?: Set<string>
  selectionMode?: boolean
  selectedNodes?: Set<string>
  lastSelectedId?: string | null
  onSelectionChange?: (selected: Set<string>, lastSelected: string | null) => void
  draggable?: boolean
  showGatewayLink?: boolean
}

export function GroupCard({
  group,
  nodes,
  totalCount,
  maxVisible = GROUP_CARD_MAX_VISIBLE,
  loadMoreStep = GROUP_CARD_LOAD_MORE_STEP,
  resetKey = "",
  onDeleteGroup,
  onSyncGroup,
  isSyncingGroup = false,
  onDeleteNode,
  onBatchDelete,
  onBatchTest,
  onEditNode,
  onTestNodes,
  testResults = {},
  testingNodes = new Set(),
  selectionMode = false,
  selectedNodes = new Set(),
  lastSelectedId = null,
  onSelectionChange,
  draggable = true,
  showGatewayLink = true,
}: GroupCardProps) {
  const { setNodeRef, isOver } = useDroppable({
    id: `group-${group.id}`,
    data: { group },
  })

  const isGroupTesting = useMemo(
    () => nodes.some((n) => testingNodes.has(n.id)),
    [nodes, testingNodes]
  )

  const summary = useMemo(
    () => summarizeNodeTestResults(nodes, testResults),
    [nodes, testResults]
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

  const handleBatchTestSelected = () => {
    if (selectedIdsInGroup.length === 0) return
    const handler = onBatchTest ?? onTestNodes
    handler?.(selectedIdsInGroup)
  }

  const handleSingleTest = useCallback(
    (id: string) => {
      onTestNodes?.([id])
    },
    [onTestNodes]
  )

  const isFilteredEmpty = nodes.length === 0 && (totalCount ?? 0) > 0
  const { visibleItems: visibleNodes, footerProps } = useNodeDisplayLimit({
    items: nodes,
    maxVisible,
    loadMoreStep,
    resetKey,
    selectionMode,
    selectedNodes,
  })
  const countBadgeText =
    totalCount !== undefined && totalCount !== nodes.length
      ? `${nodes.length}/${totalCount}`
      : nodes.length

  return (
    <div
      ref={setNodeRef}
      className={cn(
        "min-w-0 rounded-lg border bg-card transition-colors",
        isOver && "border-primary/50 bg-primary/[0.03]"
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b px-4 py-3">
        <div className="flex min-w-0 items-center gap-2">
          <Folder className="h-4 w-4 shrink-0 text-muted-foreground" />
          <h3 className="truncate text-[13px] font-semibold text-foreground">{group.name}</h3>
          <Badge variant="mono">{countBadgeText}</Badge>
          <Badge variant="mono" className="hidden shrink-0 sm:inline-flex">
            {group.type}
          </Badge>
          {(summary.connected > 0 || summary.failed > 0) && (
            <span className="hidden shrink-0 items-center gap-1 font-mono text-[11px] tabular-nums text-muted-foreground sm:inline-flex">
              {summary.connected > 0 && (
                <span className="text-success">{summary.connected}</span>
              )}
              {summary.connected > 0 && summary.failed > 0 && <span>/</span>}
              {summary.failed > 0 && (
                <span className="text-destructive">{summary.failed}</span>
              )}
            </span>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {selectionMode ? (
            <>
              <Checkbox
                checked={selectedCount === nodes.length && nodes.length > 0}
                aria-label={`全选分组 ${group.name} 的节点`}
                onCheckedChange={(checked) => handleSelectAll(checked === true)}
              />
              <span className="mr-1 font-mono text-[11px] tabular-nums text-muted-foreground">
                {selectedCount}/{nodes.length}
              </span>
              {selectedCount > 0 && (onBatchTest || onTestNodes) && (
                <button
                  type="button"
                  onClick={handleBatchTestSelected}
                  className="flex h-7 items-center gap-1 rounded-md border border-input px-2 text-[12px] font-medium text-foreground transition-colors hover:border-foreground/20 hover:bg-accent"
                >
                  <Wifi className="h-3.5 w-3.5" />
                  测试 {selectedCount}
                </button>
              )}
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
            <>
              {showGatewayLink && (
                <Link
                  href={`/proxy-gateway?groupId=${encodeURIComponent(group.id)}`}
                  title="暴露为代理"
                  className="flex h-7 items-center gap-1 rounded-md border border-input px-2 text-[12px] font-medium text-foreground transition-colors hover:border-foreground/20 hover:bg-accent"
                >
                  <Waypoints className="h-3.5 w-3.5" />
                  代理
                </Link>
              )}
              {onSyncGroup && group.subscriptionId && (
                <button
                  type="button"
                  onClick={() => onSyncGroup(group.id)}
                  disabled={isSyncingGroup}
                  title="同步上游订阅"
                  className="flex h-7 items-center gap-1 rounded-md border border-input px-2 text-[12px] font-medium text-foreground transition-colors hover:border-foreground/20 hover:bg-accent disabled:opacity-50"
                >
                  {isSyncingGroup ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  同步
                </button>
              )}
              {onTestNodes && nodes.length > 0 && (
                <button
                  type="button"
                  onClick={handleGroupTest}
                  disabled={isGroupTesting}
                  className="flex h-7 items-center gap-1 rounded-md border border-input px-2 text-[12px] font-medium text-foreground transition-colors hover:border-foreground/20 hover:bg-accent disabled:opacity-50"
                >
                  {isGroupTesting ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Wifi className="h-3.5 w-3.5" />
                  )}
                  测试
                </button>
              )}
              {onDeleteGroup && (
                <button
                  type="button"
                  aria-label={`删除分组 ${group.name}`}
                  title="删除分组"
                  className="flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => onDeleteGroup(group.id)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="space-y-2 p-4">
        {nodes.length === 0 ? (
          <div className="flex h-20 items-center justify-center rounded-md border border-dashed text-[12px] text-muted-foreground/70">
            {isFilteredEmpty ? "当前筛选条件下暂无节点" : "拖拽节点到此处"}
          </div>
        ) : (
          <>
            {visibleNodes.map((node) => (
              <NodeCard
                key={node.id}
                node={node}
                onDelete={selectionMode ? undefined : onDeleteNode}
                draggable={draggable}
                showGatewayLink={showGatewayLink}
                onEdit={selectionMode ? undefined : onEditNode}
                testResult={testResults[node.id]}
                isTesting={testingNodes.has(node.id)}
                onTest={selectionMode ? undefined : onTestNodes ? handleSingleTest : undefined}
                selectable={selectionMode}
                selected={selectedNodes.has(node.id)}
                onSelect={handleSelect}
              />
            ))}
            <NodeListExpandFooter {...footerProps} />
          </>
        )}
      </div>
    </div>
  )
}
