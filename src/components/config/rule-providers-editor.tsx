"use client"

import { useState, useRef } from "react"
import {
  ChevronDown,
  ChevronRight,
  Server,
  ArrowUp,
  ArrowDown,
  Trash2,
  Plus,
  GripVertical,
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
  arrayMove,
} from "@dnd-kit/sortable"
import { CSS } from "@dnd-kit/utilities"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { cn } from "@/lib/utils"
import type { RuleProviderItem } from "@/lib/clash-rule-providers"

const TYPES = ["http", "file"]
const BEHAVIORS = ["domain", "ipcidr", "classical"]
const POSITIVE_INT_RE = /^[1-9]\d*$/

let nextProviderRowId = 1
function createProviderRowId(): string {
  return `provider-row-${nextProviderRowId++}`
}

function SortableRuleProviderRow({
  rowId,
  provider,
  index,
  total,
  dup,
  hasDuplicateName,
  onUpdate,
  onMove,
  onRemove,
  onCommitRename,
}: {
  rowId: string
  provider: RuleProviderItem
  index: number
  total: number
  dup: boolean
  hasDuplicateName: (candidate: string, selfIndex: number) => boolean
  onUpdate: (index: number, patch: Partial<RuleProviderItem>) => void
  onMove: (index: number, dir: -1 | 1) => void
  onRemove: (index: number) => void
  onCommitRename?: (oldName: string, newName: string) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: rowId,
  })
  const style = { transform: CSS.Transform.toString(transform), transition }

  const committedNameRef = useRef(provider.name.trim())
  const uncommittedRef = useRef(false)

  const commitName = (rawValue: string) => {
    const oldName = committedNameRef.current
    const newName = rawValue.trim()
    if (newName !== provider.name) {
      onUpdate(index, { name: newName })
    }
    if (!newName || hasDuplicateName(newName, index)) {
      return
    }
    uncommittedRef.current = false
    committedNameRef.current = newName
    if (oldName && oldName !== newName) {
      onCommitRename?.(oldName, newName)
    }
  }

  const trimmedInterval = provider.interval.trim()
  const isInvalidInterval = trimmedInterval !== "" && !POSITIVE_INT_RE.test(trimmedInterval)
  const isMissingUrl = provider.type === "http" && provider.url.trim() === ""
  const isMissingPath = provider.type === "file" && provider.path.trim() === ""

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn("rounded-lg border p-2 space-y-1 bg-card", isDragging && "opacity-50")}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          aria-label="拖拽排序规则集"
          {...attributes}
          {...listeners}
          className="cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground shrink-0 px-0.5"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
        <Input
          className={cn("flex-1 h-8 font-mono text-xs", dup && "border-destructive")}
          value={provider.name}
          onFocus={() => {
            if (!uncommittedRef.current) {
              committedNameRef.current = provider.name.trim()
            }
          }}
          onChange={(e) => {
            uncommittedRef.current = true
            onUpdate(index, { name: e.target.value })
          }}
          onBlur={(e) => commitName(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
              commitName(e.currentTarget.value)
            }
          }}
          placeholder="名称（唯一）"
        />
        <select
          className="flex h-8 w-20 rounded-md border border-input bg-background text-foreground px-2 text-xs shrink-0 focus:outline-none focus:ring-1 focus:ring-ring"
          value={provider.type}
          onChange={(e) => onUpdate(index, { type: e.target.value })}
        >
          {TYPES.map((t) => (
            <option key={t} value={t} >
              {t}
            </option>
          ))}
        </select>
        <select
          className="flex h-8 w-28 rounded-md border border-input bg-background text-foreground px-2 text-xs shrink-0 focus:outline-none focus:ring-1 focus:ring-ring"
          value={provider.behavior}
          onChange={(e) => onUpdate(index, { behavior: e.target.value })}
        >
          {BEHAVIORS.map((b) => (
            <option key={b} value={b} >
              {b}
            </option>
          ))}
        </select>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="上移"
          className="h-7 w-7 shrink-0"
          onClick={() => onMove(index, -1)}
          disabled={index === 0}
        >
          <ArrowUp className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="下移"
          className="h-7 w-7 shrink-0"
          onClick={() => onMove(index, 1)}
          disabled={index === total - 1}
        >
          <ArrowDown className="h-3.5 w-3.5" />
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="删除规则集"
          className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
          onClick={() => onRemove(index)}
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
      {dup && <p className="text-[11px] text-destructive">名称重复</p>}
      <Input
        className={cn("h-8 font-mono text-xs", isMissingUrl && "border-amber-500/70")}
        value={provider.url}
        disabled={provider.type === "file"}
        onChange={(e) => onUpdate(index, { url: e.target.value })}
        placeholder={provider.type === "file" ? "file 类型无需 url" : "https://..."}
      />
      <div className="grid grid-cols-2 gap-1.5">
        <Input
          className={cn("h-8 font-mono text-xs", isMissingPath && "border-amber-500/70")}
          value={provider.path}
          onChange={(e) => onUpdate(index, { path: e.target.value })}
          placeholder="path: ./ruleset/xx.yaml"
        />
        <Input
          className={cn("h-8 font-mono text-xs", isInvalidInterval && "border-destructive")}
          value={provider.interval}
          onChange={(e) => onUpdate(index, { interval: e.target.value })}
          placeholder="interval: 86400"
        />
      </div>
      {isInvalidInterval && (
        <p className="text-[11px] text-destructive">interval 非空时必须为正整数（如 86400）</p>
      )}
    </div>
  )
}

export function RuleProvidersEditor({
  providers,
  onChange,
  onRenameProvider,
}: {
  providers: RuleProviderItem[]
  onChange: (providers: RuleProviderItem[]) => void
  onRenameProvider?: (oldName: string, newName: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [trackedProviders, setTrackedProviders] = useState(providers)
  const [rowIds, setRowIds] = useState<string[]>(() => providers.map(() => createProviderRowId()))

  if (providers !== trackedProviders) {
    setTrackedProviders(providers)
    const used = new Set<string>()
    const sameOrderRef =
      providers.length === trackedProviders.length &&
      providers.some((item, i) => item === trackedProviders[i])
    setRowIds(
      providers.map((item, i) => {
        const prevIdx = trackedProviders.indexOf(item)
        if (prevIdx !== -1 && prevIdx < rowIds.length && !used.has(rowIds[prevIdx])) {
          used.add(rowIds[prevIdx])
          return rowIds[prevIdx]
        }
        if (sameOrderRef && i < rowIds.length && !used.has(rowIds[i])) {
          used.add(rowIds[i])
          return rowIds[i]
        }
        const fresh = createProviderRowId()
        used.add(fresh)
        return fresh
      })
    )
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const add = () => {
    const nextProviders = [
      ...providers,
      { name: "", type: "http", behavior: "domain", url: "", path: "", interval: "86400" },
    ]
    setRowIds([...rowIds, createProviderRowId()])
    setTrackedProviders(nextProviders)
    onChange(nextProviders)
  }

  const update = (index: number, patch: Partial<RuleProviderItem>) => {
    const nextProviders = providers.map((p, i) => (i === index ? { ...p, ...patch } : p))
    setTrackedProviders(nextProviders)
    onChange(nextProviders)
  }

  const remove = (index: number) => {
    const nextProviders = providers.filter((_, i) => i !== index)
    setRowIds(rowIds.filter((_, i) => i !== index))
    setTrackedProviders(nextProviders)
    onChange(nextProviders)
  }

  const move = (index: number, dir: -1 | 1) => {
    const j = index + dir
    if (index < 0 || j < 0 || index >= providers.length || j >= providers.length) return
    const nextProviders = arrayMove(providers, index, j)
    setRowIds(arrayMove(rowIds, index, j))
    setTrackedProviders(nextProviders)
    onChange(nextProviders)
  }

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = rowIds.indexOf(String(active.id))
    const newIndex = rowIds.indexOf(String(over.id))
    if (oldIndex < 0 || newIndex < 0 || oldIndex >= providers.length || newIndex >= providers.length) {
      return
    }
    const nextProviders = arrayMove(providers, oldIndex, newIndex)
    setRowIds(arrayMove(rowIds, oldIndex, newIndex))
    setTrackedProviders(nextProviders)
    onChange(nextProviders)
  }

  const nameCounts = new Map<string, number>()
  providers.forEach((p) => {
    const trimmed = p.name.trim()
    if (trimmed) {
      nameCounts.set(trimmed, (nameCounts.get(trimmed) ?? 0) + 1)
    }
  })

  const hasDuplicateName = (candidate: string, selfIndex: number) =>
    providers.some((p, i) => i !== selfIndex && p.name.trim() === candidate)

  return (
    <Card>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 px-4 py-3 text-left"
      >
        {expanded ? (
          <ChevronDown className="h-3.5 w-3.5 text-muted-foreground" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 text-muted-foreground" />
        )}
        <Server className="h-3.5 w-3.5 text-muted-foreground" />
        <span className="text-[13px] font-semibold text-foreground">规则集</span>
        <Badge variant="mono">{providers.length}</Badge>
        <span className="ml-auto hidden text-[11px] text-muted-foreground sm:inline">rule-providers 定义</span>
      </button>
      {expanded && (
        <CardContent className="space-y-2 px-4 pb-4">
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
            onDragCancel={() => {}}
          >
            <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
              <div className="space-y-2">
                {providers.map((p, index) => {
                  const rowId = rowIds[index] ?? `fallback-provider-${index}`
                  const trimmed = p.name.trim()
                  const dup = trimmed !== "" && (nameCounts.get(trimmed) ?? 0) > 1
                  return (
                    <SortableRuleProviderRow
                      key={rowId}
                      rowId={rowId}
                      provider={p}
                      index={index}
                      total={providers.length}
                      dup={dup}
                      hasDuplicateName={hasDuplicateName}
                      onUpdate={update}
                      onMove={move}
                      onRemove={remove}
                      onCommitRename={onRenameProvider}
                    />
                  )
                })}
              </div>
            </SortableContext>
          </DndContext>
          <Button type="button" variant="outline" size="sm" className="w-full" onClick={add}>
            <Plus className="h-3.5 w-3.5" />
            添加 provider
          </Button>
        </CardContent>
      )}
    </Card>
  )
}
