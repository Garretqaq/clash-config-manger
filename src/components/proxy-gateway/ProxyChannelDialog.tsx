"use client"

import { useEffect, useMemo, useRef, useState } from "react"
import {
  ArrowUpDown,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Eye,
  EyeOff,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Square,
  Trash2,
  X,
} from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useAuth } from "@/contexts/AuthContext"
import { showToast } from "@/components/ui/toast"
import {
  extractNodeTestResult,
  formatRelativeTestTime,
  getLatencyTone,
  getMethodLabel,
  getShortErrorLabel,
  loadNodeTestSettings,
  normalizeStreamTestResult,
  sortNodesByTestResult,
  summarizeNodeTestResults,
} from "@/lib/node-test-utils"
import { cn } from "@/lib/utils"
import {
  MAX_CHAIN_HOPS,
  PROXY_CHANNEL_PROTOCOL_LABELS,
  PROXY_DIRECT_NODE_ID,
  PROXY_DIRECT_NODE_NAME,
  PROXY_STRATEGY_LABELS,
  type Group,
  type NodeTestResultInfo,
  type ProxyChainHop,
  type ProxyChannel,
  type ProxyChannelProtocol,
  type ProxyChannelStrategy,
  type ProxyLoadBalanceStrategy,
  type ProxyNode,
  type ProxyRuntimeStatus,
} from "@/lib/types"

/** Radix Select 的 value 不允许空字符串，分别表示「未选择跳点」和「默认 hash-key」 */
const NO_HOP_TARGET = "__none__"
const DEFAULT_HASH_KEY = "__default__"
const TEST_BATCH_SIZE = 100
/** 运行态测速结果覆盖陈旧 DB 记录的时间阈值（5 分钟） */
const RUNTIME_PREFER_FRESH_MS = 5 * 60 * 1000

type ChecklistStatusFilter = "all" | "connected" | "failed" | "untested" | "selected"

interface HopForm {
  kind: "node" | "group"
  targetId: string
  filter: string
  excludeFilter: string
}

interface ChannelForm {
  name: string
  enabled: boolean
  remark: string
  accessMode: "gateway" | "standalone"
  username: string
  password: string
  listenAddress: string
  listenPort: string
  protocol: ProxyChannelProtocol
  strategy: ProxyChannelStrategy
  loadBalanceStrategy: ProxyLoadBalanceStrategy
  hashKey: string
  nodeIds: string[]
  groupIds: string[]
  blockedNodeIds: string[]
  filter: string
  excludeFilter: string
  probeUrl: string
  probeInterval: string
  hops: HopForm[]
}

const EMPTY_FORM: ChannelForm = {
  name: "",
  enabled: true,
  remark: "",
  accessMode: "gateway",
  username: "",
  password: "",
  listenAddress: "127.0.0.1",
  listenPort: "10809",
  protocol: "mixed",
  strategy: "manual",
  loadBalanceStrategy: "round-robin",
  hashKey: "",
  nodeIds: [],
  groupIds: [],
  blockedNodeIds: [],
  filter: "",
  excludeFilter: "",
  probeUrl: "https://www.gstatic.com/generate_204",
  probeInterval: "300",
  hops: [],
}

function hopToForm(hop: ProxyChainHop): HopForm {
  return {
    kind: hop.groupId ? "group" : "node",
    targetId: hop.groupId ?? hop.nodeId ?? "",
    filter: hop.filter ?? "",
    excludeFilter: hop.excludeFilter ?? "",
  }
}

function channelToForm(channel: ProxyChannel): ChannelForm {
  return {
    name: channel.name,
    enabled: channel.enabled,
    remark: channel.remark,
    accessMode: channel.accessMode,
    username: channel.username,
    password: "",
    listenAddress: channel.listenAddress || "127.0.0.1",
    listenPort: channel.listenPort ? String(channel.listenPort) : "10809",
    protocol: channel.protocol,
    strategy: channel.strategy,
    loadBalanceStrategy: channel.loadBalanceStrategy,
    hashKey: channel.hashKey,
    nodeIds: channel.nodeIds,
    groupIds: channel.groupIds,
    blockedNodeIds: channel.blockedNodeIds,
    filter: channel.filter,
    excludeFilter: channel.excludeFilter,
    probeUrl: channel.probeUrl,
    probeInterval: String(channel.probeInterval),
    hops: channel.chainHops.map(hopToForm),
  }
}

function formToPayload(form: ChannelForm) {
  return {
    name: form.name.trim(),
    enabled: form.enabled,
    remark: form.remark.trim(),
    accessMode: form.accessMode,
    username: form.username.trim(),
    ...(form.password ? { password: form.password } : {}),
    listenAddress: form.listenAddress.trim(),
    listenPort: form.accessMode === "standalone" ? Number(form.listenPort) : null,
    protocol: form.protocol,
    strategy: form.strategy,
    loadBalanceStrategy: form.loadBalanceStrategy,
    hashKey: form.hashKey.trim(),
    nodeIds: form.nodeIds,
    groupIds: form.groupIds,
    blockedNodeIds: form.blockedNodeIds,
    filter: form.filter.trim(),
    excludeFilter: form.excludeFilter.trim(),
    chainHops: form.hops
      .filter((hop) => hop.targetId)
      .map((hop) => ({
        ...(hop.kind === "node" ? { nodeId: hop.targetId } : { groupId: hop.targetId }),
        ...(hop.filter.trim() ? { filter: hop.filter.trim() } : {}),
        ...(hop.excludeFilter.trim() ? { excludeFilter: hop.excludeFilter.trim() } : {}),
      })),
    probeUrl: form.probeUrl.trim(),
    probeInterval: Number(form.probeInterval),
  }
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown }
    return typeof data.error === "string" && data.error ? data.error : fallback
  } catch {
    return fallback
  }
}

interface NodeSection {
  id: string
  name: string
  nodes: ProxyNode[]
}

/** 按分组给节点分节：分组按排序权重排列，未分组或已失效分组的节点放最后 */
function groupNodesByGroup(nodes: ProxyNode[], groups: Group[]): NodeSection[] {
  const orderedGroups = [...groups].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
  )
  const buckets = new Map<string, ProxyNode[]>(orderedGroups.map((group) => [group.id, []]))
  const ungrouped: ProxyNode[] = []
  for (const node of nodes) {
    const bucket = node.groupId ? buckets.get(node.groupId) : undefined
    if (bucket) bucket.push(node)
    else ungrouped.push(node)
  }
  const sections = orderedGroups
    .map((group) => ({ id: group.id, name: group.name, nodes: buckets.get(group.id) ?? [] }))
    .filter((section) => section.nodes.length > 0)
  if (ungrouped.length > 0) {
    sections.push({ id: "__ungrouped__", name: "未分组", nodes: ungrouped })
  }
  return sections
}

interface NodeVisualStatus {
  dotClass: string
  shortText: string
  pillClass: string
  titleText: string
  mutedName: boolean
}

function getNodeVisualStatus(
  info: NodeTestResultInfo | undefined,
  isTesting: boolean
): NodeVisualStatus {
  if (isTesting) {
    return {
      dotClass: "bg-[hsl(var(--warning))]",
      shortText: "测速中",
      pillClass: "bg-warning-soft",
      titleText: "正在测试节点连通性与延迟…",
      mutedName: false,
    }
  }
  if (!info) {
    return {
      dotClass: "bg-muted-foreground/35",
      shortText: "未测速",
      pillClass: "text-muted-foreground",
      titleText: "尚未测速",
      mutedName: false,
    }
  }
  const relativeTime = formatRelativeTestTime(info.testedAt)
  const timeSuffix = relativeTime ? ` · ${relativeTime}` : ""
  if (info.status === "connected") {
    const latencyLabel = typeof info.latency === "number" ? `${info.latency}ms` : "可用"
    const tone = getLatencyTone(info.latency)
    return {
      dotClass: "bg-[hsl(var(--success))]",
      shortText: latencyLabel,
      pillClass: tone === "fast" ? "bg-success-soft" : "bg-warning-soft",
      titleText: `${getMethodLabel(info.method)} ${latencyLabel}${timeSuffix}`,
      mutedName: false,
    }
  }
  if (info.status === "unsupported") {
    return {
      dotClass: "bg-[hsl(var(--warning))]",
      shortText: "不支持",
      pillClass: "bg-warning-soft",
      titleText: `${info.error || "暂不支持在线测速"}${timeSuffix}`,
      mutedName: true,
    }
  }
  const errorLabel = getShortErrorLabel(info.error)
  return {
    dotClass: "bg-destructive",
    shortText: errorLabel,
    pillClass: "bg-destructive-soft",
    titleText: `${info.error || "节点不可达"}${timeSuffix}`,
    mutedName: true,
  }
}

function buildNodeTooltip(node: ProxyNode, visual: NodeVisualStatus): string {
  const parts = [`${node.name} (${node.type})`]
  if (node.server) {
    parts.push(`${node.server}:${node.port}`)
  }
  parts.push(visual.titleText)
  return parts.join(" · ")
}

interface NodeChecklistProps {
  title: string
  nodes: ProxyNode[]
  groups: Group[]
  selected: string[]
  testResults: Record<string, NodeTestResultInfo>
  testingIds: Set<string>
  testProgress: { completed: number; total: number } | null
  maxHeightClass: string
  onToggle: (nodeId: string, checked: boolean) => void
  onBatchToggle: (nodeIds: string[], checked: boolean) => void
  onTestNodes: (nodeIds: string[]) => void
  onStopTest: () => void
}

/** 按分组分节展示的节点多选列表（含可用性/延迟可视化、筛选排序与流式测速） */
function NodeChecklist({
  title,
  nodes,
  groups,
  selected,
  testResults,
  testingIds,
  testProgress,
  maxHeightClass,
  onToggle,
  onBatchToggle,
  onTestNodes,
  onStopTest,
}: NodeChecklistProps) {
  const [keyword, setKeyword] = useState("")
  const [statusFilter, setStatusFilter] = useState<ChecklistStatusFilter>("all")
  const [sortByLatency, setSortByLatency] = useState(false)
  const [collapsedSectionIds, setCollapsedSectionIds] = useState<Set<string>>(() => new Set())

  const toggleSectionCollapse = (sectionId: string) => {
    setCollapsedSectionIds((prev) => {
      const next = new Set(prev)
      if (next.has(sectionId)) next.delete(sectionId)
      else next.add(sectionId)
      return next
    })
  }

  const selectedSet = useMemo(() => new Set(selected), [selected])
  const groupNameById = useMemo(
    () => new Map(groups.map((group) => [group.id, group.name])),
    [groups]
  )
  const nodeById = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes])

  const selectedNormalNodes = useMemo(
    () =>
      selected
        .filter((id) => id !== PROXY_DIRECT_NODE_ID)
        .map((id) => nodeById.get(id))
        .filter((node): node is ProxyNode => Boolean(node)),
    [selected, nodeById]
  )
  const selectedNormalIds = useMemo(
    () => selected.filter((id) => id !== PROXY_DIRECT_NODE_ID),
    [selected]
  )
  const validSelectedCount =
    nodes.length === 0 ? selectedNormalIds.length : selectedNormalNodes.length
  const effectiveStatusFilter: ChecklistStatusFilter =
    statusFilter === "selected" && validSelectedCount === 0 ? "all" : statusFilter

  const summary = useMemo(
    () => summarizeNodeTestResults(nodes, testResults),
    [nodes, testResults]
  )
  const unavailableCount = summary.failed + summary.unsupported

  const matchedNodes = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    return nodes.filter((node) => {
      if (effectiveStatusFilter === "connected" && testResults[node.id]?.status !== "connected") {
        return false
      }
      if (effectiveStatusFilter === "failed") {
        const st = testResults[node.id]?.status
        if (st !== "failed" && st !== "unsupported") return false
      }
      if (effectiveStatusFilter === "untested" && testResults[node.id]) {
        return false
      }
      if (effectiveStatusFilter === "selected" && !selectedSet.has(node.id)) {
        return false
      }
      if (!kw) return true
      const groupName = node.groupId ? groupNameById.get(node.groupId) ?? "" : ""
      return `${node.name} ${node.server} ${node.type} ${groupName}`.toLowerCase().includes(kw)
    })
  }, [nodes, keyword, effectiveStatusFilter, testResults, selectedSet, groupNameById])

  const sections = useMemo(() => {
    const grouped = groupNodesByGroup(matchedNodes, groups)
    if (!sortByLatency) return grouped
    return grouped.map((section) => ({
      ...section,
      nodes: sortNodesByTestResult(section.nodes, testResults),
    }))
  }, [matchedNodes, groups, sortByLatency, testResults])

  const allSectionsCollapsed =
    sections.length > 0 && sections.every((section) => collapsedSectionIds.has(section.id))

  const handleToggleAllSections = () => {
    if (allSectionsCollapsed) {
      setCollapsedSectionIds(new Set())
      return
    }
    setCollapsedSectionIds(new Set(sections.map((section) => section.id)))
  }

  const visibleNodeIds = useMemo(() => matchedNodes.map((node) => node.id), [matchedNodes])
  const visibleConnectedIds = useMemo(
    () =>
      matchedNodes
        .filter((node) => testResults[node.id]?.status === "connected")
        .map((node) => node.id),
    [matchedNodes, testResults]
  )

  const isTesting = testingIds.size > 0
  const hasFilter = keyword.trim() !== "" || effectiveStatusFilter !== "all"

  const filterOptions: Array<{
    key: ChecklistStatusFilter
    label: string
    count: number
    toneClass?: string
  }> = [
    { key: "all", label: "全部", count: summary.total },
    { key: "connected", label: "可用", count: summary.connected, toneClass: "text-success" },
    { key: "failed", label: "不可用", count: unavailableCount, toneClass: "text-destructive" },
    { key: "untested", label: "未测速", count: summary.untested },
    ...(validSelectedCount > 0
      ? [{ key: "selected" as const, label: "已选", count: validSelectedCount }]
      : []),
  ]

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Label className="text-[12px] font-medium">{title}</Label>
          {validSelectedCount > 0 && (
            <span className="rounded bg-primary-soft px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums">
              已选 {validSelectedCount}
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3 w-3 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-7 w-44 pl-6 pr-6 text-[11px]"
              value={keyword}
              onChange={(e) => {
                const nextKeyword = e.target.value
                if (!keyword.trim() && nextKeyword.trim() && collapsedSectionIds.size > 0) {
                  setCollapsedSectionIds(new Set())
                }
                setKeyword(nextKeyword)
              }}
              placeholder="搜索名称 / 地址 / 分组"
            />
            {keyword && (
              <button
                type="button"
                aria-label="清空搜索"
                onClick={() => setKeyword("")}
                className="absolute right-1.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              >
                <X className="h-3 w-3" />
              </button>
            )}
          </div>

          <Button
            type="button"
            variant={sortByLatency ? "secondary" : "outline"}
            size="sm"
            className={cn(
              "h-7 gap-1 px-2 text-[11px]",
              sortByLatency && "border-primary/40 bg-primary/10 text-primary"
            )}
            onClick={() => setSortByLatency((prev) => !prev)}
            title="按可用状态与延迟升序排列"
          >
            <ArrowUpDown className="h-3 w-3" />
            按延迟
          </Button>

          {isTesting ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 border-destructive/40 px-2 text-[11px] text-destructive hover:bg-destructive/10"
              onClick={onStopTest}
            >
              <Square className="h-2.5 w-2.5 fill-current" />
              停止
              {testProgress && (
                <span className="font-mono tabular-nums">
                  ({testProgress.completed}/{testProgress.total})
                </span>
              )}
            </Button>
          ) : (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 gap-1 px-2 text-[11px]"
              disabled={visibleNodeIds.length === 0}
              onClick={() => onTestNodes(visibleNodeIds)}
            >
              <RefreshCw className="h-3 w-3" />
              {hasFilter
                ? `测速当前 (${visibleNodeIds.length})`
                : `一键测速 (${nodes.length})`}
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1">
          {filterOptions.map((item) => {
            const active = effectiveStatusFilter === item.key
            return (
              <button
                key={item.key}
                type="button"
                onClick={() => {
                  if (item.key === "selected" && collapsedSectionIds.size > 0) {
                    setCollapsedSectionIds(new Set())
                  }
                  setStatusFilter(item.key)
                }}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md border px-2 py-0.5 text-[11px] transition-colors",
                  active
                    ? "border-primary/40 bg-primary/10 font-medium text-primary"
                    : "border-border/70 bg-background text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <span className={cn(!active && item.toneClass)}>{item.label}</span>
                <span className="font-mono text-[10px] tabular-nums opacity-80">
                  {item.count}
                </span>
              </button>
            )
          })}
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          {sections.length > 1 && (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-muted-foreground hover:text-foreground hover:underline"
              onClick={handleToggleAllSections}
            >
              {allSectionsCollapsed ? (
                <>
                  <ChevronsUpDown className="h-3 w-3" />
                  全部展开
                </>
              ) : (
                <>
                  <ChevronsDownUp className="h-3 w-3" />
                  全部折叠
                </>
              )}
            </button>
          )}
          {visibleConnectedIds.length > 0 && (
            <button
              type="button"
              className="inline-flex items-center gap-1 text-primary hover:underline"
              onClick={() => onBatchToggle(visibleConnectedIds, true)}
            >
              <CheckCheck className="h-3 w-3" />
              全选可用 ({visibleConnectedIds.length})
            </button>
          )}
          {selectedNormalIds.length > 0 && (
            <button
              type="button"
              className="text-muted-foreground hover:text-foreground hover:underline"
              onClick={() => {
                onBatchToggle(selectedNormalIds, false)
                if (statusFilter === "selected") setStatusFilter("all")
              }}
            >
              清空已选
            </button>
          )}
        </div>
      </div>

      {selectedNormalNodes.length > 0 && (
        <div className="rounded-md border border-border/70 bg-background/80 p-1.5">
          <div className="flex max-h-20 flex-wrap gap-1 overflow-y-auto">
            {selectedNormalNodes.map((node) => {
              const info = testResults[node.id]
              const visual = getNodeVisualStatus(info, testingIds.has(node.id))
              return (
                <span
                  key={node.id}
                  title={buildNodeTooltip(node, visual)}
                  className="inline-flex max-w-full items-center gap-1 rounded border border-border/70 bg-muted/35 px-1.5 py-0.5 text-[11px]"
                >
                  <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", visual.dotClass)} />
                  <span className="max-w-[132px] truncate text-foreground">{node.name}</span>
                  {info && (
                    <span
                      className={cn(
                        "shrink-0 rounded px-1 font-mono text-[10px] tabular-nums",
                        visual.pillClass
                      )}
                    >
                      {visual.shortText}
                    </span>
                  )}
                  <button
                    type="button"
                    aria-label={`移除 ${node.name}`}
                    onClick={() => onToggle(node.id, false)}
                    className="ml-0.5 inline-flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                  >
                    <X className="h-2.5 w-2.5" />
                  </button>
                </span>
              )
            })}
          </div>
        </div>
      )}

      <ScrollArea className={`${maxHeightClass} rounded-md border bg-background`}>
        {sections.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-1.5 py-8 text-center">
            <p className="text-[12px] text-muted-foreground">
              {nodes.length === 0 ? "暂无可用节点" : "没有符合当前条件的节点"}
            </p>
            {hasFilter && (
              <button
                type="button"
                className="text-[11px] text-primary hover:underline"
                onClick={() => {
                  setKeyword("")
                  setStatusFilter("all")
                }}
              >
                重置搜索与筛选
              </button>
            )}
          </div>
        ) : (
          <div className="divide-y">
            {sections.map((section) => {
              const sectionSelectedCount = section.nodes.filter((node) =>
                selectedSet.has(node.id)
              ).length
              const allSelected =
                section.nodes.length > 0 && sectionSelectedCount === section.nodes.length
              const someSelected = sectionSelectedCount > 0 && !allSelected
              const isCollapsed = collapsedSectionIds.has(section.id)
              const sectionConnectedIds = section.nodes
                .filter((node) => testResults[node.id]?.status === "connected")
                .map((node) => node.id)
              const sectionTestedCount = section.nodes.filter((node) =>
                Boolean(testResults[node.id])
              ).length

              return (
                <div key={section.id} className="p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-2">
                      <Checkbox
                        checked={allSelected ? true : someSelected ? "indeterminate" : false}
                        aria-label={`全选分组 ${section.name}`}
                        onCheckedChange={() =>
                          onBatchToggle(
                            section.nodes.map((node) => node.id),
                            !allSelected
                          )
                        }
                      />
                      <button
                        type="button"
                        onClick={() => toggleSectionCollapse(section.id)}
                        aria-expanded={!isCollapsed}
                        aria-label={
                          isCollapsed ? `展开分组 ${section.name}` : `折叠分组 ${section.name}`
                        }
                        className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-0.5 text-left transition-colors hover:bg-muted/50"
                      >
                        {isCollapsed ? (
                          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        ) : (
                          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                        )}
                        <span className="truncate text-[11.5px] font-medium text-foreground">
                          {section.name}
                        </span>
                        {sectionSelectedCount > 0 && (
                          <span className="shrink-0 rounded bg-primary-soft px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums">
                            已选 {sectionSelectedCount}
                          </span>
                        )}
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-muted-foreground">
                          {sectionTestedCount > 0
                            ? `可用 ${sectionConnectedIds.length} / ${section.nodes.length}`
                            : `（${section.nodes.length}）`}
                        </span>
                      </button>
                    </div>

                    <div className="flex shrink-0 items-center gap-2 text-[11px]">
                      {sectionConnectedIds.length > 0 && (
                        <button
                          type="button"
                          className="text-primary hover:underline"
                          onClick={() => onBatchToggle(sectionConnectedIds, true)}
                        >
                          选可用
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={isTesting}
                        className="text-muted-foreground hover:text-foreground hover:underline disabled:cursor-not-allowed disabled:opacity-50"
                        onClick={() => onTestNodes(section.nodes.map((node) => node.id))}
                      >
                        测速
                      </button>
                    </div>
                  </div>

                  {!isCollapsed && (
                    <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
                      {section.nodes.map((node) => {
                        const isSelected = selectedSet.has(node.id)
                        const nodeTesting = testingIds.has(node.id)
                        const info = testResults[node.id]
                        const visual = getNodeVisualStatus(info, nodeTesting)

                        return (
                          <div
                            key={node.id}
                            className={cn(
                              "group flex items-center gap-1.5 rounded-md border px-2 py-1.5 text-[12px] transition-colors",
                              isSelected
                                ? "border-primary/40 bg-primary/[0.06]"
                                : "border-border/60 bg-background hover:border-border hover:bg-muted/35"
                            )}
                          >
                            <label
                              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5"
                              title={buildNodeTooltip(node, visual)}
                            >
                              <Checkbox
                                checked={isSelected}
                                onCheckedChange={(checked) => onToggle(node.id, checked === true)}
                              />
                              <span
                                className={cn("h-1.5 w-1.5 shrink-0 rounded-full", visual.dotClass)}
                              />
                              <span
                                className={cn(
                                  "truncate",
                                  visual.mutedName && !isSelected
                                    ? "text-muted-foreground"
                                    : "text-foreground"
                                )}
                              >
                                {node.name}
                              </span>
                            </label>

                            <div className="flex shrink-0 items-center gap-1">
                              {nodeTesting ? (
                                <span
                                  className="inline-flex items-center gap-1 rounded bg-warning-soft px-1.5 py-0.5 text-[10px]"
                                  title={visual.titleText}
                                >
                                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                </span>
                              ) : info ? (
                                <span
                                  title={visual.titleText}
                                  className={cn(
                                    "inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums",
                                    visual.pillClass
                                  )}
                                >
                                  {visual.shortText}
                                </span>
                              ) : (
                                <span
                                  title={visual.titleText}
                                  className="text-[10px] text-muted-foreground/70"
                                >
                                  未测速
                                </span>
                              )}

                              <button
                                type="button"
                                disabled={isTesting}
                                aria-label={`测速 ${node.name}`}
                                title="测速此节点"
                                onClick={() => onTestNodes([node.id])}
                                className="inline-flex h-5 w-5 items-center justify-center rounded text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100 disabled:pointer-events-none disabled:opacity-0"
                              >
                                <RefreshCw className="h-2.5 w-2.5" />
                              </button>
                            </div>
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  )
}

interface ProxyChannelDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 编辑时传入；新建为空 */
  channel: ProxyChannel | null
  runtime?: ProxyRuntimeStatus | null
  prefillNodeIds?: string[]
  prefillGroupIds?: string[]
  onSaved: () => void
}

export function ProxyChannelDialog({
  open,
  onOpenChange,
  channel,
  runtime,
  prefillNodeIds,
  prefillGroupIds,
  onSaved,
}: ProxyChannelDialogProps) {
  const [form, setForm] = useState<ChannelForm>(EMPTY_FORM)
  const { canRead } = useAuth()
  const canReadNodes = canRead("nodes")
  const [nodes, setNodes] = useState<ProxyNode[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [saving, setSaving] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [loadedSavedPassword, setLoadedSavedPassword] = useState<string | null>(null)
  const [loadingPassword, setLoadingPassword] = useState(false)
  const [passwordModified, setPasswordModified] = useState(false)

  const [sessionTestResults, setSessionTestResults] = useState<Record<string, NodeTestResultInfo>>(
    {}
  )
  const [testingIds, setTestingIds] = useState<Set<string>>(() => new Set())
  const [testProgress, setTestProgress] = useState<{ completed: number; total: number } | null>(null)
  const testAbortRef = useRef<AbortController | null>(null)
  const abortReasonRef = useRef<"user" | "close" | "restart" | null>(null)

  const abortOngoingTest = (reason: "user" | "close" | "restart") => {
    const controller = testAbortRef.current
    if (!controller) return
    abortReasonRef.current = reason
    controller.abort()
  }

  useEffect(() => {
    if (!open) {
      abortOngoingTest("close")
      setTestingIds(new Set())
      setTestProgress(null)
      setSessionTestResults({})
      return
    }
    setForm(
      channel
        ? channelToForm(channel)
        : {
            ...EMPTY_FORM,
            nodeIds: prefillNodeIds ?? [],
            groupIds: prefillGroupIds ?? [],
          }
    )
    setShowPassword(false)
    setLoadedSavedPassword(null)
    setLoadingPassword(false)
    setPasswordModified(false)
    setSessionTestResults({})
  }, [open, channel, prefillNodeIds, prefillGroupIds])

  useEffect(() => {
    return () => {
      abortOngoingTest("close")
    }
  }, [])

  useEffect(() => {
    if (!open || !canReadNodes) return
    let cancelled = false
    Promise.all([
      fetch("/api/nodes").then((res) => (res.ok ? res.json() : [])),
      fetch("/api/groups").then((res) => (res.ok ? res.json() : [])),
    ])
      .then(([nodeData, groupData]) => {
        if (cancelled) return
        if (Array.isArray(nodeData)) setNodes(nodeData as ProxyNode[])
        if (Array.isArray(groupData)) setGroups(groupData as Group[])
        // 分组快捷入口预填时展开成具体节点，勾选语义统一为「选中节点」
        if (!channel && prefillGroupIds?.length && Array.isArray(nodeData)) {
          const prefilled = new Set(prefillGroupIds)
          const ids = (nodeData as ProxyNode[])
            .filter((node) => node.groupId && prefilled.has(node.groupId))
            .map((node) => node.id)
          setForm((prev) => ({
            ...prev,
            groupIds: [],
            nodeIds: Array.from(new Set([...prev.nodeIds, ...ids])),
          }))
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open, channel, prefillGroupIds, canReadNodes])

  // 融合持久化测速结果、Mihomo 运行态结果和本次弹窗实时测速结果
  const mergedTestResults = useMemo<Record<string, NodeTestResultInfo>>(() => {
    const merged: Record<string, NodeTestResultInfo> = {}
    for (const node of nodes) {
      const dbResult = extractNodeTestResult(node)
      if (dbResult) merged[node.id] = dbResult
    }

    if (runtime?.channels?.length) {
      const orderedRuntimeChannels = channel?.id
        ? [
            ...runtime.channels.filter((ch) => ch.channelId === channel.id),
            ...runtime.channels.filter((ch) => ch.channelId !== channel.id),
          ]
        : runtime.channels

      const now = Date.now()
      const runtimeApplied = new Set<string>()
      for (const rtChannel of orderedRuntimeChannels) {
        const isCurrentChannel = Boolean(channel?.id && rtChannel.channelId === channel.id)
        for (const rtNode of rtChannel.nodes) {
          if (rtNode.nodeId === PROXY_DIRECT_NODE_ID || runtimeApplied.has(rtNode.nodeId)) {
            continue
          }
          if (rtNode.testStatus !== "ok" && rtNode.testStatus !== "failed") {
            continue
          }
          const existing = merged[rtNode.nodeId]
          const existingMs = existing?.testedAt ? Date.parse(existing.testedAt) : NaN
          const dbStale = !Number.isFinite(existingMs) || now - existingMs > RUNTIME_PREFER_FRESH_MS
          if (!existing || (isCurrentChannel && dbStale)) {
            merged[rtNode.nodeId] = {
              status: rtNode.testStatus === "ok" ? "connected" : "failed",
              connected: rtNode.testStatus === "ok",
              latency: rtNode.testStatus === "ok" ? (rtNode.latency ?? null) : null,
              port: 0,
              method: "proxy",
              error: rtNode.testStatus === "ok" ? null : rtNode.testError ?? "测速超时或不可达",
              testedAt: runtime.updatedAt ?? null,
            }
            runtimeApplied.add(rtNode.nodeId)
          }
        }
      }
    }

    return {
      ...merged,
      ...sessionTestResults,
    }
  }, [nodes, runtime, channel?.id, sessionTestResults])

  const nodeSections = useMemo(() => groupNodesByGroup(nodes, groups), [nodes, groups])

  // 旧版候选池字段不再提供编辑入口，仅在有值时提示并可一键清空
  const legacyPoolParts = [
    form.groupIds.length > 0 ? `${form.groupIds.length} 个分组引用` : "",
    form.blockedNodeIds.length > 0 ? `${form.blockedNodeIds.length} 个屏蔽节点` : "",
    form.filter.trim() ? "节点筛选正则" : "",
    form.excludeFilter.trim() ? "排除正则" : "",
  ].filter(Boolean)

  const update = <K extends keyof ChannelForm>(key: K, value: ChannelForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const batchToggleNodes = (targetIds: string[], checked: boolean) => {
    if (targetIds.length === 0) return
    const targetSet = new Set(targetIds)
    setForm((prev) => {
      if (checked) {
        return {
          ...prev,
          nodeIds: Array.from(new Set([...prev.nodeIds, ...targetIds])),
        }
      }
      return {
        ...prev,
        nodeIds: prev.nodeIds.filter((id) => !targetSet.has(id)),
      }
    })
  }

  const toggleNode = (nodeId: string, checked: boolean) => {
    batchToggleNodes([nodeId], checked)
  }

  const updateHop = (index: number, patch: Partial<HopForm>) => {
    setForm((prev) => ({
      ...prev,
      hops: prev.hops.map((hop, i) => (i === index ? { ...hop, ...patch } : hop)),
    }))
  }

  const handleStopTest = () => {
    abortOngoingTest("user")
  }

  const handleTestNodes = async (rawIds: string[]) => {
    const targetIds = Array.from(
      new Set(rawIds.filter((id) => id && id !== PROXY_DIRECT_NODE_ID))
    )
    if (targetIds.length === 0) {
      showToast({ title: "没有可测速的节点", variant: "destructive" })
      return
    }

    if (testAbortRef.current) {
      abortOngoingTest("restart")
    }

    const controller = new AbortController()
    testAbortRef.current = controller
    abortReasonRef.current = null

    const testSettings = loadNodeTestSettings()
    const remainingIds = new Set(targetIds)
    setTestingIds(new Set(targetIds))
    setTestProgress({ completed: 0, total: targetIds.length })

    let totalSuccess = 0
    let totalFailed = 0
    let totalUnsupported = 0
    let totalCompleted = 0

    const recordResult = (nodeId: string, info: NodeTestResultInfo) => {
      if (info.error === "测试已取消") return
      if (remainingIds.has(nodeId)) {
        remainingIds.delete(nodeId)
        setTestingIds(new Set(remainingIds))
      }
      setSessionTestResults((prev) => ({ ...prev, [nodeId]: info }))
      setTestProgress((prev) =>
        prev ? { ...prev, completed: Math.min(prev.total, prev.completed + 1) } : null
      )
      if (info.status === "connected") totalSuccess += 1
      else if (info.status === "unsupported") totalUnsupported += 1
      else totalFailed += 1
      totalCompleted += 1
    }

    try {
      for (let i = 0; i < targetIds.length; i += TEST_BATCH_SIZE) {
        if (controller.signal.aborted) break
        const batchIds = targetIds.slice(i, i + TEST_BATCH_SIZE)

        try {
          const res = await fetch("/api/nodes/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            signal: controller.signal,
            body: JSON.stringify({
              nodeIds: batchIds,
              options: {
                concurrency: testSettings.concurrency,
                timeout: testSettings.timeout,
                mode: testSettings.mode,
                stream: true,
                persist: true,
              },
            }),
          })

          if (!res.ok) {
            throw new Error(await readErrorMessage(res, "测速请求失败"))
          }

          const contentType = res.headers.get("content-type") || ""
          if (contentType.includes("application/x-ndjson") && res.body) {
            const reader = res.body.getReader()
            const decoder = new TextDecoder()
            let buffer = ""

            const processEventLine = (line: string) => {
              const trimmed = line.trim()
              if (!trimmed) return
              let event: Record<string, unknown>
              try {
                event = JSON.parse(trimmed) as Record<string, unknown>
              } catch {
                return
              }
              if (event.type === "result") {
                const normalized = normalizeStreamTestResult(event.result)
                if (normalized) {
                  recordResult(normalized.nodeId, normalized.info)
                }
              } else if (event.type === "error" && typeof event.error === "string") {
                throw new Error(event.error)
              }
            }

            while (true) {
              const { done, value } = await reader.read()
              if (done) break
              buffer += decoder.decode(value, { stream: true })
              const lines = buffer.split("\n")
              buffer = lines.pop() ?? ""
              for (const line of lines) {
                processEventLine(line)
              }
            }
            buffer += decoder.decode()
            if (buffer.trim()) {
              processEventLine(buffer)
            }
          } else {
            const data = (await res.json()) as { results?: unknown[] }
            const rawResults = Array.isArray(data?.results) ? data.results : []
            for (const raw of rawResults) {
              const normalized = normalizeStreamTestResult(raw)
              if (normalized) {
                recordResult(normalized.nodeId, normalized.info)
              }
            }
          }
        } finally {
          let changed = false
          for (const id of batchIds) {
            if (remainingIds.delete(id)) {
              changed = true
            }
          }
          if (changed && testAbortRef.current === controller) {
            setTestingIds(new Set(remainingIds))
          }
        }
      }

      if (controller.signal.aborted) {
        if (abortReasonRef.current === "user") {
          showToast({
            title: "已停止测速",
            description: `已完成 ${totalCompleted} 个，其中 ${totalSuccess} 个可用`,
          })
        }
        return
      }

      if (totalCompleted > 0) {
        const unavailable = totalFailed + totalUnsupported
        showToast({
          title: `测速完成 · ${totalSuccess} 可用 / ${unavailable} 不可用`,
          variant: totalSuccess > 0 ? "success" : "destructive",
        })
      }
    } catch (error) {
      if (controller.signal.aborted) {
        if (abortReasonRef.current === "user") {
          showToast({
            title: "已停止测速",
            description: `已完成 ${totalCompleted} 个，其中 ${totalSuccess} 个可用`,
          })
        }
        return
      }
      showToast({
        title: "测速失败",
        description: error instanceof Error ? error.message : "网络错误",
        variant: "destructive",
      })
    } finally {
      if (testAbortRef.current === controller) {
        testAbortRef.current = null
        abortReasonRef.current = null
        setTestingIds(new Set())
        setTestProgress(null)
      }
    }
  }

  const handleTogglePassword = async () => {
    if (showPassword) {
      setShowPassword(false)
      return
    }
    if (channel?.hasPassword && !passwordModified && loadedSavedPassword === null) {
      if (channel.password !== undefined) {
        setLoadedSavedPassword(channel.password)
        setShowPassword(true)
        return
      }
      if (loadingPassword) return
      setLoadingPassword(true)
      try {
        const res = await fetch(`/api/proxy-gateway/channels/${channel.id}/password`)
        if (!res.ok) {
          showToast({
            title: "获取密码失败",
            description: await readErrorMessage(res, "请稍后重试"),
            variant: "destructive",
          })
          return
        }
        const data = (await res.json()) as { password?: unknown }
        setLoadedSavedPassword(typeof data.password === "string" ? data.password : "")
      } catch {
        showToast({ title: "获取密码失败", description: "网络错误", variant: "destructive" })
        return
      } finally {
        setLoadingPassword(false)
      }
    }
    setShowPassword(true)
  }

  const passwordDisplayValue = passwordModified
    ? form.password
    : showPassword && loadedSavedPassword !== null
      ? loadedSavedPassword
      : form.password

  const handleSave = async () => {
    if (!form.name.trim()) {
      showToast({ title: "请填写通道名称", variant: "destructive" })
      return
    }
    if (form.accessMode === "gateway") {
      if (!form.username.trim()) {
        showToast({ title: "共享网关模式必须填写代理账号", variant: "destructive" })
        return
      }
      if (!channel?.hasPassword && !form.password) {
        showToast({ title: "共享网关模式必须填写代理密码", variant: "destructive" })
        return
      }
    } else if (form.username.trim() && !channel?.hasPassword && !form.password) {
      showToast({ title: "配置代理账号时必须同时填写代理密码", variant: "destructive" })
      return
    }
    setSaving(true)
    try {
      const res = await fetch(
        channel ? `/api/proxy-gateway/channels/${channel.id}` : "/api/proxy-gateway/channels",
        {
          method: channel ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(formToPayload(form)),
        }
      )
      if (!res.ok) {
        showToast({
          title: "保存失败",
          description: await readErrorMessage(res, "请检查填写内容"),
          variant: "destructive",
        })
        return
      }
      showToast({ title: channel ? "通道已更新" : "通道已创建", variant: "success" })
      onOpenChange(false)
      onSaved()
    } catch {
      showToast({ title: "保存失败", description: "网络错误", variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="flex max-h-[88vh] max-w-3xl flex-col gap-0 overflow-hidden p-0">
        <DialogHeader className="border-b px-5 py-3.5">
          <DialogTitle>{channel ? "编辑代理通道" : "新建代理通道"}</DialogTitle>
          <DialogDescription className="text-[12px]">
            配置通道入站认证、选路策略与出口节点，支持在弹窗内实时测速并查看节点延迟。
          </DialogDescription>
        </DialogHeader>

        <div className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          <section className="space-y-3 rounded-lg border border-border/70 bg-muted/15 p-3.5">
            <h3 className="text-label">基础信息与接入认证</h3>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-[12px]">名称</Label>
                <Input
                  className="h-8 text-[12px]"
                  value={form.name}
                  onChange={(e) => update("name", e.target.value)}
                  placeholder="例如：香港出口"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">接入方式</Label>
                <Select
                  value={form.accessMode}
                  onValueChange={(value) => update("accessMode", value as ChannelForm["accessMode"])}
                >
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="gateway">共享网关（账号区分）</SelectItem>
                    <SelectItem value="standalone">独立端口</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-[12px]">代理账号</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  value={form.username}
                  onChange={(e) => update("username", e.target.value)}
                  placeholder={
                    form.accessMode === "standalone"
                      ? "留空表示无认证（字母数字 . _ -）"
                      : "字母数字 . _ -"
                  }
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">代理密码</Label>
                <div className="relative">
                  <Input
                    type={showPassword ? "text" : "password"}
                    className="h-8 pr-8 font-mono text-[12px]"
                    value={passwordDisplayValue}
                    onChange={(e) => {
                      setPasswordModified(true)
                      update("password", e.target.value)
                    }}
                    placeholder={channel?.hasPassword ? "已保存，留空不修改" : "密码"}
                  />
                  <button
                    type="button"
                    onClick={() => void handleTogglePassword()}
                    disabled={loadingPassword}
                    aria-label={showPassword ? "隐藏代理密码" : "查看代理密码"}
                    className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                  >
                    {loadingPassword ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : showPassword ? (
                      <EyeOff className="h-3.5 w-3.5" />
                    ) : (
                      <Eye className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              </div>
            </div>

            {form.accessMode === "standalone" && (
              <div className="grid gap-3 sm:grid-cols-3">
                <div className="space-y-1.5">
                  <Label className="text-[12px]">监听地址</Label>
                  <Input
                    className="h-8 font-mono text-[12px]"
                    value={form.listenAddress}
                    onChange={(e) => update("listenAddress", e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[12px]">监听端口</Label>
                  <Input
                    className="h-8 font-mono text-[12px]"
                    value={form.listenPort}
                    onChange={(e) => update("listenPort", e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[12px]">协议</Label>
                  <Select
                    value={form.protocol}
                    onValueChange={(value) => update("protocol", value as ProxyChannelProtocol)}
                  >
                    <SelectTrigger className="h-8 text-[12px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {Object.entries(PROXY_CHANNEL_PROTOCOL_LABELS).map(([value, label]) => (
                        <SelectItem key={value} value={value}>
                          {label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}
          </section>

          <section className="space-y-3 rounded-lg border border-border/70 bg-muted/15 p-3.5">
            <h3 className="text-label">选路策略与出口节点</h3>

            {!canReadNodes && (
              <div className="rounded-md border border-[hsl(var(--warning))]/40 bg-warning-soft px-3 py-2 text-[12px] leading-relaxed">
                当前账号缺少「节点管理」只读权限，无法加载节点池与分组列表（仍可勾选本机直连，或联系管理员在系统设置中补充只读权限）。
              </div>
            )}

            <div className="grid gap-2.5 sm:grid-cols-[170px_1fr_92px]">
              <div className="space-y-1.5">
                <Label className="text-[12px]">选路策略</Label>
                <Select
                  value={form.strategy}
                  onValueChange={(value) => update("strategy", value as ProxyChannelStrategy)}
                >
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(PROXY_STRATEGY_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">探测地址</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  value={form.probeUrl}
                  onChange={(e) => update("probeUrl", e.target.value)}
                  placeholder="https://www.gstatic.com/generate_204"
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">间隔（秒）</Label>
                <Input
                  className="h-8 font-mono text-[12px] tabular-nums"
                  value={form.probeInterval}
                  onChange={(e) => update("probeInterval", e.target.value)}
                />
              </div>
            </div>

            {form.strategy === "load-balance" && (
              <div className="grid gap-3 sm:grid-cols-2">
                <div className="space-y-1.5">
                  <Label className="text-[12px]">负载均衡方式</Label>
                  <Select
                    value={form.loadBalanceStrategy}
                    onValueChange={(value) => {
                      const nextStrategy = value as ProxyLoadBalanceStrategy
                      setForm((prev) => ({
                        ...prev,
                        loadBalanceStrategy: nextStrategy,
                        ...(nextStrategy === "round-robin" ? { hashKey: "" } : {}),
                      }))
                    }}
                  >
                    <SelectTrigger className="h-8 text-[12px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="round-robin">轮询</SelectItem>
                      <SelectItem value="consistent-hashing">一致性哈希</SelectItem>
                      <SelectItem value="sticky-sessions">会话保持</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-[12px]">hash-key（可选）</Label>
                  <Select
                    disabled={form.loadBalanceStrategy === "round-robin"}
                    value={
                      form.loadBalanceStrategy === "round-robin" || form.hashKey !== "in-user"
                        ? DEFAULT_HASH_KEY
                        : "in-user"
                    }
                    onValueChange={(value) =>
                      update("hashKey", value === DEFAULT_HASH_KEY ? "" : value)
                    }
                  >
                    <SelectTrigger className="h-8 text-[12px]">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={DEFAULT_HASH_KEY}>默认（按目标地址哈希）</SelectItem>
                      <SelectItem value="in-user">按入站账号（in-user）</SelectItem>
                    </SelectContent>
                  </Select>
                  {form.loadBalanceStrategy === "round-robin" && (
                    <p className="text-[11px] text-muted-foreground">轮询策略不使用 hash-key</p>
                  )}
                </div>
              </div>
            )}

            <label className="flex cursor-pointer items-center justify-between gap-3 rounded-md border border-border/70 bg-background px-3 py-2 text-[12px] transition-colors hover:border-border">
              <span className="flex items-start gap-2">
                <Checkbox
                  className="mt-0.5"
                  checked={form.nodeIds.includes(PROXY_DIRECT_NODE_ID)}
                  onCheckedChange={(checked) => toggleNode(PROXY_DIRECT_NODE_ID, checked === true)}
                />
                <span className="space-y-0.5">
                  <span className="block font-medium text-foreground">{PROXY_DIRECT_NODE_NAME}</span>
                  <span className="block text-[11px] text-muted-foreground">
                    直接通过宿主机网络出网（可访问内网），可与代理节点混选
                  </span>
                </span>
              </span>
              <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                直连不经跳板
              </span>
            </label>

            <NodeChecklist
              title="出口节点（可多选）"
              nodes={nodes}
              groups={groups}
              selected={form.nodeIds}
              testResults={mergedTestResults}
              testingIds={testingIds}
              testProgress={testProgress}
              maxHeightClass="max-h-72"
              onToggle={toggleNode}
              onBatchToggle={batchToggleNodes}
              onTestNodes={(nodeIds) => void handleTestNodes(nodeIds)}
              onStopTest={handleStopTest}
            />

            {legacyPoolParts.length > 0 && (
              <p className="text-[11px] text-muted-foreground">
                旧配置仍保留 {legacyPoolParts.join("、")}（继续参与出口过滤，屏蔽节点同时作用于跳板节点）。
                <button
                  type="button"
                  className="ml-1 text-primary hover:underline"
                  onClick={() => {
                    update("groupIds", [])
                    update("blockedNodeIds", [])
                    update("filter", "")
                    update("excludeFilter", "")
                  }}
                >
                  全部清空
                </button>
              </p>
            )}
          </section>

          <section className="space-y-3 rounded-lg border border-border/70 bg-muted/15 p-3.5">
            <h3 className="text-label">跳板链与备注</h3>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label className="text-[12px]">
                  前置跳板链（按顺序串联，最多 {MAX_CHAIN_HOPS} 跳）
                </Label>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-7 px-2 text-[11px]"
                  disabled={form.hops.length >= MAX_CHAIN_HOPS}
                  onClick={() =>
                    update("hops", [
                      ...form.hops,
                      { kind: "node", targetId: "", filter: "", excludeFilter: "" },
                    ])
                  }
                >
                  <Plus className="mr-1 h-3 w-3" />
                  添加跳点
                </Button>
              </div>
              {form.hops.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">不设置则直接使用出口节点</p>
              ) : (
                <div className="space-y-2">
                  {form.hops.map((hop, index) => (
                    <div key={index} className="space-y-1.5 rounded-md border bg-background p-2">
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 text-[11px] text-muted-foreground">
                          第 {index + 1} 跳
                        </span>
                        <Select
                          value={hop.kind}
                          onValueChange={(value) =>
                            updateHop(index, {
                              kind: value as HopForm["kind"],
                              targetId: "",
                              filter: "",
                              excludeFilter: "",
                            })
                          }
                        >
                          <SelectTrigger className="h-8 w-24 text-[12px]">
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="node">节点</SelectItem>
                            <SelectItem value="group">分组</SelectItem>
                          </SelectContent>
                        </Select>
                        <Select
                          value={hop.targetId || NO_HOP_TARGET}
                          onValueChange={(value) =>
                            updateHop(index, {
                              targetId: value === NO_HOP_TARGET ? "" : value,
                            })
                          }
                        >
                          <SelectTrigger className="h-8 flex-1 text-[12px]">
                            <SelectValue
                              placeholder={hop.kind === "node" ? "选择节点" : "选择分组"}
                            />
                          </SelectTrigger>
                          <SelectContent className="max-h-80">
                            <SelectItem value={NO_HOP_TARGET}>未选择</SelectItem>
                            {hop.kind === "node"
                              ? nodeSections.map((section) => (
                                  <SelectGroup key={section.id}>
                                    <SelectLabel>
                                      {section.name}（{section.nodes.length}）
                                    </SelectLabel>
                                    {section.nodes.map((node) => {
                                      const info = mergedTestResults[node.id]
                                      const visual = info
                                        ? getNodeVisualStatus(info, testingIds.has(node.id))
                                        : null
                                      return (
                                        <SelectItem key={node.id} value={node.id}>
                                          <span className="flex items-center gap-2">
                                            <span>{node.name}</span>
                                            {visual && info && (
                                              <span
                                                className={cn(
                                                  "font-mono text-[11px] tabular-nums",
                                                  info.status === "connected"
                                                    ? getLatencyTone(info.latency) === "fast"
                                                      ? "text-success"
                                                      : "text-warning"
                                                    : info.status === "unsupported"
                                                      ? "text-warning"
                                                      : "text-destructive"
                                                )}
                                              >
                                                {visual.shortText}
                                              </span>
                                            )}
                                          </span>
                                        </SelectItem>
                                      )
                                    })}
                                  </SelectGroup>
                                ))
                              : groups.map((group) => (
                                  <SelectItem key={group.id} value={group.id}>
                                    {group.name}
                                  </SelectItem>
                                ))}
                          </SelectContent>
                        </Select>
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-sm"
                          onClick={() =>
                            update(
                              "hops",
                              form.hops.filter((_, i) => i !== index)
                            )
                          }
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                      {hop.targetId ? (
                        <div className="grid gap-2 sm:grid-cols-2">
                          <Input
                            className="h-7 text-[11px]"
                            value={hop.filter}
                            onChange={(e) => updateHop(index, { filter: e.target.value })}
                            placeholder="跳点筛选正则（可选）"
                          />
                          <Input
                            className="h-7 text-[11px]"
                            value={hop.excludeFilter}
                            onChange={(e) => updateHop(index, { excludeFilter: e.target.value })}
                            placeholder="跳点排除正则（可选）"
                          />
                        </div>
                      ) : (
                        <p className="text-[11px] text-muted-foreground">
                          选择跳点后才生效，未选择的空跳点保存时自动忽略
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-1.5">
              <Label className="text-[12px]">备注</Label>
              <Textarea
                className="min-h-[52px] text-[12px]"
                value={form.remark}
                onChange={(e) => update("remark", e.target.value)}
                placeholder="可选"
              />
            </div>
          </section>
        </div>

        <DialogFooter className="flex-row items-center justify-between gap-3 border-t bg-muted/20 px-5 py-3 sm:justify-between">
          <div className="flex items-center gap-2">
            <Switch
              id="channel-enabled-switch"
              checked={form.enabled}
              onCheckedChange={(checked) => update("enabled", checked)}
            />
            <Label
              htmlFor="channel-enabled-switch"
              className="cursor-pointer text-[12px] font-medium"
            >
              {form.enabled ? "已启用该通道" : "已停用该通道"}
            </Label>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button size="sm" onClick={handleSave} disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
