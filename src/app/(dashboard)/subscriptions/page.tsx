"use client"

import { useState, useEffect, useCallback } from "react"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { showToast } from "@/components/ui/toast"
import { useConfirmDialog } from "@/components/ui/confirm-dialog"
import { useAuth } from "@/contexts/AuthContext"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import { EmptyState, PageLoading } from "@/components/ui/states"
import {
  Plus,
  Rss,
  RefreshCw,
  Trash2,
  Loader2,
  ChevronDown,
  ChevronRight,
  Folder,
  FileText,
  Pencil,
  Copy,
  KeyRound,
  Check,
  Clock,
  AlertCircle,
} from "lucide-react"
import type { Subscription } from "@/lib/types"
import { copyToClipboard, formatDate } from "@/lib/utils"
import {
  DEFAULT_EXCLUDE_FILTER,
  DEFAULT_PROVIDER_INTERVAL,
  compileClashRegex,
} from "@/lib/clash-proxy-providers"
import {
  AUTO_SYNC_INTERVAL_PRESETS,
  DEFAULT_AUTO_SYNC_INTERVAL,
  MAX_AUTO_SYNC_INTERVAL,
  MIN_AUTO_SYNC_INTERVAL,
  formatAutoSyncIntervalLabel,
} from "@/lib/subscription-schedule-utils"
import { retryDeleteWithReferenceGuard } from "@/lib/reference-guard"
import {
  EMPTY_FETCH_PROXY,
  FetchProxyFields,
  toFetchProxyPayload,
  toFetchProxyValue,
} from "@/components/subscription/FetchProxyFields"
import { SubscriptionUrlsInput } from "@/components/subscription/SubscriptionUrlsInput"
import {
  MAX_SUBSCRIPTION_URLS,
  hasSubscriptionUrls,
  isValidHttpUrl,
  parseSubscriptionUrls,
} from "@/lib/subscription-urls"

interface SubscriptionGroup {
  id: string
  name: string
  _count?: { nodes: number }
}

interface SubscriptionWithGroups extends Subscription {
  _count?: { nodes: number }
  groups?: SubscriptionGroup[]
}

const INTERVAL_PRESETS = [
  { label: "1 小时", value: "3600" },
  { label: "6 小时", value: "21600" },
  { label: "12 小时", value: "43200" },
  { label: "24 小时", value: "86400" },
]

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json()
    if (data && typeof data.error === "string" && data.error) {
      return data.error
    }
  } catch {
    // 忽略非 JSON 错误体
  }
  return fallback
}

function validateUrlsBeforeSubmit(
  rawUrls: string[]
): { ok: true; urls: string[] } | { ok: false; title: string; description?: string } {
  const lines = rawUrls
    .flatMap((entry) => entry.split(/\r?\n/))
    .map((line) => line.trim())
    .filter((line) => line.length > 0)

  for (let i = 0; i < lines.length; i += 1) {
    if (!isValidHttpUrl(lines[i])) {
      return {
        ok: false,
        title:
          lines.length === 1
            ? "订阅链接格式无效"
            : `第 ${i + 1} 条订阅链接格式无效`,
        description: "订阅链接必须为有效的 http 或 https URL",
      }
    }
  }

  const deduped = parseSubscriptionUrls(lines)
  if (deduped.length > MAX_SUBSCRIPTION_URLS) {
    return {
      ok: false,
      title: `单条订阅最多支持 ${MAX_SUBSCRIPTION_URLS} 个链接`,
    }
  }

  return { ok: true, urls: deduped }
}

function formatIntervalLabel(seconds: number | undefined): string {
  const value = seconds && seconds > 0 ? seconds : DEFAULT_PROVIDER_INTERVAL
  if (value % 3600 === 0) return `${value / 3600}h`
  if (value % 60 === 0) return `${value / 60}m`
  return `${value}s`
}

interface AutoSyncFieldsProps {
  idPrefix: string
  hasUrl: boolean
  enabled: boolean
  autoSync: boolean
  syncInterval: string
  onAutoSyncChange: (checked: boolean) => void
  onSyncIntervalChange: (value: string) => void
}

function AutoSyncFields({
  idPrefix,
  hasUrl,
  enabled,
  autoSync,
  syncInterval,
  onAutoSyncChange,
  onSyncIntervalChange,
}: AutoSyncFieldsProps) {
  const canConfigure = hasUrl && enabled
  const checked = canConfigure && autoSync

  return (
    <div className="space-y-2.5 rounded-md border bg-muted/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <label
          className={`flex items-center gap-2 text-[12px] font-medium ${
            canConfigure ? "cursor-pointer" : "cursor-not-allowed text-muted-foreground"
          }`}
        >
          <Checkbox
            checked={checked}
            disabled={!canConfigure}
            onCheckedChange={(value) => onAutoSyncChange(value === true)}
          />
          <span>服务端自动同步到节点池</span>
        </label>
        {checked && (
          <div className="flex flex-wrap items-center gap-1">
            {AUTO_SYNC_INTERVAL_PRESETS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => onSyncIntervalChange(opt.value)}
                className={`rounded border px-1.5 py-0.5 text-[10px] transition-colors ${
                  syncInterval === opt.value
                    ? "border-primary bg-primary/10 text-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-foreground"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        )}
      </div>
      {checked ? (
        <div className="flex flex-wrap items-center gap-2">
          <Label
            htmlFor={`${idPrefix}-sync-interval`}
            className="shrink-0 text-[11px] text-muted-foreground"
          >
            同步周期（秒）
          </Label>
          <Input
            id={`${idPrefix}-sync-interval`}
            value={syncInterval}
            onChange={(e) => onSyncIntervalChange(e.target.value)}
            className="h-7 w-28 font-mono text-[12px]"
          />
          <span className="text-[11px] text-muted-foreground">
            300–604800 秒（与客户端刷新间隔独立）
          </span>
        </div>
      ) : (
        <p className="text-[11px] text-muted-foreground">
          {!hasUrl
            ? "本地 YAML 导入无远程链接，不支持服务端自动同步。"
            : !enabled
              ? "订阅已禁用，启用后可开启服务端自动同步。"
              : "关闭后仅支持手动点击同步；开启后由后台按周期拉取最新节点并联动重生成配置。"}
        </p>
      )}
    </div>
  )
}

export default function SubscriptionsPage() {
  const { canWrite } = useAuth()
  const canWriteSubscriptions = canWrite("subscriptions")
  const [subscriptions, setSubscriptions] = useState<SubscriptionWithGroups[]>([])
  const [loading, setLoading] = useState(true)
  const [syncingIds, setSyncingIds] = useState<Set<string>>(new Set())
  const [isSyncingAll, setIsSyncingAll] = useState(false)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [expandedSubs, setExpandedSubs] = useState<Set<string>>(new Set())
  const { confirm } = useConfirmDialog()

  // 添加订阅弹窗状态
  const [isAddOpen, setIsAddOpen] = useState(false)
  const [isAdding, setIsAdding] = useState(false)
  const [addTab, setAddTab] = useState("url")
  const [newSub, setNewSub] = useState({
    name: "",
    urls: [""],
    proxyMode: "direct" as "direct" | "relay",
    interval: String(DEFAULT_PROVIDER_INTERVAL),
    autoSync: true,
    syncInterval: String(DEFAULT_AUTO_SYNC_INTERVAL),
    namePrefix: "",
    filter: "",
    excludeFilter: DEFAULT_EXCLUDE_FILTER,
    fetchProxy: { ...EMPTY_FETCH_PROXY },
  })
  const [yamlContent, setYamlContent] = useState("")

  // 编辑订阅弹窗状态
  const [editingSub, setEditingSub] = useState<SubscriptionWithGroups | null>(null)
  const [isSavingEdit, setIsSavingEdit] = useState(false)
  const [isRotatingToken, setIsRotatingToken] = useState(false)
  const [editForm, setEditForm] = useState({
    name: "",
    urls: [""],
    enabled: true,
    proxyMode: "direct" as "direct" | "relay",
    interval: String(DEFAULT_PROVIDER_INTERVAL),
    autoSync: false,
    syncInterval: String(DEFAULT_AUTO_SYNC_INTERVAL),
    namePrefix: "",
    filter: "",
    excludeFilter: "",
    relayUrl: "",
    fetchProxy: { ...EMPTY_FETCH_PROXY },
  })

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch("/api/subscriptions")
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "获取订阅失败"))
      }
      const data = await res.json()
      if (!Array.isArray(data)) {
        throw new Error("订阅列表响应格式无效")
      }
      setSubscriptions(data)
    } catch (error) {
      console.error("获取订阅失败:", error)
      showToast({
        title: "获取订阅失败",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  const toggleExpand = (subId: string) => {
    setExpandedSubs((prev) => {
      const next = new Set(prev)
      if (next.has(subId)) {
        next.delete(subId)
      } else {
        next.add(subId)
      }
      return next
    })
  }

  const handleCopyRelayUrl = async (url: string, id: string) => {
    const ok = await copyToClipboard(url)
    if (!ok) {
      showToast({ title: "复制失败", description: "请手动复制链接", variant: "destructive" })
      return
    }
    setCopiedId(id)
    showToast({ title: "已复制中转链接", variant: "success" })
    setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr))
    }, 2000)
  }

  const handleAddOpenChange = (open: boolean) => {
    setIsAddOpen(open)
    if (!open) {
      setAddTab("url")
      setNewSub({
        name: "",
        urls: [""],
        proxyMode: "direct",
        interval: String(DEFAULT_PROVIDER_INTERVAL),
        autoSync: true,
        syncInterval: String(DEFAULT_AUTO_SYNC_INTERVAL),
        namePrefix: "",
        filter: "",
        excludeFilter: DEFAULT_EXCLUDE_FILTER,
        fetchProxy: { ...EMPTY_FETCH_PROXY },
      })
      setYamlContent("")
    }
  }

  const handleAdd = async () => {
    if (isAdding) return

    const trimmedName = newSub.name.trim()
    const trimmedYaml = yamlContent.trim()

    if (!trimmedName) {
      showToast({ title: "请填写订阅名称", variant: "destructive" })
      return
    }

    let cleanedUrls: string[] = []
    if (addTab === "url") {
      const checked = validateUrlsBeforeSubmit(newSub.urls)
      if (!checked.ok) {
        showToast({
          title: checked.title,
          description: checked.description,
          variant: "destructive",
        })
        return
      }
      if (checked.urls.length === 0) {
        showToast({ title: "请填写订阅链接", variant: "destructive" })
        return
      }
      cleanedUrls = checked.urls
    }

    if (addTab === "yaml" && !trimmedYaml) {
      showToast({ title: "请粘贴 YAML 内容", variant: "destructive" })
      return
    }

    const intervalNum = Number(newSub.interval.trim())
    if (!Number.isInteger(intervalNum) || intervalNum < 60 || intervalNum > 604800) {
      showToast({ title: "刷新间隔必须为 60-604800 秒之间的整数", variant: "destructive" })
      return
    }

    const syncIntervalNum = Number(newSub.syncInterval.trim())
    if (
      addTab === "url" &&
      (!Number.isInteger(syncIntervalNum) ||
        syncIntervalNum < MIN_AUTO_SYNC_INTERVAL ||
        syncIntervalNum > MAX_AUTO_SYNC_INTERVAL)
    ) {
      showToast({
        title: `自动同步周期必须为 ${MIN_AUTO_SYNC_INTERVAL}-${MAX_AUTO_SYNC_INTERVAL} 秒之间的整数`,
        variant: "destructive",
      })
      return
    }

    if (newSub.filter.trim()) {
      const check = compileClashRegex(newSub.filter.trim())
      if (!check.ok) {
        showToast({ title: "包含正则无效", description: check.error, variant: "destructive" })
        return
      }
    }

    if (newSub.excludeFilter.trim()) {
      const check = compileClashRegex(newSub.excludeFilter.trim())
      if (!check.ok) {
        showToast({ title: "排除正则无效", description: check.error, variant: "destructive" })
        return
      }
    }

    setIsAdding(true)
    try {
      const payload: Record<string, unknown> = {
        name: trimmedName,
        proxyMode: addTab === "yaml" ? "relay" : newSub.proxyMode,
        interval: intervalNum,
        autoSync: addTab === "url" ? newSub.autoSync : false,
        syncInterval: addTab === "url" ? syncIntervalNum : DEFAULT_AUTO_SYNC_INTERVAL,
        namePrefix: newSub.namePrefix,
        filter: newSub.filter.trim(),
        excludeFilter: newSub.excludeFilter.trim(),
        fetchProxy: toFetchProxyPayload(newSub.fetchProxy),
      }
      if (addTab === "url") {
        payload.urls = cleanedUrls
        payload.url = cleanedUrls.join("\n")
      } else {
        payload.yamlContent = trimmedYaml
      }

      const res = await fetch("/api/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const errMsg = await readErrorMessage(res, "添加订阅失败")
        showToast({ title: "添加订阅失败", description: errMsg, variant: "destructive" })
        return
      }

      const sub = await res.json()
      await fetchData()
      handleAddOpenChange(false)
      const desc = sub.nodeCount
        ? `导入 ${sub.nodeCount} 个节点`
        : `${sub.name}（可在配置页作为代理集直接拖入分组）`
      showToast({ title: "添加成功", description: desc, variant: "success" })
    } catch (error) {
      console.error("添加订阅失败:", error)
      showToast({ title: "添加订阅失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setIsAdding(false)
    }
  }

  const openEditDialog = (sub: SubscriptionWithGroups) => {
    const parsedUrls = parseSubscriptionUrls(sub.urls ?? sub.url)
    const hasUrl = parsedUrls.length > 0
    const effectiveMode: "direct" | "relay" =
      sub.proxyMode === "relay" || !hasUrl ? "relay" : "direct"

    setEditingSub(sub)
    setEditForm({
      name: sub.name,
      urls: parsedUrls.length > 0 ? parsedUrls : [""],
      enabled: sub.enabled,
      proxyMode: effectiveMode,
      interval: String(sub.interval ?? DEFAULT_PROVIDER_INTERVAL),
      autoSync: hasUrl ? Boolean(sub.autoSync) : false,
      syncInterval: String(sub.syncInterval ?? DEFAULT_AUTO_SYNC_INTERVAL),
      namePrefix: sub.namePrefix ?? "",
      filter: sub.filter ?? "",
      excludeFilter: sub.excludeFilter ?? "",
      relayUrl: sub.relayUrl ?? "",
      fetchProxy: toFetchProxyValue(sub.fetchProxy),
    })
  }

  const handleSaveEdit = async () => {
    if (!editingSub || isSavingEdit) return

    const trimmedName = editForm.name.trim()
    if (!trimmedName) {
      showToast({ title: "订阅名称不能为空", variant: "destructive" })
      return
    }

    const checkedUrls = validateUrlsBeforeSubmit(editForm.urls)
    if (!checkedUrls.ok) {
      showToast({
        title: checkedUrls.title,
        description: checkedUrls.description,
        variant: "destructive",
      })
      return
    }
    const cleanedUrls = checkedUrls.urls
    const hasUrl = cleanedUrls.length > 0

    if (editForm.proxyMode === "direct" && !hasUrl) {
      showToast({ title: "直连模式必须填写远程订阅链接", variant: "destructive" })
      return
    }

    const intervalNum = Number(editForm.interval.trim())
    if (!Number.isInteger(intervalNum) || intervalNum < 60 || intervalNum > 604800) {
      showToast({ title: "刷新间隔必须为 60-604800 秒之间的整数", variant: "destructive" })
      return
    }

    const syncIntervalNum = Number(editForm.syncInterval.trim())
    if (
      hasUrl &&
      (!Number.isInteger(syncIntervalNum) ||
        syncIntervalNum < MIN_AUTO_SYNC_INTERVAL ||
        syncIntervalNum > MAX_AUTO_SYNC_INTERVAL)
    ) {
      showToast({
        title: `自动同步周期必须为 ${MIN_AUTO_SYNC_INTERVAL}-${MAX_AUTO_SYNC_INTERVAL} 秒之间的整数`,
        variant: "destructive",
      })
      return
    }

    if (editForm.filter.trim()) {
      const check = compileClashRegex(editForm.filter.trim())
      if (!check.ok) {
        showToast({ title: "包含正则无效", description: check.error, variant: "destructive" })
        return
      }
    }

    if (editForm.excludeFilter.trim()) {
      const check = compileClashRegex(editForm.excludeFilter.trim())
      if (!check.ok) {
        showToast({ title: "排除正则无效", description: check.error, variant: "destructive" })
        return
      }
    }

    setIsSavingEdit(true)
    try {
      const res = await fetch("/api/subscriptions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingSub.id,
          name: trimmedName,
          url: cleanedUrls.join("\n"),
          urls: cleanedUrls,
          enabled: editForm.enabled,
          proxyMode: hasUrl ? editForm.proxyMode : "relay",
          interval: intervalNum,
          autoSync: hasUrl && editForm.enabled ? editForm.autoSync : false,
          ...(hasUrl ? { syncInterval: syncIntervalNum } : {}),
          namePrefix: editForm.namePrefix,
          filter: editForm.filter.trim(),
          excludeFilter: editForm.excludeFilter.trim(),
          fetchProxy: toFetchProxyPayload(editForm.fetchProxy),
        }),
      })

      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "保存设置失败"))
      }

      const result = (await res.json()) as {
        configsUpdated?: number
        configsFailed?: string[]
      }
      await fetchData()
      setEditingSub(null)

      const linked = result.configsUpdated
        ? `，并已联动重生成 ${result.configsUpdated} 份配置`
        : ""
      const failed = Array.isArray(result.configsFailed) && result.configsFailed.length > 0
      showToast({
        title: "保存成功",
        description: failed
          ? `设置已更新${linked}，${result.configsFailed!.length} 份配置重生成失败`
          : `订阅设置已更新${linked}`,
        variant: failed ? "destructive" : "success",
      })
    } catch (error) {
      console.error("保存订阅设置失败:", error)
      showToast({
        title: "保存失败",
        description: error instanceof Error ? error.message : "更新订阅设置失败",
        variant: "destructive",
      })
    } finally {
      setIsSavingEdit(false)
    }
  }

  const handleRotateToken = async () => {
    if (!editingSub || isRotatingToken) return
    const confirmed = await confirm({
      title: "重置中转链接令牌",
      description: "重置后原中转链接将立即失效，引用了该订阅的配置会自动重生成为新链接。确定继续吗？",
      confirmText: "重置令牌",
      variant: "destructive",
    })
    if (!confirmed) return

    setIsRotatingToken(true)
    try {
      const res = await fetch("/api/subscriptions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: editingSub.id, action: "rotateToken" }),
      })
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "重置令牌失败"))
      }
      const data = (await res.json()) as { relayUrl?: string; configsUpdated?: number }
      if (data.relayUrl) {
        setEditForm((prev) => ({ ...prev, relayUrl: data.relayUrl! }))
      }
      await fetchData()
      showToast({
        title: "令牌已重置",
        description: data.configsUpdated
          ? `已更新中转链接，并同步重生成 ${data.configsUpdated} 份配置`
          : "已生成新的中转链接",
        variant: "success",
      })
    } catch (error) {
      showToast({
        title: "重置失败",
        description: error instanceof Error ? error.message : "重置令牌失败",
        variant: "destructive",
      })
    } finally {
      setIsRotatingToken(false)
    }
  }

  const handleSync = async (id: string) => {
    if (syncingIds.has(id)) return

    setSyncingIds((prev) => new Set(prev).add(id))
    try {
      const res = await fetch("/api/subscriptions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action: "sync" }),
      })

      if (!res.ok) {
        const errMsg = await readErrorMessage(res, "同步失败")
        showToast({ title: "同步失败", description: errMsg, variant: "destructive" })
        return
      }

      const result = await res.json()
      if (result?.success) {
        const linked = result.configsUpdated
          ? `，联动更新 ${result.configsUpdated} 份配置`
          : result.skippedRegenerate
            ? "，节点无变化"
            : ""
        const failed = Array.isArray(result.configsFailed) && result.configsFailed.length > 0
        showToast({
          title: "同步成功",
          description: failed
            ? `获取到 ${result.count} 个节点${linked}，${result.configsFailed.length} 份配置重生成失败`
            : `获取到 ${result.count} 个节点，已分配到「${result.groupName}」分组${linked}`,
          variant: failed ? "destructive" : "success",
        })
        await fetchData()
      } else {
        showToast({
          title: "同步失败",
          description: result?.error || "未知错误",
          variant: "destructive",
        })
      }
    } catch (error) {
      console.error("同步失败:", error)
      showToast({ title: "同步失败", description: "请检查订阅链接是否有效", variant: "destructive" })
    } finally {
      setSyncingIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      await fetchData().catch(() => undefined)
    }
  }

  const handleSyncAll = async () => {
    if (isSyncingAll) return
    setIsSyncingAll(true)
    try {
      const res = await fetch("/api/subscriptions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "syncAll" }),
      })
      if (!res.ok) {
        const errMsg = await readErrorMessage(res, "全部同步失败")
        showToast({ title: "全部同步失败", description: errMsg, variant: "destructive" })
        return
      }
      const result = (await res.json()) as {
        total?: number
        succeeded?: number
        failed?: number
        skipped?: number
        configsUpdated?: number
        configsFailed?: string[]
      }
      await fetchData()

      const total = result.total ?? 0
      if (total === 0) {
        showToast({
          title: "没有可同步的远程订阅",
          description: "仅对已启用且填写了远程链接的订阅执行同步",
        })
        return
      }

      const succeeded = result.succeeded ?? 0
      const failed = result.failed ?? 0
      const updated = result.configsUpdated ?? 0
      const cfgFailed = result.configsFailed?.length ?? 0
      const parts = [`成功 ${succeeded}/${total}`]
      if (failed > 0) parts.push(`失败 ${failed}`)
      if (updated > 0) parts.push(`联动更新 ${updated} 份配置`)
      if (cfgFailed > 0) parts.push(`${cfgFailed} 份配置重生成失败`)
      showToast({
        title: failed > 0 || cfgFailed > 0 ? "全部同步完成（部分失败）" : "全部同步完成",
        description: parts.join("，"),
        variant: failed > 0 || cfgFailed > 0 ? "destructive" : "success",
      })
    } catch (error) {
      console.error("全部同步失败:", error)
      showToast({
        title: "全部同步失败",
        description: "网络错误，请稍后重试",
        variant: "destructive",
      })
    } finally {
      setIsSyncingAll(false)
    }
  }

  const handleDelete = async (id: string, name: string) => {
    const confirmed = await confirm({
      title: "删除订阅",
      description: `确定要删除订阅「${name}」吗？关联的节点和分组也会被删除。`,
      variant: "destructive",
    })
    if (!confirmed) return

    try {
      const initial = await fetch(`/api/subscriptions?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      })
      const res = await retryDeleteWithReferenceGuard({
        response: initial,
        forceUrl: `/api/subscriptions?id=${encodeURIComponent(id)}&force=true`,
        confirm,
        title: "该订阅或其分组仍被配置引用",
      })
      if (!res) return

      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "删除订阅失败"))
      }

      setSubscriptions((prev) => prev.filter((s) => s.id !== id))
      setExpandedSubs((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      showToast({ title: "已删除", variant: "success" })
    } catch (error) {
      console.error("删除订阅失败:", error)
      showToast({
        title: "删除失败",
        description: error instanceof Error ? error.message : "删除订阅失败",
        variant: "destructive",
      })
    }
  }

  const enabledRemoteCount = subscriptions.filter(
    (s) => s.enabled && hasSubscriptionUrls(s.urls ?? s.url)
  ).length

  if (loading) {
    return <PageLoading />
  }

  return (
    <>
      <PageHeader title="订阅管理" description="管理 Clash 订阅链接、定时自动同步、代理集拉取模式与节点过滤">
        {canWriteSubscriptions && (
          <>
            {enabledRemoteCount > 0 && (
              <Button
                variant="outline"
                size="sm"
                onClick={handleSyncAll}
                disabled={isSyncingAll}
              >
                {isSyncingAll ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                全部同步
              </Button>
            )}
            <Button size="sm" onClick={() => setIsAddOpen(true)}>
              <Plus />
              添加订阅
            </Button>
          </>
        )}
      </PageHeader>

      {subscriptions.length === 0 ? (
        <EmptyState
          icon={Rss}
          title="暂无订阅"
          description={
            canWriteSubscriptions
              ? "添加一个订阅链接，或在 YAML 标签页里直接粘贴 Clash 配置内容"
              : "当前还没有已添加的订阅"
          }
          action={
            canWriteSubscriptions ? (
              <Button size="sm" onClick={() => setIsAddOpen(true)}>
                <Plus />
                添加订阅
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="divide-y rounded-lg border bg-card">
          {subscriptions.map((sub) => {
            const isSyncing = syncingIds.has(sub.id)
            const isExpanded = expandedSubs.has(sub.id)
            const subUrls = parseSubscriptionUrls(sub.urls ?? sub.url)
            const hasUrl = subUrls.length > 0
            const isMultiUrl = subUrls.length > 1
            const isRelay = sub.proxyMode === "relay" || !hasUrl
            const isAutoSyncOn = hasUrl && Boolean(sub.autoSync)
            const isSyncFailed = sub.lastSyncStatus === "failed"
            const hasSyncWarning = sub.lastSyncStatus === "success" && Boolean(sub.lastSyncError)
            const groupsCount = sub.groups?.length || 0
            const nodeCount = sub._count?.nodes || 0

            return (
              <div key={sub.id} className="p-4">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-muted/40">
                    <Rss className="h-3.5 w-3.5 text-muted-foreground" />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="truncate text-[13px] font-medium text-foreground">{sub.name}</p>
                      <Badge variant={sub.enabled ? "success" : "secondary"}>
                        {sub.enabled ? "启用" : "禁用"}
                      </Badge>
                      <Badge variant="secondary">
                        {isRelay ? "中转" : "直连"} · {formatIntervalLabel(sub.interval)}
                      </Badge>
                      {isMultiUrl && (
                        <Badge variant="outline">{subUrls.length} 个链接</Badge>
                      )}
                      {isAutoSyncOn && (
                        <Badge
                          variant={sub.enabled ? "outline" : "secondary"}
                          className="gap-1"
                        >
                          <Clock className="h-3 w-3" />
                          {sub.enabled
                            ? `自动同步 · ${formatAutoSyncIntervalLabel(sub.syncInterval)}`
                            : "自动同步已暂停"}
                        </Badge>
                      )}
                      {isSyncFailed && (
                        <Badge variant="destructive" className="gap-1">
                          <AlertCircle className="h-3 w-3" />
                          同步失败
                        </Badge>
                      )}
                      {sub.namePrefix ? (
                        <Badge variant="mono" className="hidden sm:inline-flex">
                          前缀: {sub.namePrefix}
                        </Badge>
                      ) : null}
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                        {nodeCount} 节点
                      </span>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                      {hasUrl
                        ? isMultiUrl
                          ? `${subUrls[0]} 等 ${subUrls.length} 个链接${sub.urlMasked ? "（机场链接已脱敏）" : ""}`
                          : sub.urlMasked
                            ? `${subUrls[0]}（机场链接已脱敏）`
                            : subUrls[0]
                        : "本地 YAML 导入（通过本系统中转下发）"}
                    </p>
                    {(sub.lastSyncAt || (isAutoSyncOn && sub.enabled && sub.nextSyncAt)) && (
                      <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-muted-foreground">
                        {sub.lastSyncAt && <span>上次同步：{formatDate(sub.lastSyncAt)}</span>}
                        {isAutoSyncOn && sub.enabled && sub.nextSyncAt && (
                          <span>下次同步：{formatDate(sub.nextSyncAt)}</span>
                        )}
                      </div>
                    )}
                    {isSyncFailed && sub.lastSyncError && (
                      <p className="mt-1 flex items-start gap-1 text-[11px] text-destructive">
                        <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                        <span className="break-all">失败原因：{sub.lastSyncError}</span>
                      </p>
                    )}
                    {hasSyncWarning && sub.lastSyncError && (
                      <p className="mt-1 flex items-start gap-1 text-[11px] text-[hsl(var(--warning))]">
                        <AlertCircle className="mt-0.5 h-3 w-3 shrink-0" />
                        <span className="break-all">{sub.lastSyncError}</span>
                      </p>
                    )}
                  </div>

                  <div className="flex w-full shrink-0 items-center justify-end gap-1 sm:w-auto sm:justify-start">
                    {isRelay && sub.relayUrl && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        title="复制代理集中转链接"
                        aria-label={`复制 ${sub.name} 中转链接`}
                        onClick={() => handleCopyRelayUrl(sub.relayUrl!, sub.id)}
                      >
                        {copiedId === sub.id ? (
                          <Check className="text-[hsl(var(--success))]" />
                        ) : (
                          <Copy />
                        )}
                      </Button>
                    )}
                    {canWriteSubscriptions && (
                      <>
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleSync(sub.id)}
                          disabled={isSyncing}
                        >
                          {isSyncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                          {hasUrl ? "同步" : "重新解析"}
                        </Button>
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          title="编辑订阅与代理集设置"
                          aria-label={`编辑订阅 ${sub.name}`}
                          onClick={() => openEditDialog(sub)}
                        >
                          <Pencil />
                        </Button>
                      </>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => toggleExpand(sub.id)}
                      aria-label={isExpanded ? `收起 ${sub.name} 分组` : `展开 ${sub.name} 分组`}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? <ChevronDown /> : <ChevronRight />}
                    </Button>
                    {canWriteSubscriptions && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`删除订阅 ${sub.name}`}
                        title="删除订阅"
                        className="hover:bg-destructive/10 hover:text-destructive"
                        onClick={() => handleDelete(sub.id, sub.name)}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                </div>

                {/* 展开显示多条订阅链接与分组信息（空分组也给出明确提示） */}
                {isExpanded && (
                  <div className="mt-4 space-y-4 pl-12">
                    {isMultiUrl && (
                      <div>
                        <p className="text-label">订阅链接（{subUrls.length}）</p>
                        <div className="mt-2 space-y-1.5">
                          {subUrls.map((itemUrl, idx) => (
                            <div
                              key={`${sub.id}-url-${idx}`}
                              className="flex items-center gap-2 rounded-md border bg-muted/20 px-2.5 py-1.5"
                            >
                              <span className="w-5 shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
                                {idx + 1}.
                              </span>
                              <span
                                className="min-w-0 flex-1 break-all font-mono text-[11px] text-foreground"
                                title={itemUrl}
                              >
                                {itemUrl}
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    <div>
                      <p className="text-label">分组列表</p>
                      {groupsCount > 0 ? (
                        <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                          {sub.groups!.map((group) => (
                            <div
                              key={group.id}
                              className="flex items-center gap-2 rounded-md border bg-muted/30 px-2 py-1.5"
                            >
                              <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                              <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">
                                {group.name}
                              </span>
                              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                                {group._count?.nodes || 0}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="mt-1.5 text-[12px] text-muted-foreground">
                          暂无节点池分组。配置页可直接将该订阅作为代理集拖入分组，或点上方「同步」拉取节点入库。
                        </p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* 添加订阅对话框 */}
      <Dialog open={isAddOpen} onOpenChange={handleAddOpenChange}>
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>添加订阅</DialogTitle>
            <DialogDescription>
              远程链接可由服务端定时自动同步到节点池，也可作为代理集（proxy-providers）由客户端定时拉取
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <Label htmlFor="sub-name">订阅名称</Label>
              <Input
                id="sub-name"
                placeholder="例如: 机场A"
                value={newSub.name}
                onChange={(e) => setNewSub((prev) => ({ ...prev, name: e.target.value }))}
              />
            </div>

            <Tabs value={addTab} onValueChange={setAddTab}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="url">
                  <Rss className="h-3.5 w-3.5" />
                  远程订阅
                </TabsTrigger>
                <TabsTrigger value="yaml">
                  <FileText className="h-3.5 w-3.5" />
                  YAML 导入
                </TabsTrigger>
              </TabsList>

              <TabsContent value="url" className="space-y-1.5">
                <SubscriptionUrlsInput
                  idPrefix="add-sub"
                  label="订阅链接"
                  urls={newSub.urls}
                  onChange={(nextUrls) => setNewSub((prev) => ({ ...prev, urls: nextUrls }))}
                  disabled={isAdding}
                />
              </TabsContent>

              <TabsContent value="yaml" className="space-y-1.5">
                <Label htmlFor="sub-yaml">YAML 内容</Label>
                <Textarea
                  id="sub-yaml"
                  placeholder={"mixed-port: 7890\nproxies:\n  - name: 节点1\n    type: trojan\n    …"}
                  value={yamlContent}
                  onChange={(e) => setYamlContent(e.target.value)}
                  className="min-h-[160px] font-mono text-[12px] leading-relaxed"
                />
                <p className="text-[11px] text-muted-foreground">
                  直接粘贴 Clash 配置文件或节点 URL 列表（仅支持通过本系统中转下发）
                </p>
              </TabsContent>
            </Tabs>

            <div className="grid grid-cols-1 gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-[12px]">代理集下发模式</Label>
                <Select
                  value={addTab === "yaml" ? "relay" : newSub.proxyMode}
                  disabled={addTab === "yaml"}
                  onValueChange={(value) =>
                    setNewSub((prev) => ({ ...prev, proxyMode: value as "direct" | "relay" }))
                  }
                >
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="direct">直连模式（客户端直连机场）</SelectItem>
                    <SelectItem value="relay">中转模式（隐藏原链接/防兼容问题）</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">客户端刷新间隔</Label>
                <Select
                  value={newSub.interval}
                  onValueChange={(value) => setNewSub((prev) => ({ ...prev, interval: value }))}
                >
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {INTERVAL_PRESETS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <AutoSyncFields
              idPrefix="add-sub"
              hasUrl={addTab === "url"}
              enabled
              autoSync={newSub.autoSync}
              syncInterval={newSub.syncInterval}
              onAutoSyncChange={(checked) => setNewSub((prev) => ({ ...prev, autoSync: checked }))}
              onSyncIntervalChange={(value) =>
                setNewSub((prev) => ({ ...prev, syncInterval: value }))
              }
            />

            <FetchProxyFields
              idPrefix="add-sub"
              value={newSub.fetchProxy}
              onChange={(value) => setNewSub((prev) => ({ ...prev, fetchProxy: value }))}
            />

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="sub-prefix" className="text-[12px]">
                  节点名前缀（防多机场重名，可选）
                </Label>
                <button
                  type="button"
                  onClick={() =>
                    setNewSub((prev) => ({
                      ...prev,
                      namePrefix: prev.name.trim() ? `[${prev.name.trim()}] ` : "[机场] ",
                    }))
                  }
                  className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  使用订阅名作前缀
                </button>
              </div>
              <Input
                id="sub-prefix"
                placeholder="例如：[机场A] "
                value={newSub.namePrefix}
                onChange={(e) => setNewSub((prev) => ({ ...prev, namePrefix: e.target.value }))}
                className="h-8 font-mono text-[12px]"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="sub-filter" className="text-[12px]">
                包含节点正则（可选）
              </Label>
              <Input
                id="sub-filter"
                placeholder="留空表示不过滤，例如：(?i)香港|日本|新加坡"
                value={newSub.filter}
                onChange={(e) => setNewSub((prev) => ({ ...prev, filter: e.target.value }))}
                className="h-8 font-mono text-[12px]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="sub-exclude-filter" className="text-[12px]">
                  排除节点正则（可选）
                </Label>
                <button
                  type="button"
                  onClick={() =>
                    setNewSub((prev) => ({ ...prev, excludeFilter: DEFAULT_EXCLUDE_FILTER }))
                  }
                  className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  恢复默认排除规则
                </button>
              </div>
              <Input
                id="sub-exclude-filter"
                placeholder="例如：(?i)剩余|流量|到期|官网"
                value={newSub.excludeFilter}
                onChange={(e) =>
                  setNewSub((prev) => ({ ...prev, excludeFilter: e.target.value }))
                }
                className="h-8 font-mono text-[12px]"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => handleAddOpenChange(false)}>
              取消
            </Button>
            <Button onClick={handleAdd} disabled={isAdding}>
              {isAdding ? "提交中…" : addTab === "yaml" ? "导入" : "添加订阅"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 编辑订阅弹窗 */}
      <Dialog
        open={Boolean(editingSub)}
        onOpenChange={(open) => {
          if (!open && !isSavingEdit && !isRotatingToken) setEditingSub(null)
        }}
      >
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>编辑订阅</DialogTitle>
            <DialogDescription>
              修改代理集模式、刷新间隔、自动同步或筛选规则后，引用该订阅的配置将自动重生成
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="flex items-center justify-between gap-4">
              <div className="flex-1 space-y-1.5">
                <Label htmlFor="edit-sub-name">订阅名称</Label>
                <Input
                  id="edit-sub-name"
                  value={editForm.name}
                  onChange={(e) => setEditForm((prev) => ({ ...prev, name: e.target.value }))}
                />
              </div>
              <label className="mt-6 flex cursor-pointer items-center gap-2 text-[12px]">
                <Checkbox
                  checked={editForm.enabled}
                  onCheckedChange={(checked) =>
                    setEditForm((prev) => ({ ...prev, enabled: checked === true }))
                  }
                />
                <span>启用订阅</span>
              </label>
            </div>

            <SubscriptionUrlsInput
              idPrefix="edit-sub"
              label="订阅链接（本地导入可留空）"
              urls={editForm.urls}
              allowEmpty
              disabled={isSavingEdit || isRotatingToken}
              onChange={(nextUrls) => {
                const hasNextUrl = hasSubscriptionUrls(nextUrls)
                setEditForm((prev) => ({
                  ...prev,
                  urls: nextUrls,
                  proxyMode: hasNextUrl ? prev.proxyMode : "relay",
                  autoSync: hasNextUrl ? prev.autoSync : false,
                }))
              }}
            />

            <div className="grid grid-cols-1 gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-[12px]">代理集下发模式</Label>
                <Select
                  value={hasSubscriptionUrls(editForm.urls) ? editForm.proxyMode : "relay"}
                  disabled={!hasSubscriptionUrls(editForm.urls)}
                  onValueChange={(value) =>
                    setEditForm((prev) => ({ ...prev, proxyMode: value as "direct" | "relay" }))
                  }
                >
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="direct">直连模式（客户端直连机场）</SelectItem>
                    <SelectItem value="relay">中转模式（本系统转发过滤）</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-[12px]">客户端刷新间隔（秒）</Label>
                <Input
                  value={editForm.interval}
                  onChange={(e) => setEditForm((prev) => ({ ...prev, interval: e.target.value }))}
                  className="h-8 font-mono text-[12px]"
                />
              </div>
            </div>

            <AutoSyncFields
              idPrefix="edit-sub"
              hasUrl={hasSubscriptionUrls(editForm.urls)}
              enabled={editForm.enabled}
              autoSync={editForm.autoSync}
              syncInterval={editForm.syncInterval}
              onAutoSyncChange={(checked) =>
                setEditForm((prev) => ({ ...prev, autoSync: checked }))
              }
              onSyncIntervalChange={(value) =>
                setEditForm((prev) => ({ ...prev, syncInterval: value }))
              }
            />

            {(editForm.proxyMode === "relay" || !hasSubscriptionUrls(editForm.urls)) &&
              editForm.relayUrl && (
              <div className="space-y-1.5 rounded-md border bg-muted/25 p-3">
                <Label className="text-[12px]">中转代理集链接（供客户端 proxy-providers 拉取）</Label>
                <div className="flex flex-wrap items-center gap-1.5">
                  <Input
                    value={editForm.relayUrl}
                    readOnly
                    className="h-8 min-w-0 flex-1 font-mono text-[11px]"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() =>
                      editingSub && handleCopyRelayUrl(editForm.relayUrl, `${editingSub.id}-edit`)
                    }
                  >
                    {editingSub && copiedId === `${editingSub.id}-edit` ? (
                      <Check className="h-3.5 w-3.5 text-[hsl(var(--success))]" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                    复制
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleRotateToken}
                    disabled={isRotatingToken}
                    title="作废旧链接并生成新令牌"
                  >
                    {isRotatingToken ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <KeyRound className="h-3.5 w-3.5" />
                    )}
                    重置
                  </Button>
                </div>
              </div>
            )}

            <FetchProxyFields
              idPrefix="edit-sub"
              value={editForm.fetchProxy}
              onChange={(value) => setEditForm((prev) => ({ ...prev, fetchProxy: value }))}
            />

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="edit-sub-prefix" className="text-[12px]">
                  节点名前缀
                </Label>
                <button
                  type="button"
                  onClick={() =>
                    setEditForm((prev) => ({
                      ...prev,
                      namePrefix: prev.name.trim() ? `[${prev.name.trim()}] ` : "[机场] ",
                    }))
                  }
                  className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  使用订阅名作前缀
                </button>
              </div>
              <Input
                id="edit-sub-prefix"
                placeholder="例如：[机场A] "
                value={editForm.namePrefix}
                onChange={(e) => setEditForm((prev) => ({ ...prev, namePrefix: e.target.value }))}
                className="h-8 font-mono text-[12px]"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="edit-sub-filter" className="text-[12px]">
                包含节点正则（filter）
              </Label>
              <Input
                id="edit-sub-filter"
                placeholder="留空表示不过滤"
                value={editForm.filter}
                onChange={(e) => setEditForm((prev) => ({ ...prev, filter: e.target.value }))}
                className="h-8 font-mono text-[12px]"
              />
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <Label htmlFor="edit-sub-exclude-filter" className="text-[12px]">
                  排除节点正则（exclude-filter）
                </Label>
                <button
                  type="button"
                  onClick={() =>
                    setEditForm((prev) => ({ ...prev, excludeFilter: DEFAULT_EXCLUDE_FILTER }))
                  }
                  className="rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
                >
                  填入默认排除规则
                </button>
              </div>
              <Input
                id="edit-sub-exclude-filter"
                placeholder="例如：(?i)剩余|流量|到期|官网"
                value={editForm.excludeFilter}
                onChange={(e) =>
                  setEditForm((prev) => ({ ...prev, excludeFilter: e.target.value }))
                }
                className="h-8 font-mono text-[12px]"
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={isSavingEdit || isRotatingToken}
              onClick={() => setEditingSub(null)}
            >
              取消
            </Button>
            <Button type="button" onClick={handleSaveEdit} disabled={isSavingEdit || isRotatingToken}>
              {isSavingEdit && <Loader2 className="animate-spin" />}
              保存更改
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
