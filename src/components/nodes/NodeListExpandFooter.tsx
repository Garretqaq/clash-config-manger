"use client"

import { useCallback, useMemo, useState } from "react"
import { ChevronDown, ChevronUp } from "lucide-react"
import { computeNextVisibleLimit, resolveVisibleNodes } from "@/lib/node-display-limit"

export interface NodeListExpandFooterProps {
  visibleCount: number
  totalCount: number
  hiddenCount: number
  loadMoreStep: number
  isExpanded: boolean
  canExpand: boolean
  canCollapse: boolean
  hiddenSelectedCount?: number
  onExpandMore: () => void
  onExpandAll: () => void
  onCollapse: () => void
}

/**
 * 为节点池与分组卡片统一管理节点展示上限、步进展开、全部展开与折叠区已选计数
 */
export function useNodeDisplayLimit<T extends { id: string }>({
  items,
  maxVisible,
  loadMoreStep,
  resetKey,
  selectionMode,
  selectedNodes,
}: {
  items: T[]
  maxVisible: number
  loadMoreStep: number
  resetKey: string
  selectionMode: boolean
  selectedNodes: Set<string>
}) {
  const [expandState, setExpandState] = useState<{ key: string; limit: number | null }>({
    key: resetKey,
    limit: maxVisible,
  })
  const currentLimit = expandState.key === resetKey ? expandState.limit : maxVisible

  const visibleSlice = useMemo(
    () => resolveVisibleNodes(items, currentLimit, maxVisible),
    [items, currentLimit, maxVisible]
  )

  const hiddenSelectedCount = useMemo(() => {
    if (!selectionMode || visibleSlice.hiddenCount === 0 || selectedNodes.size === 0) {
      return 0
    }
    let count = 0
    for (let i = visibleSlice.visibleCount; i < items.length; i += 1) {
      if (selectedNodes.has(items[i].id)) {
        count += 1
      }
    }
    return count
  }, [selectionMode, visibleSlice.hiddenCount, visibleSlice.visibleCount, items, selectedNodes])

  const handleExpandMore = useCallback(() => {
    setExpandState((prev) => {
      const base = prev.key === resetKey ? prev.limit : maxVisible
      return {
        key: resetKey,
        limit: computeNextVisibleLimit(base, items.length, maxVisible, loadMoreStep),
      }
    })
  }, [resetKey, maxVisible, items.length, loadMoreStep])

  const handleExpandAll = useCallback(() => {
    setExpandState({ key: resetKey, limit: null })
  }, [resetKey])

  const handleCollapse = useCallback(() => {
    setExpandState({ key: resetKey, limit: maxVisible })
  }, [resetKey, maxVisible])

  const footerProps: NodeListExpandFooterProps = {
    visibleCount: visibleSlice.visibleCount,
    totalCount: visibleSlice.totalCount,
    hiddenCount: visibleSlice.hiddenCount,
    loadMoreStep,
    isExpanded: visibleSlice.isExpanded,
    canExpand: visibleSlice.canExpand,
    canCollapse: visibleSlice.canCollapse,
    hiddenSelectedCount,
    onExpandMore: handleExpandMore,
    onExpandAll: handleExpandAll,
    onCollapse: handleCollapse,
  }

  return {
    visibleItems: visibleSlice.visibleItems,
    footerProps,
  }
}

export function NodeListExpandFooter({
  visibleCount,
  totalCount,
  hiddenCount,
  loadMoreStep,
  isExpanded,
  canExpand,
  canCollapse,
  hiddenSelectedCount = 0,
  onExpandMore,
  onExpandAll,
  onCollapse,
}: NodeListExpandFooterProps) {
  if (!canExpand && !canCollapse) {
    return null
  }

  const expandMoreLabel =
    hiddenCount <= loadMoreStep
      ? `展开更多 (${hiddenCount})`
      : `展开更多 (+${loadMoreStep})`

  return (
    <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-dashed pt-2.5">
      <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
        已展示 {visibleCount}/{totalCount} 个节点
        {hiddenSelectedCount > 0 ? ` · 含 ${hiddenSelectedCount} 个已选未展开` : ""}
      </span>

      <div className="ml-auto flex items-center gap-1.5">
        {canExpand && (
          <button
            type="button"
            onClick={onExpandMore}
            aria-expanded={isExpanded}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-input px-2.5 text-[12px] font-medium text-foreground transition-colors hover:border-foreground/20 hover:bg-accent"
          >
            <ChevronDown className="h-3.5 w-3.5" />
            {expandMoreLabel}
          </button>
        )}

        {canExpand && hiddenCount > loadMoreStep && (
          <button
            type="button"
            onClick={onExpandAll}
            className="inline-flex h-7 items-center rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            展开全部
          </button>
        )}

        {canCollapse && (
          <button
            type="button"
            onClick={onCollapse}
            className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            <ChevronUp className="h-3.5 w-3.5" />
            收起
          </button>
        )}
      </div>
    </div>
  )
}
