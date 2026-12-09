"use client"

import { useState, useMemo, useCallback, useEffect, useRef } from "react"
import { ChevronDown, ChevronRight, ListFilter, GripVertical, Trash2, Plus } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu"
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

  const moveMatchToBottom = () => {
    if (danglingMatchIndex < 0) return
    const rest = rules.filter((_, i) => i !== danglingMatchIndex)
    onChange([...rest, rules[danglingMatchIndex]])
  }

  const insertRuleAt = (index: number) => {
    const safeIndex = Math.max(0, Math.min(index, rules.length))
    const newRule: RuleItem = { type: "DOMAIN-SUFFIX", value: "", target: "DIRECT" }
    const newRowId = createRuleRowId()
    const nextRules = [...rules.slice(0, safeIndex), newRule, ...rules.slice(safeIndex)]
    const nextRowIds = [...rowIds.slice(0, safeIndex), newRowId, ...rowIds.slice(safeIndex)]
    setRowIds(nextRowIds)
    setTrackedRules(nextRules)
    setPendingFocusRowId(newRowId)
    onChange(nextRules)
  }

  const addRule = () => {
    const lastRule = rules[rules.length - 1]
    const targetIndex =
      lastRule && NO_VALUE_TYPES.has(lastRule.type) ? rules.length - 1 : rules.length
    insertRuleAt(targetIndex)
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
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <ListFilter className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="text-[13px] font-semibold text-foreground">规则</span>
          <Badge variant="mono">{rules.length}</Badge>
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
        <CardContent className="px-4 pb-4">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            {onApplySnippet && snippets && snippets.length > 0 && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button type="button" variant="outline" size="sm">
                    <ListFilter className="h-3.5 w-3.5" />
                    应用规则片段
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent className="max-h-64 w-56 overflow-y-auto">
                  <DropdownMenuLabel className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
                    规则片段
                  </DropdownMenuLabel>
                  {snippets.map((snippet) => (
                    <DropdownMenuItem
                      key={snippet.id}
                      className="text-[12px]"
                      onClick={() => {
                        yamlSync.clearDraft()
                        onApplySnippet(snippet)
                      }}
                    >
                      <span className="min-w-0 flex-1 truncate">{snippet.name}</span>
                      <span className="ml-2 shrink-0 font-mono text-[10px] text-muted-foreground">
                        {snippet.rules.length} 条
                      </span>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
            {onSaveSnippet && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={onSaveSnippet}
                disabled={yamlSync.mode === "yaml" && Boolean(yamlSync.displayError)}
              >
                <Plus className="h-3.5 w-3.5" />
                保存为片段
              </Button>
            )}
            {danglingMatchIndex >= 0 && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-warning/40 bg-warning-soft px-2 py-1 text-[11px] text-foreground">
                MATCH/FINAL 不在末尾，其后的规则不会生效
                <button
                  type="button"
                  className="font-medium underline underline-offset-2"
                  onClick={moveMatchToBottom}
                >
                  移到末尾
                </button>
              </span>
            )}
          </div>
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
              <DndContext
                sensors={sensors}
                collisionDetection={closestCenter}
                onDragStart={(event) => setActiveDragId(String(event.active.id))}
                onDragEnd={handleDragEnd}
                onDragCancel={() => setActiveDragId(null)}
              >
                <ScrollArea className="h-[240px] pr-4">
                  <div className="py-1.5">
                    {rules.length > 0 && (
                      <RuleInsertSlot
                        onInsert={() => insertRuleAt(0)}
                        label="在最前面插入规则"
                        disabled={activeDragId !== null}
                      />
                    )}
                    <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
                      <div>
                        {rules.map((rule, index) => {
                          const rowId = rowIds[index] ?? `fallback-rule-${index}`
                          return (
                            <SortableRuleRow
                              key={rowId}
                              rowId={rowId}
                              rule={rule}
                              index={index}
                              isLast={index === rules.length - 1}
                              isDraggingAny={activeDragId !== null}
                              shouldAutoFocus={pendingFocusRowId === rowId}
                              onAutoFocused={clearPendingFocus}
                              policies={policies}
                              groupTargets={groupTargets}
                              isDanglingTarget={Boolean(rule.target) && !validTargets.has(rule.target)}
                              providerNames={validProviderNames}
                              hasProviderNames={ruleProviderNames !== undefined}
                              onUpdate={updateRule}
                              onInsertAt={insertRuleAt}
                              onDelete={deleteRule}
                            />
                          )
                        })}
                      </div>
                    </SortableContext>
                  </div>
                </ScrollArea>
              </DndContext>
              <Button variant="outline" size="sm" className="mt-2 w-full" onClick={addRule}>
                <Plus />
                添加规则
              </Button>
            </>
          )}
        </CardContent>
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
        title={label}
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
  })
  const style = { transform: CSS.Transform.toString(transform), transition }
  const valueInputRef = useRef<HTMLInputElement>(null)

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

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(isDragging && "opacity-50")}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          aria-label="拖拽排序规则"
          {...attributes}
          {...listeners}
          className="shrink-0 px-0.5 text-muted-foreground/50 transition-colors hover:text-muted-foreground active:cursor-grabbing"
        >
          <GripVertical className="h-3.5 w-3.5" />
        </button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="w-28 shrink-0 justify-between px-2 font-mono text-[11px] sm:w-32"
            >
              <span className="truncate">{rule.type || "选择类型"}</span>
              <ChevronDown className="h-3 w-3 shrink-0 opacity-50" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-64 w-32 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={rule.type}
              onValueChange={(v) => onUpdate(index, { type: v })}
            >
              {RULE_TYPE_OPTIONS.map((t) => (
                <DropdownMenuRadioItem key={t} value={t} className="font-mono text-[11px]">
                  {t}
                </DropdownMenuRadioItem>
              ))}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>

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
            placeholder={isRuleSet ? "规则集名称" : "值"}
            title={
              isInvalidProviderRef
                ? "该规则集名称不存在于 rule-providers 中"
                : undefined
            }
          />
          {isRuleSet && providerNames.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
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
              </DropdownMenuTrigger>
              <DropdownMenuContent className="max-h-64 w-48 overflow-y-auto">
                <DropdownMenuLabel className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">
                  已有规则集
                </DropdownMenuLabel>
                <DropdownMenuRadioGroup
                  value={rule.value}
                  onValueChange={(v) => onUpdate(index, { value: v })}
                >
                  {providerNames.map((name) => (
                    <DropdownMenuRadioItem key={name} value={name} className="font-mono text-[11px]">
                      {name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="outline"
              className={cn(
                "w-28 shrink-0 justify-between px-2 font-mono text-[11px] sm:w-32",
                isDanglingTarget && "border-destructive text-destructive"
              )}
              title={isDanglingTarget ? `目标分组 "${rule.target}" 不存在` : undefined}
            >
              <span className="truncate">{rule.target || "选择目标"}</span>
              <ChevronDown className="h-3 w-3 opacity-50 shrink-0" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-64 w-32 overflow-y-auto">
            <DropdownMenuRadioGroup
              value={rule.target}
              onValueChange={(v) => onUpdate(index, { target: v })}
            >
              <DropdownMenuLabel className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">策略</DropdownMenuLabel>
              {policies.map((t) => (
                <DropdownMenuRadioItem key={t} value={t} className="font-mono text-[11px]">
                  {t}
                </DropdownMenuRadioItem>
              ))}
              {groupTargets.length > 0 && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-[11px] uppercase tracking-[0.08em] text-muted-foreground">分组</DropdownMenuLabel>
                  {groupTargets.map((t) => (
                    <DropdownMenuRadioItem key={t} value={t} className="font-mono text-[11px]">
                      {t}
                    </DropdownMenuRadioItem>
                  ))}
                </>
              )}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        {NO_RESOLVE_TYPES.has(rule.type) && (
          <label className="flex shrink-0 cursor-pointer select-none items-center gap-1 font-mono text-[11px] text-muted-foreground">
            <Checkbox
              checked={!!rule.noResolve}
              onCheckedChange={(checked) => onUpdate(index, { noResolve: checked === true })}
            />
            no-resolve
          </label>
        )}
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={insertLabel}
            title={insertLabel}
            className="shrink-0 hover:bg-primary/10 hover:text-primary"
            onClick={() => onInsertAt(insertTargetIndex)}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="删除规则"
            title="删除规则"
            className="shrink-0 hover:bg-destructive/10 hover:text-destructive"
            onClick={() => onDelete(index)}
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      </div>
      {isLast ? (
        <div className="h-2" />
      ) : (
        <RuleInsertSlot
          onInsert={() => onInsertAt(index + 1)}
          label="在此处插入规则"
          disabled={isDraggingAny}
        />
      )}
    </div>
  )
}
