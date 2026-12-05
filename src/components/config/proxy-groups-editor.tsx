"use client"

import { useState, useMemo, useCallback, useEffect, useRef } from "react"
import {
  Plus,
  ArrowUpDown,
  Check,
  GripVertical,
  ArrowUp,
  ArrowDown,
  Folder,
} from "lucide-react"
import {
  DndContext,
  type DragEndEvent,
  PointerSensor,
  KeyboardSensor,
  useSensor,
  useSensors,
  closestCenter,
} from "@dnd-kit/core"
import {
  SortableContext,
  useSortable,
  verticalListSortingStrategy,
  sortableKeyboardCoordinates,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import type { ProxyGroupMeta } from "@/lib/clash-proxy-providers"
import type { RuleItem } from "@/lib/clash-rules"
import {
  parseProxyGroupsYaml,
  serializeProxyGroupsYaml,
} from "@/lib/clash-proxy-groups-yaml"
import type { NodeMappingValue, ProxyNode, Subscription } from "@/lib/types"
import { DraggableGroupCard } from "./shared-components"
import { separateNestedGroupsAndNodes } from "./shared-utils"
import type { ConfigDropFeedback } from "./dnd-motion"
import {
  EditorModeToggle,
  SectionYamlEditor,
  useSectionYamlSync,
  type EditorMode,
} from "./yaml-section"

interface ParsedGroupsPayload {
  nodeMapping: Record<string, NodeMappingValue[]>
  groupMeta: Record<string, ProxyGroupMeta>
}

function SortableGroupOrderRow({
  sortId,
  groupName,
  index,
  total,
  groupMeta,
  groupLevelCount,
  nodeCount,
  onMove,
  justMovedNonce,
}: {
  sortId: string
  groupName: string
  index: number
  total: number
  groupMeta?: ProxyGroupMeta
  groupLevelCount: number
  nodeCount: number
  onMove: (index: number, dir: -1 | 1) => void
  justMovedNonce?: number
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: sortId,
  })
  const style = { transform: CSS.Transform.toString(transform), transition }
  const effectiveType = groupMeta?.type ?? "select"
  const hasFilter = Boolean(groupMeta?.filter?.trim() || groupMeta?.excludeFilter?.trim())

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "relative flex items-center gap-2 rounded-md border bg-card px-2.5 py-2 transition-[border-color,background-color,box-shadow,opacity] duration-150",
        isDragging && "relative z-10 border-primary/50 bg-card/95 ring-1 ring-primary/20 shadow-elevated"
      )}
    >
      {justMovedNonce !== undefined && (
        <span
          key={justMovedNonce}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-[inherit] animate-dnd-land"
        />
      )}
      <button
        type="button"
        aria-label={`拖拽排序分组 ${groupName}`}
        {...attributes}
        {...listeners}
        className="shrink-0 cursor-grab touch-none px-0.5 text-muted-foreground/50 transition-colors hover:text-muted-foreground active:cursor-grabbing"
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>
      <span className="w-5 shrink-0 text-center font-mono text-[11px] tabular-nums text-muted-foreground">
        {index + 1}
      </span>
      <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-[12px] font-medium text-foreground">
        {groupName}
      </span>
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
        {groupLevelCount > 0 ? `${groupLevelCount}组+${nodeCount}` : `${nodeCount} 节点`}
      </span>
      <button
        type="button"
        onClick={() => onMove(index, -1)}
        disabled={index === 0}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-accent hover:text-foreground active:scale-95 disabled:opacity-30"
        title="上移"
        aria-label={`将分组 ${groupName} 上移`}
      >
        <ArrowUp className="h-3.5 w-3.5" />
      </button>
      <button
        type="button"
        onClick={() => onMove(index, 1)}
        disabled={index === total - 1}
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-[background-color,color,transform] duration-150 hover:bg-accent hover:text-foreground active:scale-95 disabled:opacity-30"
        title="下移"
        aria-label={`将分组 ${groupName} 下移`}
      >
        <ArrowDown className="h-3.5 w-3.5" />
      </button>
    </div>
  )
}

export function ProxyGroupsEditor({
  nodeMapping,
  groupMeta,
  nodes,
  subscriptions,
  rules,
  resetEpoch = 0,
  onApplyParsed,
  onAddGroup,
  onRemoveNode,
  onRemoveGroup,
  onRemoveNestedGroup,
  onRemoveSubscriptionProvider,
  onRemoveMountedGroup,
  onEditGroupMeta,
  onReorderGroups,
  onYamlErrorChange,
  dropFeedback,
}: {
  nodeMapping: Record<string, NodeMappingValue[]>
  groupMeta: Record<string, ProxyGroupMeta>
  nodes: ProxyNode[]
  subscriptions: Subscription[]
  rules?: RuleItem[]
  resetEpoch?: number
  onApplyParsed: (
    nextNodeMapping: Record<string, NodeMappingValue[]>,
    nextGroupMeta: Record<string, ProxyGroupMeta>
  ) => void
  onAddGroup: () => void
  onRemoveNode: (groupName: string, nodeId: string) => void
  onRemoveGroup: (groupName: string) => void
  onRemoveNestedGroup: (groupName: string, nestedGroupName: string) => void
  onRemoveSubscriptionProvider: (
    groupName: string,
    subscriptionId: string,
    subscriptionName: string
  ) => void
  onRemoveMountedGroup: (
    groupName: string,
    nodeGroupId: string,
    nodeGroupName: string
  ) => void
  onEditGroupMeta: (groupName: string) => void
  onReorderGroups: (fromIndex: number, toIndex: number) => void
  onYamlErrorChange?: (error: string | null) => void
  dropFeedback?: ConfigDropFeedback | null
}) {
  const [sortingEpoch, setSortingEpoch] = useState<number | null>(null)
  const [movedGroupFeedback, setMovedGroupFeedback] = useState<{
    name: string
    nonce: number
  } | null>(null)
  const movedNonceRef = useRef(0)
  const movedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (movedTimerRef.current) {
        clearTimeout(movedTimerRef.current)
      }
    }
  }, [])

  const triggerMovedFeedback = useCallback((name: string) => {
    if (movedTimerRef.current) {
      clearTimeout(movedTimerRef.current)
    }
    movedNonceRef.current += 1
    setMovedGroupFeedback({ name, nonce: movedNonceRef.current })
    movedTimerRef.current = setTimeout(() => {
      setMovedGroupFeedback(null)
      movedTimerRef.current = null
    }, 520)
  }, [])

  const externalText = useMemo(
    () => serializeProxyGroupsYaml(nodeMapping, groupMeta, subscriptions),
    [nodeMapping, groupMeta, subscriptions]
  )

  const serializePayload = useCallback(
    (payload: ParsedGroupsPayload) =>
      serializeProxyGroupsYaml(payload.nodeMapping, payload.groupMeta, subscriptions),
    [subscriptions]
  )

  const parsePayload = useCallback(
    (text: string) => {
      const result = parseProxyGroupsYaml(text, {
        nodes,
        subscriptions,
        prevNodeMapping: nodeMapping,
        prevGroupMeta: groupMeta,
        rules,
      })
      if (!result.ok) {
        return { ok: false as const, error: result.error }
      }
      return {
        ok: true as const,
        value: {
          nodeMapping: result.nodeMapping,
          groupMeta: result.groupMeta,
        },
        warnings: result.warnings,
      }
    },
    [nodes, subscriptions, nodeMapping, groupMeta, rules]
  )

  const applyPayload = useCallback(
    (payload: ParsedGroupsPayload) => {
      onApplyParsed(payload.nodeMapping, payload.groupMeta)
    },
    [onApplyParsed]
  )

  const yamlSync = useSectionYamlSync<ParsedGroupsPayload>({
    externalText,
    resetEpoch,
    serialize: serializePayload,
    parse: parsePayload,
    onApply: applyPayload,
    onYamlErrorChange,
  })

  const groupNames = useMemo(() => Object.keys(nodeMapping), [nodeMapping])
  const isSorting =
    yamlSync.mode === "visual" && sortingEpoch === resetEpoch && groupNames.length > 1

  const handleModeChange = (nextMode: EditorMode) => {
    if (nextMode !== "visual") {
      setSortingEpoch(null)
    }
    yamlSync.handleModeChange(nextMode)
  }

  const sortSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )
  const sortItemIds = useMemo(() => groupNames.map((name) => `group-order-${name}`), [groupNames])

  const handleSortDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = sortItemIds.indexOf(String(active.id))
    const newIndex = sortItemIds.indexOf(String(over.id))
    if (oldIndex < 0 || newIndex < 0 || oldIndex === newIndex) return
    onReorderGroups(oldIndex, newIndex)
    triggerMovedFeedback(groupNames[oldIndex])
  }

  const handleMoveGroup = (index: number, dir: -1 | 1) => {
    const target = index + dir
    if (target < 0 || target >= groupNames.length) return
    onReorderGroups(index, target)
    triggerMovedFeedback(groupNames[index])
  }

  return (
    <Card>
      <CardHeader className="flex-row flex-wrap items-center gap-2 space-y-0 border-b pb-3">
        <CardTitle className="text-[13px]">分组配置</CardTitle>
        <Badge variant="mono">{groupNames.length}</Badge>
        <div className="ml-auto flex items-center gap-2">
          {yamlSync.mode === "visual" && groupNames.length > 1 && (
            <button
              type="button"
              onClick={() => setSortingEpoch(isSorting ? null : resetEpoch)}
              aria-pressed={isSorting}
              className={cn(
                "inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11px] font-medium transition-colors",
                isSorting
                  ? "border-primary/40 bg-primary/10 text-primary hover:bg-primary/15"
                  : "border-input bg-card text-muted-foreground hover:border-foreground/20 hover:text-foreground"
              )}
            >
              {isSorting ? (
                <>
                  <Check className="h-3 w-3" />
                  完成排序
                </>
              ) : (
                <>
                  <ArrowUpDown className="h-3 w-3" />
                  调整顺序
                </>
              )}
            </button>
          )}
          <EditorModeToggle
            mode={yamlSync.mode}
            onChange={handleModeChange}
            hasError={Boolean(yamlSync.displayError)}
          />
        </div>
      </CardHeader>
      <CardContent className="pt-3">
        {yamlSync.mode === "yaml" ? (
          <SectionYamlEditor
            value={yamlSync.displayText}
            onChange={yamlSync.handleYamlChange}
            error={yamlSync.displayError}
            warnings={yamlSync.displayWarnings}
            onFormat={yamlSync.handleFormat}
            onReset={yamlSync.handleReset}
            canFormat={!yamlSync.displayError && yamlSync.hasDraftDiff}
            canReset={Boolean(yamlSync.displayError) || yamlSync.hasDraftDiff}
            hint="编辑 proxy-groups 列表；proxies 引用节点池中的节点名、其他分组名或内置策略，use 引用已启用的订阅名"
            placeholder={"- name: Proxy\n  type: select\n  proxies:\n    - Auto"}
            minRows={10}
          />
        ) : isSorting ? (
          <div key="sort-view" className="animate-fade-in space-y-2">
            <p className="text-[11px] text-muted-foreground">
              拖拽左侧手柄或点击箭头调整分组顺序，顺序将决定客户端中策略组的展示顺序
            </p>
            <DndContext
              sensors={sortSensors}
              collisionDetection={closestCenter}
              onDragEnd={handleSortDragEnd}
              onDragCancel={() => {}}
            >
              <SortableContext items={sortItemIds} strategy={verticalListSortingStrategy}>
                <div className="space-y-1.5">
                  {groupNames.map((groupName, index) => {
                    const items = nodeMapping[groupName] || []
                    const {
                      nestedGroups,
                      subscriptionProviders,
                      mountedGroups,
                      nodes: groupNodes,
                    } = separateNestedGroupsAndNodes(items, nodeMapping)
                    const groupLevelCount =
                      nestedGroups.length + subscriptionProviders.length + mountedGroups.length

                    return (
                      <SortableGroupOrderRow
                        key={groupName}
                        sortId={`group-order-${groupName}`}
                        groupName={groupName}
                        index={index}
                        total={groupNames.length}
                        groupMeta={groupMeta[groupName]}
                        groupLevelCount={groupLevelCount}
                        nodeCount={groupNodes.length}
                        onMove={handleMoveGroup}
                        justMovedNonce={
                          movedGroupFeedback?.name === groupName
                            ? movedGroupFeedback.nonce
                            : undefined
                        }
                      />
                    )
                  })}
                </div>
              </SortableContext>
            </DndContext>
          </div>
        ) : (
          <div key="grid-view" className="animate-fade-in">
            <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {groupNames.map((groupName) => {
                const items = nodeMapping[groupName] || []
                const {
                  nestedGroups,
                  subscriptionProviders,
                  mountedGroups,
                  nodes: groupNodes,
                } = separateNestedGroupsAndNodes(items, nodeMapping)

                return (
                  <DraggableGroupCard
                    key={groupName}
                    groupName={groupName}
                    groupMeta={groupMeta[groupName]}
                    nodes={groupNodes}
                    nestedGroups={nestedGroups}
                    subscriptionProviders={subscriptionProviders}
                    mountedGroups={mountedGroups}
                    onRemoveNode={(nodeId) => onRemoveNode(groupName, nodeId)}
                    onRemoveGroup={() => onRemoveGroup(groupName)}
                    onRemoveNestedGroup={(nestedGroupName) =>
                      onRemoveNestedGroup(groupName, nestedGroupName)
                    }
                    onRemoveSubscriptionProvider={(subscriptionId, subscriptionName) =>
                      onRemoveSubscriptionProvider(groupName, subscriptionId, subscriptionName)
                    }
                    onRemoveMountedGroup={(nodeGroupId, nodeGroupName) =>
                      onRemoveMountedGroup(groupName, nodeGroupId, nodeGroupName)
                    }
                    onEditGroupMeta={() => onEditGroupMeta(groupName)}
                    justDroppedNonce={
                      dropFeedback?.targetGroup === groupName ? dropFeedback.nonce : undefined
                    }
                    justAddedItemKey={
                      dropFeedback?.targetGroup === groupName ? dropFeedback.itemKey : undefined
                    }
                  />
                )
              })}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="mt-3 w-full"
              onClick={onAddGroup}
            >
              <Plus />
              添加分组
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
