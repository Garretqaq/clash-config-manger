"use client"

import { useState, useMemo } from "react"
import { ChevronDown, ChevronRight, ListFilter, GripVertical, Trash2, Plus } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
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
import type { RuleItem } from "@/lib/clash-rules"

const RULE_TYPES = [
  "DOMAIN",
  "DOMAIN-SUFFIX",
  "DOMAIN-KEYWORD",
  "GEOSITE",
  "IP-CIDR",
  "IP-CIDR6",
  "SRC-IP-CIDR",
  "IP-ASN",
  "GEOIP",
  "RULE-SET",
  "DST-PORT",
  "PROCESS-NAME",
  "MATCH",
  "FINAL",
]
const NO_VALUE_TYPES = new Set(["MATCH", "FINAL"])
const NO_RESOLVE_TYPES = new Set(["IP-CIDR", "IP-CIDR6", "IP-ASN", "GEOIP", "RULE-SET"])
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
}: {
  rules: RuleItem[]
  onChange: (rules: RuleItem[]) => void
  ruleTargets: string[]
  ruleProviderNames?: string[]
}) {
  const [expanded, setExpanded] = useState(false)
  const [trackedRules, setTrackedRules] = useState(rules)
  const [rowIds, setRowIds] = useState<string[]>(() => rules.map(() => createRuleRowId()))

  if (rules !== trackedRules) {
    setTrackedRules(rules)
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

  const addRule = () => {
    const nextRules = [...rules, { type: "DOMAIN-SUFFIX", value: "", target: "DIRECT" }]
    setRowIds([...rowIds, createRuleRowId()])
    setTrackedRules(nextRules)
    onChange(nextRules)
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
      <CardHeader className="pb-3 cursor-pointer select-none" onClick={() => setExpanded((v) => !v)}>
        <CardTitle className="text-base flex items-center gap-2">
          {expanded ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
          <ListFilter className="h-4 w-4 text-primary" />
          规则配置
          <Badge variant="secondary" className="ml-1">{rules.length}</Badge>
        </CardTitle>
      </CardHeader>
      {expanded && (
        <CardContent>
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
            onDragCancel={() => {}}
          >
            <ScrollArea className="h-[240px] pr-4">
              <SortableContext items={rowIds} strategy={verticalListSortingStrategy}>
                <div className="space-y-1">
                  {rules.map((rule, index) => {
                    const rowId = rowIds[index] ?? `fallback-rule-${index}`
                    return (
                      <SortableRuleRow
                        key={rowId}
                        rowId={rowId}
                        rule={rule}
                        index={index}
                        policies={policies}
                        groupTargets={groupTargets}
                        isDanglingTarget={Boolean(rule.target) && !validTargets.has(rule.target)}
                        providerNames={validProviderNames}
                        hasProviderNames={ruleProviderNames !== undefined}
                        onUpdate={updateRule}
                        onDelete={deleteRule}
                      />
                    )
                  })}
                </div>
              </SortableContext>
            </ScrollArea>
          </DndContext>
          <Button type="button" variant="outline" size="sm" className="mt-2 w-full" onClick={addRule}>
            <Plus className="h-4 w-4 mr-2" />
            添加规则
          </Button>
        </CardContent>
      )}
    </Card>
  )
}

function SortableRuleRow({
  rowId,
  rule,
  index,
  policies,
  groupTargets,
  isDanglingTarget,
  providerNames,
  hasProviderNames,
  onUpdate,
  onDelete,
}: {
  rowId: string
  rule: RuleItem
  index: number
  policies: string[]
  groupTargets: string[]
  isDanglingTarget: boolean
  providerNames: string[]
  hasProviderNames: boolean
  onUpdate: (index: number, patch: Partial<RuleItem>) => void
  onDelete: (index: number) => void
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: rowId,
  })
  const style = { transform: CSS.Transform.toString(transform), transition }

  const isRuleSet = rule.type === "RULE-SET"
  const isInvalidProviderRef =
    isRuleSet &&
    hasProviderNames &&
    rule.value.trim() !== "" &&
    !providerNames.includes(rule.value.trim())

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn("flex items-center gap-1.5", isDragging && "opacity-50")}
    >
      <button
        type="button"
        aria-label="拖拽排序规则"
        {...attributes}
        {...listeners}
        className="cursor-grab active:cursor-grabbing text-muted-foreground hover:text-foreground shrink-0 px-0.5"
      >
        <GripVertical className="h-3.5 w-3.5" />
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            className="w-36 h-8 justify-between font-mono text-xs shrink-0"
          >
            <span className="truncate">{rule.type || "选择类型"}</span>
            <ChevronDown className="h-3 w-3 opacity-50 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-60 overflow-y-auto w-36">
          <DropdownMenuRadioGroup
            value={rule.type}
            onValueChange={(v) => onUpdate(index, { type: v })}
          >
            {RULE_TYPES.map((t) => (
              <DropdownMenuRadioItem key={t} value={t} className="text-xs font-mono">
                {t}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="flex-1 flex items-center gap-1 min-w-0">
        <Input
          className={cn(
            "flex-1 h-8 font-mono text-xs",
            isInvalidProviderRef && "border-destructive text-destructive"
          )}
          value={rule.value}
          disabled={NO_VALUE_TYPES.has(rule.type)}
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
                size="icon"
                className="h-8 w-8 shrink-0"
                title="选择已有规则集"
                aria-label="选择已有规则集"
              >
                <ChevronDown className="h-3.5 w-3.5" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="max-h-60 overflow-y-auto w-48">
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                已有规则集
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={rule.value}
                onValueChange={(v) => onUpdate(index, { value: v })}
              >
                {providerNames.map((name) => (
                  <DropdownMenuRadioItem key={name} value={name} className="text-xs font-mono">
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
              "w-36 h-8 justify-between font-mono text-xs shrink-0",
              isDanglingTarget && "border-destructive text-destructive"
            )}
            title={isDanglingTarget ? `目标分组 "${rule.target}" 不存在` : undefined}
          >
            <span className="truncate">{rule.target || "选择目标"}</span>
            <ChevronDown className="h-3 w-3 opacity-50 shrink-0" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="max-h-60 overflow-y-auto w-36">
          <DropdownMenuRadioGroup
            value={rule.target}
            onValueChange={(v) => onUpdate(index, { target: v })}
          >
            <DropdownMenuLabel className="text-xs text-muted-foreground">策略</DropdownMenuLabel>
            {policies.map((t) => (
              <DropdownMenuRadioItem key={t} value={t} className="text-xs font-mono">
                {t}
              </DropdownMenuRadioItem>
            ))}
            {groupTargets.length > 0 && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs text-muted-foreground">分组</DropdownMenuLabel>
                {groupTargets.map((t) => (
                  <DropdownMenuRadioItem key={t} value={t} className="text-xs font-mono">
                    {t}
                  </DropdownMenuRadioItem>
                ))}
              </>
            )}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      {NO_RESOLVE_TYPES.has(rule.type) && (
        <label className="flex items-center gap-1 shrink-0 cursor-pointer select-none text-xs font-mono text-muted-foreground">
          <Checkbox
            checked={!!rule.noResolve}
            onChange={(e) => onUpdate(index, { noResolve: e.target.checked })}
          />
          no-resolve
        </label>
      )}
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label="删除规则"
        className="h-7 w-7 shrink-0 text-muted-foreground hover:text-destructive"
        onClick={() => onDelete(index)}
      >
        <Trash2 className="h-3.5 w-3.5" />
      </Button>
    </div>
  )
}
