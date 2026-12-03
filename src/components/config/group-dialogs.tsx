"use client"

import { useState } from "react"
import Link from "next/link"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { showToast } from "@/components/ui/toast"
import {
  DEFAULT_EXCLUDE_FILTER,
  DEFAULT_HEALTH_CHECK_INTERVAL,
  DEFAULT_HEALTH_CHECK_URL,
  PROXY_GROUP_TYPES,
  compileClashRegex,
  type ProxyGroupMeta,
  type ProxyGroupType,
} from "@/lib/clash-proxy-providers"
import type { Subscription } from "@/lib/types"
import { RESERVED_GROUP_NAMES } from "./shared-utils"

const GROUP_TYPE_LABELS: Record<ProxyGroupType, string> = {
  select: "select（手动选择）",
  "url-test": "url-test（自动测速）",
  fallback: "fallback（故障转移）",
  "load-balance": "load-balance（负载均衡）",
}

const REGION_PRESETS: Array<{ label: string; pattern: string }> = [
  { label: "香港", pattern: "(?i)港|HK|Hong\\s?Kong" },
  { label: "日本", pattern: "(?i)日|JP|Japan|东京|大阪" },
  { label: "美国", pattern: "(?i)美|US|United\\s?States|洛杉矶|硅谷" },
  { label: "新加坡", pattern: "(?i)坡|SG|Singapore|狮城" },
  { label: "台湾", pattern: "(?i)台|TW|Taiwan|台北" },
]

function validateMetaForm(params: {
  type: ProxyGroupType
  url: string
  interval: string
  tolerance: string
  strategy: string
  filter: string
  excludeFilter: string
}): { ok: true; meta: ProxyGroupMeta } | { ok: false; error: string } {
  const { type, url, interval, tolerance, strategy, filter, excludeFilter } = params
  const meta: ProxyGroupMeta = { type }

  const trimmedFilter = filter.trim()
  if (trimmedFilter) {
    const compiled = compileClashRegex(trimmedFilter)
    if (!compiled.ok) {
      return { ok: false, error: `包含正则语法无效：${compiled.error}` }
    }
    meta.filter = trimmedFilter
  }

  const trimmedExclude = excludeFilter.trim()
  if (trimmedExclude) {
    const compiled = compileClashRegex(trimmedExclude)
    if (!compiled.ok) {
      return { ok: false, error: `排除正则语法无效：${compiled.error}` }
    }
    meta.excludeFilter = trimmedExclude
  }

  if (type !== "select") {
    const trimmedUrl = url.trim()
    if (trimmedUrl) {
      try {
        const parsed = new URL(trimmedUrl)
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          return { ok: false, error: "测速地址必须为 http 或 https URL" }
        }
      } catch {
        return { ok: false, error: "测速地址格式无效" }
      }
      meta.url = trimmedUrl
    }

    const trimmedInterval = interval.trim()
    if (trimmedInterval) {
      const n = Number(trimmedInterval)
      if (!Number.isInteger(n) || n <= 0) {
        return { ok: false, error: "测速间隔必须为正整数（秒）" }
      }
      meta.interval = n
    }

    if (type === "url-test" && tolerance.trim()) {
      const tol = Number(tolerance.trim())
      if (!Number.isInteger(tol) || tol < 0) {
        return { ok: false, error: "容差（tolerance）必须为非负整数" }
      }
      meta.tolerance = tol
    }

    if (type === "load-balance" && strategy.trim()) {
      meta.strategy = strategy.trim()
    }
  }

  return { ok: true, meta }
}

function GroupMetaFields({
  type,
  onTypeChange,
  url,
  onUrlChange,
  interval,
  onIntervalChange,
  tolerance,
  onToleranceChange,
  strategy,
  onStrategyChange,
  filter,
  onFilterChange,
  excludeFilter,
  onExcludeFilterChange,
}: {
  type: ProxyGroupType
  onTypeChange: (value: ProxyGroupType) => void
  url: string
  onUrlChange: (value: string) => void
  interval: string
  onIntervalChange: (value: string) => void
  tolerance: string
  onToleranceChange: (value: string) => void
  strategy: string
  onStrategyChange: (value: string) => void
  filter: string
  onFilterChange: (value: string) => void
  excludeFilter: string
  onExcludeFilterChange: (value: string) => void
}) {
  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label>策略类型</Label>
        <Select value={type} onValueChange={(v) => onTypeChange(v as ProxyGroupType)}>
          <SelectTrigger>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {PROXY_GROUP_TYPES.map((t) => (
              <SelectItem key={t} value={t}>
                {GROUP_TYPE_LABELS[t]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {type !== "select" && (
        <div className="grid grid-cols-1 gap-2.5 rounded-md border bg-muted/25 p-3 sm:grid-cols-2">
          <div className="col-span-full space-y-1">
            <Label className="text-[12px]">测速 URL</Label>
            <Input
              value={url}
              onChange={(e) => onUrlChange(e.target.value)}
              placeholder={DEFAULT_HEALTH_CHECK_URL}
              className="h-8 font-mono text-[12px]"
            />
          </div>
          <div className="space-y-1">
            <Label className="text-[12px]">测速间隔（秒）</Label>
            <Input
              value={interval}
              onChange={(e) => onIntervalChange(e.target.value)}
              placeholder={String(DEFAULT_HEALTH_CHECK_INTERVAL)}
              className="h-8 font-mono text-[12px]"
            />
          </div>
          {type === "url-test" && (
            <div className="space-y-1">
              <Label className="text-[12px]">容差（ms）</Label>
              <Input
                value={tolerance}
                onChange={(e) => onToleranceChange(e.target.value)}
                placeholder="50"
                className="h-8 font-mono text-[12px]"
              />
            </div>
          )}
          {type === "load-balance" && (
            <div className="space-y-1">
              <Label className="text-[12px]">均衡策略</Label>
              <Select
                value={strategy || "consistent-hashing"}
                onValueChange={onStrategyChange}
              >
                <SelectTrigger className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="consistent-hashing">consistent-hashing</SelectItem>
                  <SelectItem value="round-robin">round-robin</SelectItem>
                  <SelectItem value="sticky-sessions">sticky-sessions</SelectItem>
                </SelectContent>
              </Select>
            </div>
          )}
        </div>
      )}

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label className="text-[12px]">节点包含正则（filter，可选）</Label>
          <div className="flex flex-wrap gap-1">
            {REGION_PRESETS.map((preset) => (
              <button
                key={preset.label}
                type="button"
                onClick={() => onFilterChange(preset.pattern)}
                className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
              >
                {preset.label}
              </button>
            ))}
          </div>
        </div>
        <Input
          value={filter}
          onChange={(e) => onFilterChange(e.target.value)}
          placeholder="例如：(?i)港|HK|Hong Kong"
          className="h-8 font-mono text-[12px]"
        />
      </div>

      <div className="space-y-1.5">
        <div className="flex items-center justify-between">
          <Label className="text-[12px]">节点排除正则（exclude-filter，可选）</Label>
          <button
            type="button"
            onClick={() => onExcludeFilterChange(DEFAULT_EXCLUDE_FILTER)}
            className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            排除信息节点
          </button>
        </div>
        <Input
          value={excludeFilter}
          onChange={(e) => onExcludeFilterChange(e.target.value)}
          placeholder="例如：(?i)剩余|流量|到期"
          className="h-8 font-mono text-[12px]"
        />
      </div>
    </div>
  )
}

export function AddGroupDialog({
  open,
  onOpenChange,
  existingGroupNames,
  subscriptions,
  onAdd,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  existingGroupNames: string[]
  subscriptions: Subscription[]
  onAdd: (payload: {
    groupName: string
    meta: ProxyGroupMeta
    subscriptionIds: string[]
    attachToGroups: string[]
  }) => void
}) {
  const [groupName, setGroupName] = useState("")
  const [type, setType] = useState<ProxyGroupType>("select")
  const [url, setUrl] = useState(DEFAULT_HEALTH_CHECK_URL)
  const [interval, setInterval] = useState(String(DEFAULT_HEALTH_CHECK_INTERVAL))
  const [tolerance, setTolerance] = useState("50")
  const [strategy, setStrategy] = useState("consistent-hashing")
  const [filter, setFilter] = useState("")
  const [excludeFilter, setExcludeFilter] = useState("")
  const [selectedSubIds, setSelectedSubIds] = useState<Set<string>>(new Set())
  const [attachTargets, setAttachTargets] = useState<Set<string>>(() => {
    const defaultProxy = existingGroupNames.find((name) => name === "Proxy")
    return defaultProxy ? new Set([defaultProxy]) : new Set()
  })

  const resetForm = () => {
    setGroupName("")
    setType("select")
    setUrl(DEFAULT_HEALTH_CHECK_URL)
    setInterval(String(DEFAULT_HEALTH_CHECK_INTERVAL))
    setTolerance("50")
    setStrategy("consistent-hashing")
    setFilter("")
    setExcludeFilter("")
    setSelectedSubIds(new Set())
    const defaultProxy = existingGroupNames.find((name) => name === "Proxy")
    setAttachTargets(defaultProxy ? new Set([defaultProxy]) : new Set())
  }

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      resetForm()
    } else {
      const defaultProxy = existingGroupNames.find((name) => name === "Proxy")
      setAttachTargets(defaultProxy ? new Set([defaultProxy]) : new Set())
    }
    onOpenChange(nextOpen)
  }

  const toggleSub = (sub: Subscription, checked: boolean) => {
    setSelectedSubIds((prev) => {
      const next = new Set(prev)
      if (checked) {
        next.add(sub.id)
        if (!groupName.trim() && next.size === 1) {
          setGroupName(sub.name)
        }
      } else {
        next.delete(sub.id)
      }
      return next
    })
  }

  const toggleAttach = (targetName: string, checked: boolean) => {
    setAttachTargets((prev) => {
      const next = new Set(prev)
      if (checked) next.add(targetName)
      else next.delete(targetName)
      return next
    })
  }

  const handleSubmit = () => {
    const trimmed = groupName.trim()
    if (!trimmed) {
      showToast({ title: "请输入分组名称", variant: "destructive" })
      return
    }
    if (RESERVED_GROUP_NAMES.has(trimmed)) {
      showToast({
        title: "非法分组名称",
        description: `不能使用内置策略名 "${trimmed}" 作为分组名称`,
        variant: "destructive",
      })
      return
    }
    if (existingGroupNames.includes(trimmed)) {
      showToast({ title: "分组已存在", description: "该分组名称已存在", variant: "destructive" })
      return
    }

    const validated = validateMetaForm({
      type,
      url,
      interval,
      tolerance,
      strategy,
      filter,
      excludeFilter,
    })
    if (!validated.ok) {
      showToast({ title: "分组参数无效", description: validated.error, variant: "destructive" })
      return
    }

    onAdd({
      groupName: trimmed,
      meta: validated.meta,
      subscriptionIds: Array.from(selectedSubIds),
      attachToGroups: Array.from(attachTargets),
    })
    resetForm()
    onOpenChange(false)
  }

  const enabledSubs = subscriptions.filter((s) => s.enabled)

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>添加分组</DialogTitle>
          <DialogDescription>
            可选择绑定远程订阅作为代理集（proxy-providers），客户端将自动拉取最新节点
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4 py-1">
          <div className="space-y-1.5">
            <Label htmlFor="shared-new-group-name">分组名称</Label>
            <Input
              id="shared-new-group-name"
              placeholder="例如: 香港自动 或 机场B"
              value={groupName}
              onChange={(e) => setGroupName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  handleSubmit()
                }
              }}
            />
          </div>

          <GroupMetaFields
            type={type}
            onTypeChange={setType}
            url={url}
            onUrlChange={setUrl}
            interval={interval}
            onIntervalChange={setInterval}
            tolerance={tolerance}
            onToleranceChange={setTolerance}
            strategy={strategy}
            onStrategyChange={setStrategy}
            filter={filter}
            onFilterChange={setFilter}
            excludeFilter={excludeFilter}
            onExcludeFilterChange={setExcludeFilter}
          />

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>绑定远程订阅代理集（可选）</Label>
              <Link href="/subscriptions" className="text-[11px] text-primary hover:underline">
                管理订阅
              </Link>
            </div>
            {enabledSubs.length === 0 ? (
              <p className="rounded-md border border-dashed px-3 py-2.5 text-[12px] text-muted-foreground">
                暂无已启用的订阅，可先前往订阅管理添加
              </p>
            ) : (
              <div className="max-h-32 space-y-1 overflow-y-auto rounded-md border p-2">
                {enabledSubs.map((sub) => {
                  const mode = sub.proxyMode === "relay" || !sub.url?.trim() ? "中转" : "直连"
                  return (
                    <label
                      key={sub.id}
                      className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 hover:bg-accent"
                    >
                      <Checkbox
                        checked={selectedSubIds.has(sub.id)}
                        onCheckedChange={(checked) => toggleSub(sub, checked === true)}
                      />
                      <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">
                        {sub.name}
                      </span>
                      <Badge variant="secondary" className="text-[10px]">
                        {mode}
                      </Badge>
                    </label>
                  )
                })}
              </div>
            )}
          </div>

          {existingGroupNames.length > 0 && (
            <div className="space-y-1.5">
              <Label>同时将该分组加入到（可选）</Label>
              <div className="flex flex-wrap gap-2 rounded-md border p-2">
                {existingGroupNames.map((name) => (
                  <label
                    key={name}
                    className="flex cursor-pointer items-center gap-1.5 rounded px-1.5 py-0.5 text-[12px] hover:bg-accent"
                  >
                    <Checkbox
                      checked={attachTargets.has(name)}
                      onCheckedChange={(checked) => toggleAttach(name, checked === true)}
                    />
                    <span>{name}</span>
                  </label>
                ))}
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => handleOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={handleSubmit}>
            添加分组
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

export function EditGroupMetaDialog({
  open,
  groupName,
  initialMeta,
  onOpenChange,
  onSave,
}: {
  open: boolean
  groupName: string | null
  initialMeta?: ProxyGroupMeta
  onOpenChange: (open: boolean) => void
  onSave: (groupName: string, meta: ProxyGroupMeta) => void
}) {
  const [type, setType] = useState<ProxyGroupType>(initialMeta?.type ?? "select")
  const [url, setUrl] = useState(initialMeta?.url ?? DEFAULT_HEALTH_CHECK_URL)
  const [interval, setInterval] = useState(
    String(initialMeta?.interval ?? DEFAULT_HEALTH_CHECK_INTERVAL)
  )
  const [tolerance, setTolerance] = useState(
    initialMeta?.tolerance !== undefined ? String(initialMeta.tolerance) : "50"
  )
  const [strategy, setStrategy] = useState(initialMeta?.strategy ?? "consistent-hashing")
  const [filter, setFilter] = useState(initialMeta?.filter ?? "")
  const [excludeFilter, setExcludeFilter] = useState(initialMeta?.excludeFilter ?? "")

  const handleSave = () => {
    if (!groupName) return
    const validated = validateMetaForm({
      type,
      url,
      interval,
      tolerance,
      strategy,
      filter,
      excludeFilter,
    })
    if (!validated.ok) {
      showToast({ title: "参数无效", description: validated.error, variant: "destructive" })
      return
    }
    const nextMeta = initialMeta?.extra
      ? { ...validated.meta, extra: initialMeta.extra }
      : validated.meta
    onSave(groupName, nextMeta)
    onOpenChange(false)
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>设置分组「{groupName}」</DialogTitle>
          <DialogDescription>
            调整策略类型、测速参数与节点筛选正则（对 use 代理集尤为有用）
          </DialogDescription>
        </DialogHeader>

        <div className="py-1">
          <GroupMetaFields
            type={type}
            onTypeChange={setType}
            url={url}
            onUrlChange={setUrl}
            interval={interval}
            onIntervalChange={setInterval}
            tolerance={tolerance}
            onToleranceChange={setTolerance}
            strategy={strategy}
            onStrategyChange={setStrategy}
            filter={filter}
            onFilterChange={setFilter}
            excludeFilter={excludeFilter}
            onExcludeFilterChange={setExcludeFilter}
          />
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={handleSave}>
            应用设置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
