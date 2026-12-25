"use client"

import { useMemo, useState, useCallback } from "react"
import Link from "next/link"
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  GripVertical,
  Plus,
  Search,
  Server,
  Trash2,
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
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button, buttonVariants } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import {
  parseRuleProvidersYaml,
  ruleProviderRecordToItem,
  serializeRuleProvidersYaml,
  validateRuleProviders,
  type RuleProviderItem,
} from "@/lib/clash-rule-providers"
import type { RuleItem } from "@/lib/clash-rules"
import type { RuleProviderRecord } from "@/lib/types"
import {
  EditorModeToggle,
  SectionYamlEditor,
  useSectionYamlSync,
  type EditorMode,
} from "./yaml-section"

function SortableProviderRow({
  item,
  index,
  total,
  onMove,
  onRemove,
}: {
  item: RuleProviderItem
  index: number
  total: number
  onMove: (index: number, dir: -1 | 1) => void
  onRemove: (index: number) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id ?? `provider-${item.name}`,
  })
  const style = { transform: CSS.Transform.toString(transform), transition }

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        "flex items-center gap-2 rounded-md border bg-card px-2.5 py-2 transition-colors hover:bg-muted/30",
        isDragging && "opacity-50"
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            type="button"
            aria-label="拖拽排序规则集"
            {...attributes}
            {...listeners}
            className="shrink-0 cursor-grab px-0.5 text-muted-foreground/50 transition-colors hover:text-muted-foreground active:cursor-grabbing"
          >
            <GripVertical className="h-3.5 w-3.5" />
          </button>
        </TooltipTrigger>
        <TooltipContent>拖拽排序</TooltipContent>
      </Tooltip>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="truncate font-mono text-[12px] font-medium text-foreground">
            {item.name}
          </span>
          <Badge variant="mono">{item.type}</Badge>
          <Badge variant="mono">{item.behavior}</Badge>
          {item.format && item.format !== "yaml" && (
            <Badge variant="warning">{item.format}</Badge>
          )}
          {item.type === "http" && item.proxyMode === "relay" && (
            <Badge variant="default">本地中转</Badge>
          )}
          {!item.id && (
            <Badge variant="secondary" title="保存配置时将自动收录至规则集库">
              待收录
            </Badge>
          )}
        </div>
        <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/80">
          {item.type === "file" ? item.path : item.url}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        {index === 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled
            aria-label="上移"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => onMove(index, -1)}
                aria-label="上移"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>上移</TooltipContent>
          </Tooltip>
        )}
        {index === total - 1 ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            disabled
            aria-label="下移"
          >
            <ArrowDown className="h-3.5 w-3.5" />
          </Button>
        ) : (
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                onClick={() => onMove(index, 1)}
                aria-label="下移"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>下移</TooltipContent>
          </Tooltip>
        )}
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              onClick={() => onRemove(index)}
              className="hover:bg-destructive/10 hover:text-destructive"
              aria-label={`移除规则集 ${item.name}`}
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </TooltipTrigger>
          <TooltipContent>移除规则集</TooltipContent>
        </Tooltip>
      </div>
    </div>
  )
}

export function RuleProvidersEditor({
  providers,
  onChange,
  library,
  rules,
  resetEpoch = 0,
  onYamlErrorChange,
}: {
  providers: RuleProviderItem[]
  onChange: (providers: RuleProviderItem[]) => void
  library: RuleProviderRecord[]
  rules?: RuleItem[]
  resetEpoch?: number
  onYamlErrorChange?: (error: string | null) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [query, setQuery] = useState("")

  const externalText = useMemo(() => serializeRuleProvidersYaml(providers), [providers])
  const parseYaml = useCallback(
    (text: string) =>
      parseRuleProvidersYaml(text, {
        library,
        currentProviders: providers,
      }),
    [library, providers]
  )
  const yamlSync = useSectionYamlSync<RuleProviderItem[]>({
    externalText,
    resetEpoch,
    serialize: serializeRuleProvidersYaml,
    parse: parseYaml,
    onApply: onChange,
    onYamlErrorChange,
  })

  const semanticValidation = useMemo(
    () => validateRuleProviders(rules ?? [], providers),
    [rules, providers]
  )

  const handleToggleMode = (nextMode: EditorMode) => {
    yamlSync.handleModeChange(nextMode)
    if (!expanded) setExpanded(true)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const selectedIds = useMemo(
    () => new Set(providers.map((p) => p.id).filter((id): id is string => Boolean(id))),
    [providers]
  )

  const filteredLibrary = useMemo(() => {
    const keyword = query.trim().toLowerCase()
    if (!keyword) return library
    return library.filter(
      (record) =>
        record.name.toLowerCase().includes(keyword) ||
        record.url.toLowerCase().includes(keyword) ||
        (record.presetTag ?? "").toLowerCase().includes(keyword)
    )
  }, [library, query])

  const addProvider = (record: RuleProviderRecord) => {
    if (selectedIds.has(record.id)) return
    yamlSync.clearDraft()
    onChange([...providers, ruleProviderRecordToItem(record)])
  }

  const removeProvider = (index: number) => {
    onChange(providers.filter((_, i) => i !== index))
  }

  const moveProvider = (index: number, dir: -1 | 1) => {
    const target = index + dir
    if (target < 0 || target >= providers.length) return
    onChange(arrayMove(providers, index, target))
  }

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const ids = providers.map((p) => p.id ?? `provider-${p.name}`)
    const oldIndex = ids.indexOf(String(active.id))
    const newIndex = ids.indexOf(String(over.id))
    if (oldIndex < 0 || newIndex < 0) return
    onChange(arrayMove(providers, oldIndex, newIndex))
  }

  return (
    <Card>
      <div className="flex w-full items-center gap-2 px-4 py-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md py-0.5 text-left transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/35"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <Server className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="text-[13px] font-semibold text-foreground">规则集</span>
          <Badge variant="mono" className="tabular-nums">
            {providers.length}
          </Badge>
          {yamlSync.displayError ? (
            <Badge variant="destructive">YAML 有误</Badge>
          ) : !semanticValidation.ok ? (
            <Badge variant="warning" className="tabular-nums">
              {semanticValidation.errors.length} 项待修正
            </Badge>
          ) : null}
          <span className="ml-auto hidden truncate text-[11px] text-muted-foreground sm:inline">
            引用规则集库
          </span>
        </button>
        <EditorModeToggle
          mode={yamlSync.mode}
          onChange={handleToggleMode}
          hasError={Boolean(yamlSync.displayError)}
        />
      </div>

      {expanded && (
        <>
          <Separator />
          <CardContent className="space-y-3 px-4 pb-4 pt-3">
            {yamlSync.mode === "visual" && !semanticValidation.ok && (
              <Alert variant="warning">
                <AlertTriangle />
                <AlertDescription className="space-y-0.5">
                  {semanticValidation.errors.slice(0, 3).map((warning) => (
                    <p key={warning} className="break-words">
                      {warning}
                    </p>
                  ))}
                  {semanticValidation.errors.length > 3 && (
                    <p className="text-[11px] text-muted-foreground">
                      还有 {semanticValidation.errors.length - 3} 项待修正
                    </p>
                  )}
                </AlertDescription>
              </Alert>
            )}

            {yamlSync.mode === "yaml" ? (
              <SectionYamlEditor
                value={yamlSync.displayText}
                onChange={yamlSync.handleYamlChange}
                error={yamlSync.displayError}
                warnings={semanticValidation.ok ? [] : semanticValidation.errors}
                onFormat={yamlSync.handleFormat}
                onReset={yamlSync.handleReset}
                canFormat={!yamlSync.displayError && yamlSync.hasDraftDiff}
                canReset={Boolean(yamlSync.displayError) || yamlSync.hasDraftDiff}
                hint="编辑 rule-providers 映射；修改或新增的定义将在保存配置时自动收录至规则集库"
                placeholder={
                  "proxy:\n  type: http\n  behavior: domain\n  url: https://example.com/proxy.yaml\n  path: ./ruleset/proxy.yaml\n  interval: 86400"
                }
              />
            ) : providers.length === 0 ? (
              <div className="flex flex-col items-center justify-center rounded-md border border-dashed px-4 py-8 text-center">
                <span className="flex h-9 w-9 items-center justify-center rounded-md border bg-muted/40">
                  <Server className="h-4 w-4 text-muted-foreground" />
                </span>
                <p className="mt-2.5 text-[13px] font-medium text-foreground">尚未引用任何规则集</p>
                <p className="mt-1 text-[12px] text-muted-foreground">
                  规则中的 RULE-SET 需要先在这里引用对应规则集
                </p>
              </div>
            ) : (
              <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
                <SortableContext
                  items={providers.map((p) => p.id ?? `provider-${p.name}`)}
                  strategy={verticalListSortingStrategy}
                >
                  <div className="space-y-1.5">
                    {providers.map((item, index) => (
                      <SortableProviderRow
                        key={item.id ?? `provider-${item.name}`}
                        item={item}
                        index={index}
                        total={providers.length}
                        onMove={moveProvider}
                        onRemove={removeProvider}
                      />
                    ))}
                  </div>
                </SortableContext>
              </DndContext>
            )}

            <div className="flex items-center gap-2 pt-0.5">
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="flex-1"
                onClick={() => setPickerOpen(true)}
              >
                <Plus className="h-3.5 w-3.5" />
                从规则集库添加
              </Button>
              <Link
                href="/rule-sets"
                className={cn(buttonVariants({ variant: "ghost", size: "sm" }), "shrink-0")}
              >
                管理库
                <ExternalLink className="h-3.5 w-3.5" />
              </Link>
            </div>
          </CardContent>
        </>
      )}

      <Dialog
        open={pickerOpen}
        onOpenChange={(open) => {
          setPickerOpen(open)
          if (!open) setQuery("")
        }}
      >
        <DialogContent className="max-w-xl">
          <DialogHeader>
            <DialogTitle>从规则集库添加</DialogTitle>
            <DialogDescription>
              选择要引入当前配置的规则集，添加后可在规则中使用 RULE-SET 引用。
            </DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-8 pl-8 text-[12px]"
              placeholder="搜索名称、URL 或标签"
              aria-label="搜索规则集库"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <ScrollArea className="max-h-[360px] pr-2">
            <div className="space-y-1.5">
              {filteredLibrary.length === 0 ? (
                <p className="py-8 text-center text-[12px] text-muted-foreground">
                  {library.length === 0 ? "规则集库为空，请先到规则集库页面添加" : "没有匹配的规则集"}
                </p>
              ) : (
                filteredLibrary.map((record) => {
                  const selected = selectedIds.has(record.id)
                  return (
                    <div
                      key={record.id}
                      className="flex items-center gap-2 rounded-md border px-2.5 py-2 transition-colors hover:bg-muted/30"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="truncate font-mono text-[12px] font-medium">
                            {record.name}
                          </span>
                          <Badge variant="mono">{record.type}</Badge>
                          <Badge variant="mono">{record.behavior}</Badge>
                          {record.format !== "yaml" && <Badge variant="warning">{record.format}</Badge>}
                          {record.type === "http" && record.proxyMode === "relay" && (
                            <Badge variant="default">本地中转</Badge>
                          )}
                          {record.presetTag && <Badge variant="secondary">{record.presetTag}</Badge>}
                        </div>
                        <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/80">
                          {record.type === "file" ? record.path : record.url}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant={selected ? "ghost" : "outline"}
                        size="sm"
                        disabled={selected}
                        onClick={() => addProvider(record)}
                      >
                        {selected ? "已添加" : "添加"}
                      </Button>
                    </div>
                  )
                })
              )}
            </div>
          </ScrollArea>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setPickerOpen(false)}>
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  )
}
