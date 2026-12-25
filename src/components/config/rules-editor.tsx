"use client"

import { useState, useMemo, useCallback, useEffect, useRef } from "react"
import {
  AlertTriangle,
  Bookmark,
  BookmarkPlus,
  ChevronDown,
  ChevronRight,
  GripVertical,
  ListFilter,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  X,
} from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Combobox, type ComboboxGroup, type ComboboxOption } from "@/components/ui/combobox"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Separator } from "@/components/ui/separator"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import {
  DndContext,
  DragEndEvent,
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
import { cn } from "@/lib/utils"
import {
  NO_RESOLVE_TYPES,
  NO_VALUE_TYPES,
  RULE_TYPE_OPTIONS,
  parseRulesYaml,
  serializeRulesYaml,
  validateRules,
  type RuleItem,
} from "@/lib/clash-rules"
import type { RuleSnippetRecord } from "@/lib/types"
import {
  EditorModeToggle,
  SectionYamlEditor,
  useSectionYamlSync,
  type EditorMode,
} from "./yaml-section"

const BUILTIN_TARGETS = ["DIRECT", "REJECT", "REJECT-DROP", "PASS"]

let nextRuleRowId = 1
function createRuleRowId(): string {
  return `rule-row-${nextRuleRowId++}`
}

export function RulesEditor({
  rules,
  onChange,
  ruleTargets,
  ruleProviderNames,
  snippets,
  onApplySnippet,
  onSaveSnippet,
  resetEpoch = 0,
  onYamlErrorChange,
}: {
  rules: RuleItem[]
  onChange: (rules: RuleItem[]) => void
  ruleTargets: string[]
  ruleProviderNames?: string[]
  snippets?: RuleSnippetRecord[]
  onApplySnippet?: (snippet: RuleSnippetRecord) => void
  onSaveSnippet?: () => void
  resetEpoch?: number
  onYamlErrorChange?: (error: string | null) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [trackedRules, setTrackedRules] = useState(rules)
  const [rowIds, setRowIds] = useState<string[]>(() => rules.map(() => createRuleRowId()))
  const [pendingFocusRowId, setPendingFocusRowId] = useState<string | null>(null)
  const [activeDragId, setActiveDragId] = useState<string | null>(null)
  const [filterQuery, setFilterQuery] = useState("")
  const [snippetOpen, setSnippetOpen] = useState(false)
  const snippetInputRef = useRef<HTMLInputElement>(null)
  const clearPendingFocus = useCallback(() => setPendingFocusRowId(null), [])

  if (rules !== trackedRules) {
    setTrackedRules(rules)
    if (pendingFocusRowId !== null) setPendingFocusRowId(null)
    const used = new Set<string>()
    const sameOrderRef =
      rules.length === trackedRules.length &&
      rules.some((item, i) => item === trackedRules[i])
    setRowIds(
      rules.map((item, i) => {
        const prevIdx = trackedRules.indexOf(item)
        if (prevIdx !== -1 && prevIdx < rowIds.length && !used.has(rowIds[prevIdx])) {
          used.add(rowIds[prevIdx])
          return rowIds[prevIdx]
        }
        if (sameOrderRef && i < rowIds.length && !used.has(rowIds[i])) {
          used.add(rowIds[i])
          return rowIds[i]
        }
        const fresh = createRuleRowId()
        used.add(fresh)
        return fresh
      })
    )
  }

  const policies = ruleTargets.filter((t) => BUILTIN_TARGETS.includes(t))
  const groupTargets = ruleTargets.filter((t) => !BUILTIN_TARGETS.includes(t))
  const validTargets = useMemo(() => new Set(ruleTargets), [ruleTargets])
  const validProviderNames = useMemo(
    () => Array.from(new Set((ruleProviderNames ?? []).map((n) => n.trim()).filter(Boolean))),
    [ruleProviderNames]
  )

  const externalText = useMemo(() => serializeRulesYaml(rules), [rules])
  const yamlSync = useSectionYamlSync<RuleItem[]>({
    externalText,
    resetEpoch,
    serialize: serializeRulesYaml,
    parse: parseRulesYaml,
    onApply: onChange,
    onYamlErrorChange,
  })

  const semanticValidation = useMemo(
    () =>
      validateRules(rules, {
        targets: ruleTargets,
        providerNames: ruleProviderNames !== undefined ? validProviderNames : undefined,
      }),
    [rules, ruleTargets, ruleProviderNames, validProviderNames]
  )

  const handleToggleMode = (nextMode: EditorMode) => {
    yamlSync.handleModeChange(nextMode)
    if (!expanded) setExpanded(true)
  }

  const danglingMatchIndex = useMemo(() => {
    const index = rules.findIndex((rule) => NO_VALUE_TYPES.has(rule.type))
    return index >= 0 && index < rules.length - 1 ? index : -1
  }, [rules])

  const hasFallbackRule = useMemo(
    () => rules.some((rule) => NO_VALUE_TYPES.has(rule.type)),
    [rules]
  )

  const otherSemanticWarnings = useMemo(() => {
    if (semanticValidation.ok) return []
    if (danglingMatchIndex < 0) return semanticValidation.errors
    return semanticValidation.errors.filter((msg) => !msg.includes("必须位于规则末尾"))
  }, [semanticValidation, danglingMatchIndex])

  const normalizedQuery = filterQuery.trim().toLowerCase()
  const isFiltering = normalizedQuery.length > 0

  const visibleEntries = useMemo(() => {
    return rules
      .map((rule, index) => ({
        rule,
        index,
        rowId: rowIds[index] ?? `fallback-rule-${index}`,
      }))
      .filter(({ rule }) => {
        if (!normalizedQuery) return true
        return (
          rule.type.toLowerCase().includes(normalizedQuery) ||
          rule.value.toLowerCase().includes(normalizedQuery) ||
          rule.target.toLowerCase().includes(normalizedQuery)
        )
      })
  }, [rules, rowIds, normalizedQuery])

  const moveMatchToBottom = () => {
    if (danglingMatchIndex < 0) return
    const rest = rules.filter((_, i) => i !== danglingMatchIndex)
    onChange([...rest, rules[danglingMatchIndex]])
  }

  const insertRuleAt = (index: number, preset?: Partial<RuleItem>) => {
    const safeIndex = Math.max(0, Math.min(index, rules.length))
    const newRule: RuleItem = {
      type: preset?.type ?? "DOMAIN-SUFFIX",
      value: preset?.value ?? "",
      target: preset?.target ?? "DIRECT",
      ...(preset?.noResolve ? { noResolve: true } : {}),
    }
    const newRowId = createRuleRowId()
    const nextRules = [...rules.slice(0, safeIndex), newRule, ...rules.slice(safeIndex)]
    const nextRowIds = [...rowIds.slice(0, safeIndex), newRowId, ...rowIds.slice(safeIndex)]
    setRowIds(nextRowIds)
    setTrackedRules(nextRules)
    if (!NO_VALUE_TYPES.has(newRule.type)) {
      setPendingFocusRowId(newRowId)
    }
    onChange(nextRules)
  }

  const addRule = () => {
    if (isFiltering) setFilterQuery("")
    const lastRule = rules[rules.length - 1]
    const targetIndex =
      lastRule && NO_VALUE_TYPES.has(lastRule.type) ? rules.length - 1 : rules.length
    insertRuleAt(targetIndex)
  }

  const addMatchRule = () => {
    if (hasFallbackRule) return
    if (isFiltering) setFilterQuery("")
    const defaultTarget = groupTargets[0] ?? policies[0] ?? "DIRECT"
    insertRuleAt(rules.length, { type: "MATCH", value: "", target: defaultTarget })
  }

  const updateRule = (index: number, patch: Partial<RuleItem>) => {
    const nextRules = rules.map((r, i) => {
      if (i !== index) return r
      const next = { ...r, ...patch }
      if (patch.type !== undefined) next.type = patch.type.toUpperCase()
      if (NO_VALUE_TYPES.has(next.type)) next.value = ""
      if (!NO_RESOLVE_TYPES.has(next.type)) next.noResolve = false
      return next
    })
    setTrackedRules(nextRules)
    onChange(nextRules)
  }

  const deleteRule = (index: number) => {
    const nextRules = rules.filter((_, i) => i !== index)
    setRowIds(rowIds.filter((_, i) => i !== index))
    setTrackedRules(nextRules)
    onChange(nextRules)
  }

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const handleDragEnd = (event: DragEndEvent) => {
    setActiveDragId(null)
    if (isFiltering) return
    const { active, over } = event
    if (!over || active.id === over.id) return
    const oldIndex = rowIds.indexOf(String(active.id))
    const newIndex = rowIds.indexOf(String(over.id))
    if (oldIndex < 0 || newIndex < 0 || oldIndex >= rules.length || newIndex >= rules.length) {
      return
    }
    const nextRules = arrayMove(rules, oldIndex, newIndex)
    setRowIds(arrayMove(rowIds, oldIndex, newIndex))
    setTrackedRules(nextRules)
    onChange(nextRules)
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
          <ListFilter className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="text-[13px] font-semibold text-foreground">规则</span>
          <Badge variant="mono" className="tabular-nums">
            {rules.length}
          </Badge>
          {yamlSync.displayError ? (
            <Badge variant="destructive">YAML 有误</Badge>
          ) : !semanticValidation.ok ? (
            <Badge variant="warning" className="tabular-nums">
              {semanticValidation.errors.length} 项待修正
            </Badge>
          ) : null}
          <span className="ml-auto hidden truncate text-[11px] text-muted-foreground sm:inline">
            按顺序匹配，最后一条为兜底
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
            {/* 工具栏：搜索筛选 + 规则片段操作 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              {yamlSync.mode === "visual" && rules.length > 0 ? (
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <div className="relative w-full min-w-[180px] max-w-[260px]">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      value={filterQuery}
                      onChange={(e) => setFilterQuery(e.target.value)}
                      placeholder="筛选规则（类型、值或目标）…"
                      aria-label="筛选规则"
                      className="h-8 pl-8 pr-7 text-[12px]"
                    />
                    {isFiltering && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label="清空筛选"
                        onClick={() => setFilterQuery("")}
                        className="absolute right-1 top-1/2 h-6 w-6 -translate-y-1/2"
                      >
                        <X className="h-3 w-3" />
                      </Button>
                    )}
                  </div>
                  {isFiltering && (
                    <div className="flex items-center gap-1.5">
                      <Badge variant="secondary" className="tabular-nums">
                        匹配 {visibleEntries.length} / {rules.length}
                      </Badge>
                      <span className="text-[11px] text-muted-foreground">
                        筛选中暂不支持拖拽排序
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <div className="flex-1" />
              )}

              <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                {onApplySnippet && snippets && snippets.length > 0 && (
                  <Popover open={snippetOpen} onOpenChange={setSnippetOpen}>
                    <PopoverTrigger asChild>
                      <Button type="button" variant="outline" size="sm">
                        <Bookmark className="h-3.5 w-3.5" />
                        应用规则片段
                        <ChevronDown className="h-3 w-3 opacity-60" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent
                      align="end"
                      className="w-64 p-0"
                      onOpenAutoFocus={(e) => {
                        e.preventDefault()
                        snippetInputRef.current?.focus()
                      }}
                    >
                      <Command>
                        <CommandInput ref={snippetInputRef} placeholder="搜索规则片段…" />
                        <CommandList>
                          <CommandEmpty>未找到匹配片段</CommandEmpty>
                          <CommandGroup heading="规则片段">
                            {snippets.map((snippet) => (
                              <CommandItem
                                key={snippet.id}
                                value={snippet.name}
                                className="whitespace-nowrap text-[12px]"
                                onSelect={() => {
                                  yamlSync.clearDraft()
                                  onApplySnippet(snippet)
                                  setSnippetOpen(false)
                                }}
                              >
                                <span className="min-w-0 flex-1 truncate" title={snippet.name}>
                                  {snippet.name}
                                </span>
                                <Badge variant="mono" className="ml-2 shrink-0 tabular-nums">
                                  {snippet.rules.length} 条
                                </Badge>
                              </CommandItem>
                            ))}
                          </CommandGroup>
                        </CommandList>
                      </Command>
                    </PopoverContent>
                  </Popover>
                )}
                {onSaveSnippet && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={onSaveSnippet}
                    disabled={yamlSync.mode === "yaml" && Boolean(yamlSync.displayError)}
                  >
                    <BookmarkPlus className="h-3.5 w-3.5" />
                    保存为片段
                  </Button>
                )}
              </div>
            </div>

            {/* 校验告警 */}
            {danglingMatchIndex >= 0 && (
              <Alert variant="warning">
                <AlertTriangle />
                <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
                  <span>MATCH/FINAL 不在末尾，其后的规则不会生效</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-6 px-2 text-[11px]"
                    onClick={moveMatchToBottom}
                  >
                    移到末尾
                  </Button>
                </AlertDescription>
              </Alert>
            )}

            {yamlSync.mode === "visual" && otherSemanticWarnings.length > 0 && (
              <Alert variant="warning">
                <AlertTriangle />
                <AlertDescription className="space-y-0.5">
                  {otherSemanticWarnings.slice(0, 3).map((warning) => (
                    <p key={warning} className="break-words">
                      {warning}
                    </p>
                  ))}
                  {otherSemanticWarnings.length > 3 && (
                    <p className="text-[11px] text-muted-foreground">
                      还有 {otherSemanticWarnings.length - 3} 项待修正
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
                hint="每条一行（- TYPE,VALUE,TARGET），支持直接粘贴带 rules: 的 YAML"
                placeholder={"- DOMAIN-SUFFIX,google.com,Proxy\n- GEOIP,CN,DIRECT\n- MATCH,Proxy"}
              />
            ) : (
              <>
                {rules.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-md border border-dashed px-4 py-8 text-center">
                    <span className="flex h-9 w-9 items-center justify-center rounded-md border bg-muted/40">
                      <ListFilter className="h-4 w-4 text-muted-foreground" />
                    </span>
                    <p className="mt-2.5 text-[13px] font-medium text-foreground">暂无分流规则</p>
                    <p className="mt-1 text-[12px] text-muted-foreground">
                      规则按从上到下的顺序匹配，建议在末尾放置 MATCH 兜底规则
                    </p>
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                      <Button type="button" variant="outline" size="sm" onClick={addRule}>
                        <Plus className="h-3.5 w-3.5" />
                        添加规则
                      </Button>
                      <Button type="button" variant="ghost" size="sm" onClick={addMatchRule}>
                        <ShieldCheck className="h-3.5 w-3.5" />
                        添加兜底 (MATCH)
                      </Button>
                    </div>
                  </div>
                ) : visibleEntries.length === 0 ? (
                  <div className="flex flex-col items-center justify-center rounded-md border border-dashed px-4 py-8 text-center">
                    <p className="text-[12px] text-muted-foreground">
                      未找到包含 “{filterQuery.trim()}” 的规则
                    </p>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="mt-2"
                      onClick={() => setFilterQuery("")}
                    >
                      清空筛选
                    </Button>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-md border bg-muted/15">
                    <div className="hidden items-center gap-1.5 border-b bg-muted/40 px-2.5 py-1.5 text-[11px] font-medium text-muted-foreground sm:flex">
                      <span className="w-[42px] shrink-0 text-right pr-1">#</span>
                      <span className="w-40 shrink-0">类型</span>
                      <span className="min-w-0 flex-1">匹配值</span>
                      <span className="w-36 shrink-0">目标策略</span>
                      <span className="w-[68px] shrink-0 text-right">操作</span>
                    </div>
                    <DndContext
                      sensors={sensors}
                      collisionDetection={closestCenter}
                      onDragStart={(event) => setActiveDragId(String(event.active.id))}
                      onDragEnd={handleDragEnd}
                      onDragCancel={() => setActiveDragId(null)}
                    >
                      <ScrollArea className="max-h-[380px]">
                        <div className="p-1.5">
                          {!isFiltering && (
                            <RuleInsertSlot
                              onInsert={() => insertRuleAt(0)}
                              label="在最前面插入规则"
                              disabled={activeDragId !== null}
                            />
                          )}
                          <SortableContext
                            items={visibleEntries.map((entry) => entry.rowId)}
                            strategy={verticalListSortingStrategy}
                          >
                            <div className="space-y-0.5">
                              {visibleEntries.map((entry, visibleIndex) => (
                                <SortableRuleRow
                                  key={entry.rowId}
                                  rowId={entry.rowId}
                                  rule={entry.rule}
                                  index={entry.index}
                                  isLast={visibleIndex === visibleEntries.length - 1}
                                  isDraggingAny={activeDragId !== null}
                                  dragDisabled={isFiltering}
                                  shouldAutoFocus={pendingFocusRowId === entry.rowId}
                                  onAutoFocused={clearPendingFocus}
                                  policies={policies}
                                  groupTargets={groupTargets}
                                  isDanglingTarget={
                                    Boolean(entry.rule.target) && !validTargets.has(entry.rule.target)
                                  }
                                  providerNames={validProviderNames}
                                  hasProviderNames={ruleProviderNames !== undefined}
                                  onUpdate={updateRule}
                                  onInsertAt={insertRuleAt}
                                  onDelete={deleteRule}
                                />
                              ))}
                            </div>
                          </SortableContext>
                        </div>
                      </ScrollArea>
                    </DndContext>
                  </div>
                )}

                {rules.length > 0 && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button type="button" variant="outline" size="sm" onClick={addRule}>
                        <Plus className="h-3.5 w-3.5" />
                        添加规则
                      </Button>
                      {!hasFallbackRule && (
                        <Button type="button" variant="ghost" size="sm" onClick={addMatchRule}>
                          <ShieldCheck className="h-3.5 w-3.5" />
                          添加兜底 (MATCH)
                        </Button>
                      )}
                    </div>
                    <Badge variant={hasFallbackRule ? "secondary" : "outline"}>
                      {hasFallbackRule ? "已设兜底" : "未设兜底"}
                    </Badge>
                  </div>
                )}
              </>
            )}
          </CardContent>
        </>
      )}
    </Card>
  )
}

function RuleInsertSlot({
  onInsert,
  label,
  disabled,
}: {
  onInsert: () => void
  label: string
  disabled?: boolean
}) {
  return (
    <div
      className={cn(
        "group/insert relative flex h-2 w-full items-center hover:z-20 focus-within:z-20",
        disabled && "pointer-events-none opacity-0"
      )}
    >
      <button
        type="button"
        aria-label={label}
        disabled={disabled}
        onClick={onInsert}
        className="relative flex h-full w-full items-center justify-center focus:outline-none"
      >
        <span className="h-[1.5px] w-full rounded-full bg-primary/50 opacity-0 transition-opacity duration-150 group-hover/insert:opacity-100 group-focus-within/insert:opacity-100" />
        <span className="pointer-events-none absolute inline-flex items-center gap-0.5 rounded-full border border-primary/40 bg-background px-1.5 text-[10px] font-medium leading-4 text-primary opacity-0 shadow-sm transition-opacity duration-150 group-hover/insert:opacity-100 group-focus-within/insert:opacity-100">
          <Plus className="h-2.5 w-2.5" />
          插入
        </span>
      </button>
    </div>
  )
}

function SortableRuleRow({
  rowId,
  rule,
  index,
  isLast,
  isDraggingAny,
  dragDisabled,
  shouldAutoFocus,
  onAutoFocused,
  policies,
  groupTargets,
  isDanglingTarget,
  providerNames,
  hasProviderNames,
  onUpdate,
  onInsertAt,
  onDelete,
}: {
  rowId: string
  rule: RuleItem
  index: number
  isLast: boolean
  isDraggingAny: boolean
  dragDisabled: boolean
  shouldAutoFocus: boolean
  onAutoFocused: () => void
  policies: string[]
  groupTargets: string[]
  isDanglingTarget: boolean
  providerNames: string[]
  hasProviderNames: boolean
  onUpdate: (index: number, patch: Partial<RuleItem>) => void
  onInsertAt: (index: number) => void
  onDelete: (index: number) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: rowId,
    disabled: dragDisabled,
  })
  const style = { transform: CSS.Transform.toString(transform), transition }
  const valueInputRef = useRef<HTMLInputElement>(null)
  const noResolveId = `${rowId}-no-resolve`

  useEffect(() => {
    if (!shouldAutoFocus) return
    valueInputRef.current?.focus()
    valueInputRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" })
    onAutoFocused()
  }, [shouldAutoFocus, onAutoFocused])

  const isRuleSet = rule.type === "RULE-SET"
  const isNoValue = NO_VALUE_TYPES.has(rule.type)
  const insertTargetIndex = isNoValue ? index : index + 1
  const insertLabel = isNoValue ? "在上方插入规则" : "在下方插入规则"
  const isInvalidProviderRef =
    isRuleSet &&
    hasProviderNames &&
    rule.value.trim() !== "" &&
    !providerNames.includes(rule.value.trim())
  const hasRowError = isInvalidProviderRef || isDanglingTarget

  const ruleTypeOptions = useMemo<ComboboxOption[]>(() => {
    const options = RULE_TYPE_OPTIONS.map((t) => ({ value: t }))
    if (rule.type && !RULE_TYPE_OPTIONS.includes(rule.type)) {
      return [{ value: rule.type }, ...options]
    }
    return options
  }, [rule.type])

  const providerGroups = useMemo<ComboboxGroup[]>(
    () => [
      {
        label: "已有规则集",
        options: providerNames.map((name) => ({ value: name })),
      },
    ],
    [providerNames]
  )

  const targetGroups = useMemo<ComboboxGroup[]>(() => {
    const next: ComboboxGroup[] = []
    if (policies.length > 0) {
      next.push({ label: "策略", options: policies.map((t) => ({ value: t })) })
    }
    if (groupTargets.length > 0) {
      next.push({ label: "分组", options: groupTargets.map((t) => ({ value: t })) })
    }
    return next
  }, [policies, groupTargets])

  return (
    <div ref={setNodeRef} style={style} className={cn(isDragging && "opacity-50")}>
      <div
        className={cn(
          "flex flex-wrap items-center gap-1.5 rounded-md px-1 py-1 transition-colors hover:bg-muted/50",
          isNoValue && "bg-muted/35",
          hasRowError && "bg-destructive-soft/40 hover:bg-destructive-soft/55"
        )}
      >
        <div className="flex w-[42px] shrink-0 items-center justify-end gap-0.5">
          {dragDisabled ? (
            <span className="inline-flex h-5 w-4 items-center justify-center text-muted-foreground/25">
              <GripVertical className="h-3.5 w-3.5" />
            </span>
          ) : (
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  aria-label="拖拽排序规则"
                  {...attributes}
                  {...listeners}
                  className="inline-flex h-5 w-4 cursor-grab items-center justify-center rounded text-muted-foreground/50 transition-colors hover:text-muted-foreground active:cursor-grabbing"
                >
                  <GripVertical className="h-3.5 w-3.5" />
                </button>
              </TooltipTrigger>
              <TooltipContent>拖拽排序</TooltipContent>
            </Tooltip>
          )}
          <span className="w-5 text-right font-mono text-[10px] tabular-nums text-muted-foreground/70">
            {index + 1}
          </span>
        </div>

        <Combobox
          value={rule.type}
          onValueChange={(v) => onUpdate(index, { type: v })}
          options={ruleTypeOptions}
          size="sm"
          align="start"
          placeholder="选择类型"
          searchPlaceholder="搜索规则类型…"
          emptyText="未找到匹配类型"
          ariaLabel="规则类型"
          triggerClassName="w-36 shrink-0 px-2 font-mono text-[11px] sm:w-40"
          contentClassName="min-w-[220px]"
          itemClassName="font-mono text-[12px]"
        />

        <div className="order-last flex w-full min-w-0 items-center gap-1 sm:order-none sm:w-auto sm:flex-1">
          <Input
            ref={valueInputRef}
            className={cn(
              "h-8 flex-1 font-mono text-[11px]",
              isInvalidProviderRef && "border-destructive text-destructive"
            )}
            value={rule.value}
            disabled={isNoValue}
            onChange={(e) => onUpdate(index, { value: e.target.value })}
            placeholder={
              isNoValue
                ? "兜底规则无需填写值"
                : isRuleSet
                  ? "规则集名称"
                  : "值"
            }
            title={
              isInvalidProviderRef
                ? "该规则集名称不存在于 rule-providers 中"
                : undefined
            }
          />
          {isRuleSet && providerNames.length > 0 && (
            <Combobox
              value={rule.value}
              onValueChange={(v) => onUpdate(index, { value: v })}
              groups={providerGroups}
              align="end"
              searchPlaceholder="搜索规则集…"
              emptyText="未找到匹配规则集"
              contentClassName="min-w-[220px]"
              itemClassName="font-mono text-[12px]"
              trigger={
                <Button
                  type="button"
                  variant="outline"
                  size="icon-sm"
                  className="shrink-0"
                  title="选择已有规则集"
                  aria-label="选择已有规则集"
                >
                  <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              }
            />
          )}
          {NO_RESOLVE_TYPES.has(rule.type) && (
            <Tooltip>
              <TooltipTrigger asChild>
                <div className="flex shrink-0 items-center gap-1.5 rounded-md border bg-card px-2 h-8">
                  <Checkbox
                    id={noResolveId}
                    checked={!!rule.noResolve}
                    onCheckedChange={(checked) => onUpdate(index, { noResolve: checked === true })}
                  />
                  <Label
                    htmlFor={noResolveId}
                    className="cursor-pointer select-none whitespace-nowrap font-mono text-[10px] font-normal text-muted-foreground"
                  >
                    no-resolve
                  </Label>
                </div>
              </TooltipTrigger>
              <TooltipContent>匹配时不触发 DNS 解析</TooltipContent>
            </Tooltip>
          )}
        </div>

        <Combobox
          value={rule.target}
          onValueChange={(v) => onUpdate(index, { target: v })}
          groups={targetGroups}
          size="sm"
          align="end"
          placeholder="选择目标"
          searchPlaceholder="搜索策略或分组…"
          emptyText="未找到匹配目标"
          ariaLabel="目标策略或分组"
          title={isDanglingTarget ? `目标分组 "${rule.target}" 不存在` : undefined}
          triggerClassName={cn(
            "w-28 shrink-0 px-2 font-mono text-[11px] sm:w-36",
            isDanglingTarget && "border-destructive text-destructive"
          )}
          contentClassName="min-w-[200px]"
          itemClassName="font-mono text-[12px]"
        />

        <div className="flex w-[68px] shrink-0 items-center justify-end gap-0.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label={insertLabel}
                className="shrink-0 hover:bg-primary/10 hover:text-primary"
                onClick={() => onInsertAt(insertTargetIndex)}
              >
                <Plus className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>{insertLabel}</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="删除规则"
                className="shrink-0 hover:bg-destructive/10 hover:text-destructive"
                onClick={() => onDelete(index)}
              >
                <Trash2 className="h-3.5 w-3.5" />
              </Button>
            </TooltipTrigger>
            <TooltipContent>删除规则</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {!dragDisabled &&
        (isLast ? (
          <div className="h-1" />
        ) : (
          <RuleInsertSlot
            onInsert={() => onInsertAt(index + 1)}
            label="在此处插入规则"
            disabled={isDraggingAny}
          />
        ))}
    </div>
  )
}
