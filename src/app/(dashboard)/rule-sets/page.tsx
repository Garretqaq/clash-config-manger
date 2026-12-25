"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Plus,
  Pencil,
  Trash2,
  Copy,
  Check,
  Server,
  ListFilter,
  Link2,
  Search,
  Settings2,
  RefreshCw,
  KeyRound,
  Loader2,
} from "lucide-react"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { EmptyState, ErrorState, PageLoading } from "@/components/ui/states"
import { showToast } from "@/components/ui/toast"
import { showConfirm } from "@/components/ui/confirm-dialog"
import { copyToClipboard } from "@/lib/utils"
import { useAuth } from "@/contexts/AuthContext"
import {
  EMPTY_FETCH_PROXY,
  FetchProxyFields,
  toFetchProxyPayload,
  toFetchProxyValue,
  type FetchProxyValue,
} from "@/components/subscription/FetchProxyFields"
import { BatchRuleProviderDialog } from "@/components/rule-sets/BatchRuleProviderDialog"
import type { HostedRuleSetRecord, RuleProviderRecord, RuleSnippetRecord } from "@/lib/types"

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text()
    if (!text) return fallback
    const data = JSON.parse(text) as { error?: unknown }
    return typeof data.error === "string" && data.error ? data.error : fallback
  } catch {
    return fallback
  }
}

function formatBytes(size: number | null | undefined): string {
  if (typeof size !== "number" || !Number.isFinite(size) || size < 0) return ""
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(2)} MB`
}

function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return ""
  const ts = new Date(iso).getTime()
  if (!Number.isFinite(ts)) return ""
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000))
  if (diffSec < 60) return "刚刚"
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`
  return `${Math.floor(diffSec / 86400)} 天前`
}

function getProxyBadgeLabel(record: RuleProviderRecord): string | null {
  const fp = record.fetchProxy
  if (!fp || fp.mode === "direct") return null
  if (fp.mode === "channel") {
    return `代理: ${fp.channelName || "网关通道"}`
  }
  if (fp.mode === "node") {
    return `代理: ${fp.nodeName || "节点"}`
  }
  if (fp.mode === "manual") {
    return `代理: ${fp.host}:${fp.port}`
  }
  return null
}

function getCacheStatusText(record: RuleProviderRecord): { text: string; stale: boolean } {
  const cache = record.cache
  if (!cache || !cache.cached) {
    return { text: "未缓存（首次请求或点击刷新时拉取）", stale: true }
  }
  if (!cache.urlMatches) {
    return { text: "缓存与当前源地址不一致，建议刷新", stale: true }
  }
  const parts = ["已缓存"]
  const sizeText = formatBytes(cache.size)
  if (sizeText) parts.push(sizeText)
  const timeText = formatRelativeTime(cache.fetchedAt)
  if (timeText) parts.push(timeText)
  return { text: parts.join(" · "), stale: false }
}

interface ProviderForm {
  name: string
  type: string
  behavior: string
  format: string
  url: string
  path: string
  interval: string
  proxyMode: "direct" | "relay"
  fetchProxy: FetchProxyValue
  relayUrl: string
}

const EMPTY_PROVIDER_FORM: ProviderForm = {
  name: "",
  type: "http",
  behavior: "domain",
  format: "yaml",
  url: "",
  path: "",
  interval: "86400",
  proxyMode: "direct",
  fetchProxy: { ...EMPTY_FETCH_PROXY },
  relayUrl: "",
}

interface HostedForm {
  name: string
  behavior: string
  format: string
  content: string
}

const EMPTY_HOSTED_FORM: HostedForm = {
  name: "",
  behavior: "domain",
  format: "yaml",
  content: "",
}

interface SnippetForm {
  name: string
  description: string
  rulesText: string
  providerIds: string[]
}

const EMPTY_SNIPPET_FORM: SnippetForm = {
  name: "",
  description: "",
  rulesText: "",
  providerIds: [],
}

export default function RuleSetsPage() {
  const { canWrite } = useAuth()
  const canWriteRuleSets = canWrite("rule-sets")
  const [providers, setProviders] = useState<RuleProviderRecord[]>([])
  const [hosted, setHosted] = useState<HostedRuleSetRecord[]>([])
  const [snippets, setSnippets] = useState<RuleSnippetRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  // 筛选与批量选择状态
  const [searchQuery, setSearchQuery] = useState("")
  const [modeFilter, setModeFilter] = useState<"all" | "relay" | "direct" | "file">("all")
  const [usageFilter, setUsageFilter] = useState<"all" | "used" | "unused">("all")
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [batchDialogOpen, setBatchDialogOpen] = useState(false)
  const [refreshingIds, setRefreshingIds] = useState<Set<string>>(new Set())
  const [batchRefreshing, setBatchRefreshing] = useState(false)
  const [batchDeleting, setBatchDeleting] = useState(false)
  const [copiedRelayId, setCopiedRelayId] = useState<string | null>(null)

  const [providerDialog, setProviderDialog] = useState<{ open: boolean; editingId: string | null }>(
    { open: false, editingId: null }
  )
  const [providerForm, setProviderForm] = useState<ProviderForm>(EMPTY_PROVIDER_FORM)
  const [savingProvider, setSavingProvider] = useState(false)
  const [rotatingToken, setRotatingToken] = useState(false)

  const [hostedDialog, setHostedDialog] = useState<{ open: boolean; editingId: string | null }>(
    { open: false, editingId: null }
  )
  const [hostedForm, setHostedForm] = useState<HostedForm>(EMPTY_HOSTED_FORM)
  const [savingHosted, setSavingHosted] = useState(false)

  const [snippetDialog, setSnippetDialog] = useState<{ open: boolean; editingId: string | null }>(
    { open: false, editingId: null }
  )
  const [snippetForm, setSnippetForm] = useState<SnippetForm>(EMPTY_SNIPPET_FORM)
  const [savingSnippet, setSavingSnippet] = useState(false)

  const loadAll = useCallback(async (signal: AbortSignal) => {
    const [providersRes, hostedRes, snippetsRes] = await Promise.all([
      fetch("/api/rule-providers", { signal }),
      fetch("/api/hosted-rule-sets", { signal }),
      fetch("/api/rule-snippets", { signal }),
    ])
    if (!providersRes.ok || !hostedRes.ok || !snippetsRes.ok) {
      const failed = !providersRes.ok ? providersRes : !hostedRes.ok ? hostedRes : snippetsRes
      throw new Error(await readErrorMessage(failed, `加载失败 (${failed.status})`))
    }
    const [providersData, hostedData, snippetsData] = (await Promise.all([
      providersRes.json(),
      hostedRes.json(),
      snippetsRes.json(),
    ])) as [RuleProviderRecord[], HostedRuleSetRecord[], RuleSnippetRecord[]]
    if (signal.aborted) return
    setProviders(Array.isArray(providersData) ? providersData : [])
    setHosted(Array.isArray(hostedData) ? hostedData : [])
    setSnippets(Array.isArray(snippetsData) ? snippetsData : [])
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    loadAll(controller.signal)
      .then(() => {
        if (controller.signal.aborted) return
        setLoadError(null)
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return
        if (error instanceof DOMException && error.name === "AbortError") return
        console.error("加载规则集数据失败:", error)
        setLoadError(error instanceof Error ? error.message : "网络错误，无法加载规则集数据")
      })
      .finally(() => {
        if (controller.signal.aborted) return
        setLoading(false)
      })
    return () => controller.abort()
  }, [loadAll, reloadTick])

  const providerNameById = useMemo(
    () => new Map(providers.map((p) => [p.id, p.name])),
    [providers]
  )

  const relayStats = useMemo(() => {
    let relayCount = 0
    let cachedCount = 0
    for (const p of providers) {
      if (p.type === "http" && p.proxyMode === "relay") {
        relayCount += 1
        if (p.cache?.cached && p.cache.urlMatches) cachedCount += 1
      }
    }
    return { relayCount, cachedCount }
  }, [providers])

  const filteredProviders = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    return providers.filter((record) => {
      if (modeFilter === "file" && record.type !== "file") return false
      if (modeFilter === "relay" && !(record.type === "http" && record.proxyMode === "relay")) {
        return false
      }
      if (modeFilter === "direct" && !(record.type === "http" && record.proxyMode !== "relay")) {
        return false
      }
      const usage = record.usageCount ?? 0
      if (usageFilter === "used" && usage === 0) return false
      if (usageFilter === "unused" && usage > 0) return false
      if (q) {
        const hay = `${record.name}\n${record.url}\n${record.path}\n${record.presetTag ?? ""}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [providers, searchQuery, modeFilter, usageFilter])

  // 筛选或数据刷新后自动剔除已不可见的选中 ID，防止误操作隐藏项
  useEffect(() => {
    const visibleIds = new Set(filteredProviders.map((item) => item.id))
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev
      const next = new Set<string>()
      prev.forEach((id) => {
        if (visibleIds.has(id)) next.add(id)
      })
      return next.size === prev.size ? prev : next
    })
  }, [filteredProviders])

  const selectedRecords = useMemo(
    () => filteredProviders.filter((record) => selectedIds.has(record.id)),
    [filteredProviders, selectedIds]
  )

  const refreshTargetRecords = useMemo(() => {
    const scope = selectedRecords.length > 0 ? selectedRecords : filteredProviders
    return scope.filter((record) => record.type === "http" && record.proxyMode === "relay")
  }, [selectedRecords, filteredProviders])

  const openBatchSettings = () => {
    if (filteredProviders.length === 0) return
    if (selectedIds.size === 0) {
      setSelectedIds(new Set(filteredProviders.map((record) => record.id)))
    }
    setBatchDialogOpen(true)
  }

  const allFilteredSelected =
    filteredProviders.length > 0 && selectedIds.size === filteredProviders.length
  const someFilteredSelected =
    selectedIds.size > 0 && selectedIds.size < filteredProviders.length

  const toggleSelectAllFiltered = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(filteredProviders.map((record) => record.id)))
    } else {
      setSelectedIds(new Set())
    }
  }

  const toggleSelectOne = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const editingProviderRecord = useMemo(
    () =>
      providerDialog.editingId
        ? providers.find((item) => item.id === providerDialog.editingId) ?? null
        : null,
    [providers, providerDialog.editingId]
  )

  // ---------------- 规则集 ----------------

  const openCreateProvider = () => {
    setProviderForm({ ...EMPTY_PROVIDER_FORM, fetchProxy: { ...EMPTY_FETCH_PROXY } })
    setProviderDialog({ open: true, editingId: null })
  }

  const openEditProvider = (record: RuleProviderRecord) => {
    setProviderForm({
      name: record.name,
      type: record.type,
      behavior: record.behavior,
      format: record.format,
      url: record.url,
      path: record.path,
      interval: String(record.interval),
      proxyMode: record.type === "http" && record.proxyMode === "relay" ? "relay" : "direct",
      fetchProxy: toFetchProxyValue(record.fetchProxy),
      relayUrl: record.relayUrl ?? "",
    })
    setProviderDialog({ open: true, editingId: record.id })
  }

  const saveProvider = async () => {
    if (savingProvider) return
    if (!providerForm.name.trim()) {
      showToast({ title: "请填写规则集名称", variant: "destructive" })
      return
    }
    if (providerForm.type === "http" && !providerForm.url.trim()) {
      showToast({ title: "http 类型必须填写 URL", variant: "destructive" })
      return
    }
    setSavingProvider(true)
    try {
      const isEdit = providerDialog.editingId !== null
      const res = await fetch("/api/rule-providers", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { id: providerDialog.editingId } : {}),
          name: providerForm.name,
          type: providerForm.type,
          behavior: providerForm.behavior,
          format: providerForm.format,
          url: providerForm.url,
          path: providerForm.path,
          interval: providerForm.interval,
          proxyMode: providerForm.type === "http" ? providerForm.proxyMode : "direct",
          fetchProxy: toFetchProxyPayload(providerForm.fetchProxy),
        }),
      })
      if (!res.ok) {
        showToast({
          title: isEdit ? "更新失败" : "创建失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      const data = (await res.json()) as RuleProviderRecord & {
        affectedConfigs?: number
        failedConfigs?: string[]
      }
      setProviderDialog({ open: false, editingId: null })
      const failed = data.failedConfigs ?? []
      if (failed.length > 0) {
        showToast({
          title: isEdit ? "已更新，但部分配置同步失败" : "创建成功",
          description: `以下配置重生成失败，请手动检查：${failed.join("、")}`,
          variant: "destructive",
        })
      } else {
        showToast({
          title: isEdit ? "更新成功" : "创建成功",
          description:
            isEdit && data.affectedConfigs
              ? `已同步重生成 ${data.affectedConfigs} 份引用它的配置`
              : `规则集「${data.name}」已${isEdit ? "更新" : "创建"}`,
          variant: "success",
        })
      }
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("保存规则集失败:", error)
      showToast({ title: "保存失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setSavingProvider(false)
    }
  }

  const rotateProviderToken = async () => {
    if (!providerDialog.editingId || rotatingToken) return
    const confirmed = await showConfirm({
      title: "重置中转令牌",
      description: "旧的中转链接将立即失效，引用该规则集的配置会自动重生成。确定继续？",
      confirmText: "重置令牌",
      variant: "destructive",
    })
    if (!confirmed) return

    setRotatingToken(true)
    try {
      const res = await fetch("/api/rule-providers", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: providerDialog.editingId, rotateToken: true }),
      })
      if (!res.ok) {
        showToast({
          title: "重置失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      const data = (await res.json()) as RuleProviderRecord & { affectedConfigs?: number }
      setProviderForm((prev) => ({ ...prev, relayUrl: data.relayUrl ?? "" }))
      showToast({
        title: "中转令牌已重置",
        description: data.affectedConfigs
          ? `已同步重生成 ${data.affectedConfigs} 份配置`
          : "新链接已生效",
        variant: "success",
      })
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("重置中转令牌失败:", error)
      showToast({ title: "重置失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setRotatingToken(false)
    }
  }

  const refreshSingleProvider = async (record: RuleProviderRecord) => {
    if (refreshingIds.has(record.id)) return
    setRefreshingIds((prev) => new Set(prev).add(record.id))
    try {
      const res = await fetch("/api/rule-providers/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: [record.id] }),
      })
      if (!res.ok) {
        showToast({
          title: "刷新缓存失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      const data = (await res.json()) as {
        results: Array<{ ok: boolean; error?: string; size?: number }>
      }
      const item = data.results[0]
      if (item?.ok) {
        showToast({
          title: "缓存已更新",
          description: `「${record.name}」${item.size ? ` · ${formatBytes(item.size)}` : ""}`,
          variant: "success",
        })
      } else {
        showToast({
          title: "刷新失败",
          description: item?.error ?? "未能拉取远程规则集",
          variant: "destructive",
        })
      }
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("刷新规则集缓存失败:", error)
      showToast({ title: "刷新失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setRefreshingIds((prev) => {
        const next = new Set(prev)
        next.delete(record.id)
        return next
      })
    }
  }

  const handleBatchRefresh = async () => {
    const targetRecords = selectedRecords.length > 0 ? selectedRecords : filteredProviders
    const relayTargets = targetRecords.filter(
      (record) => record.type === "http" && record.proxyMode === "relay"
    )
    if (relayTargets.length === 0 || batchRefreshing) return
    setBatchRefreshing(true)
    try {
      const res = await fetch("/api/rule-providers/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: relayTargets.map((r) => r.id) }),
      })
      if (!res.ok) {
        showToast({
          title: "批量刷新失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      const data = (await res.json()) as {
        refreshed: number
        failed: number
        skipped: number
      }
      showToast({
        title: "批量刷新完成",
        description: `成功 ${data.refreshed} · 失败 ${data.failed}${data.skipped > 0 ? ` · 跳过非中转 ${data.skipped}` : ""}`,
        variant: data.failed > 0 && data.refreshed === 0 ? "destructive" : "success",
      })
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("批量刷新规则集缓存失败:", error)
      showToast({ title: "批量刷新失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setBatchRefreshing(false)
    }
  }

  const handleBatchDelete = async () => {
    if (selectedRecords.length === 0 || batchDeleting) return
    const ids = selectedRecords.map((r) => r.id)
    const confirmed = await showConfirm({
      title: "批量删除规则集",
      description: `确定删除选中的 ${ids.length} 条规则集吗？`,
      confirmText: "删除",
      variant: "destructive",
    })
    if (!confirmed) return

    setBatchDeleting(true)
    try {
      let res = await fetch("/api/rule-providers/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete", ids }),
      })
      if (res.status === 409) {
        const data = (await res.json()) as { configs?: Array<{ name: string }> }
        const names = (data.configs ?? []).map((c) => c.name).join("、")
        const force = await showConfirm({
          title: "部分规则集仍被引用",
          description: `以下配置引用了选中项：${names}。继续删除将同时移除相关 RULE-SET 规则。`,
          confirmText: "仍然删除",
          variant: "destructive",
        })
        if (!force) return
        res = await fetch("/api/rule-providers/batch", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "delete", ids, force: true }),
        })
      }
      if (!res.ok) {
        showToast({
          title: "批量删除失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      const data = (await res.json()) as {
        deletedCount: number
        affectedConfigs: number
        failedConfigs: string[]
      }
      setSelectedIds(new Set())
      showToast({
        title: "批量删除成功",
        description: `已删除 ${data.deletedCount} 条规则集${data.affectedConfigs > 0 ? `，同步更新 ${data.affectedConfigs} 份配置` : ""}`,
        variant: data.failedConfigs?.length ? "destructive" : "success",
      })
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("批量删除规则集失败:", error)
      showToast({ title: "批量删除失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setBatchDeleting(false)
    }
  }

  const copyRelayUrl = async (url: string | undefined, id: string) => {
    if (!url) return
    const ok = await copyToClipboard(url)
    if (!ok) {
      showToast({ title: "复制失败", description: "请手动复制链接", variant: "destructive" })
      return
    }
    setCopiedRelayId(id)
    showToast({ title: "已复制中转链接", variant: "success" })
    setTimeout(() => {
      setCopiedRelayId((curr) => (curr === id ? null : curr))
    }, 2000)
  }

  const deleteProvider = async (record: RuleProviderRecord) => {
    const confirmed = await showConfirm({
      title: "删除规则集",
      description: `确定删除「${record.name}」吗？引用它的配置将失去该规则集。`,
      confirmText: "删除",
      variant: "destructive",
    })
    if (!confirmed) return

    try {
      let res = await fetch(`/api/rule-providers?id=${encodeURIComponent(record.id)}`, {
        method: "DELETE",
      })
      if (res.status === 409) {
        const data = (await res.json()) as {
          error?: string
          configs?: Array<{ name: string }>
        }
        const names = (data.configs ?? []).map((c) => c.name).join("、")
        const force = await showConfirm({
          title: "规则集仍被引用",
          description: `以下配置引用了它：${names}。继续删除将同时移除这些配置中引用它的 RULE-SET 规则。`,
          confirmText: "仍然删除",
          variant: "destructive",
        })
        if (!force) return
        res = await fetch(
          `/api/rule-providers?id=${encodeURIComponent(record.id)}&force=1`,
          { method: "DELETE" }
        )
      }
      if (!res.ok) {
        showToast({
          title: "删除失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      showToast({ title: "删除成功", description: `规则集「${record.name}」已删除`, variant: "success" })
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("删除规则集失败:", error)
      showToast({ title: "删除失败", description: "网络错误，请稍后重试", variant: "destructive" })
    }
  }

  // ---------------- 托管规则集 ----------------

  const openCreateHosted = () => {
    setHostedForm(EMPTY_HOSTED_FORM)
    setHostedDialog({ open: true, editingId: null })
  }

  const openEditHosted = (record: HostedRuleSetRecord) => {
    setHostedForm({
      name: record.name,
      behavior: record.behavior,
      format: record.format,
      content: record.content,
    })
    setHostedDialog({ open: true, editingId: record.id })
  }

  const saveHosted = async () => {
    if (savingHosted) return
    if (!hostedForm.name.trim() || !hostedForm.content.trim()) {
      showToast({ title: "请填写名称和规则内容", variant: "destructive" })
      return
    }
    setSavingHosted(true)
    try {
      const isEdit = hostedDialog.editingId !== null
      const res = await fetch("/api/hosted-rule-sets", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { id: hostedDialog.editingId } : {}),
          ...hostedForm,
        }),
      })
      if (!res.ok) {
        showToast({
          title: isEdit ? "更新失败" : "创建失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      setHostedDialog({ open: false, editingId: null })
      showToast({
        title: isEdit ? "更新成功" : "创建成功",
        description: `托管规则集「${hostedForm.name}」已保存`,
        variant: "success",
      })
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("保存托管规则集失败:", error)
      showToast({ title: "保存失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setSavingHosted(false)
    }
  }

  const deleteHosted = async (record: HostedRuleSetRecord) => {
    const confirmed = await showConfirm({
      title: "删除托管规则集",
      description: `确定删除「${record.name}」吗？已引用该公开链接的客户端将无法再拉取。`,
      confirmText: "删除",
      variant: "destructive",
    })
    if (!confirmed) return
    try {
      const res = await fetch(`/api/hosted-rule-sets?id=${encodeURIComponent(record.id)}`, {
        method: "DELETE",
      })
      if (!res.ok) {
        showToast({
          title: "删除失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      showToast({ title: "删除成功", description: `托管规则集「${record.name}」已删除`, variant: "success" })
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("删除托管规则集失败:", error)
      showToast({ title: "删除失败", description: "网络错误，请稍后重试", variant: "destructive" })
    }
  }

  const copyHostedUrl = async (url: string | undefined) => {
    if (!url) return
    const ok = await copyToClipboard(url)
    showToast({
      title: ok ? "已复制" : "复制失败",
      description: ok ? "公开链接已复制，可填入规则集的 url 字段" : "请手动复制链接",
      variant: ok ? "success" : "destructive",
    })
  }

  // ---------------- 规则片段 ----------------

  const openCreateSnippet = () => {
    setSnippetForm(EMPTY_SNIPPET_FORM)
    setSnippetDialog({ open: true, editingId: null })
  }

  const openEditSnippet = (record: RuleSnippetRecord) => {
    setSnippetForm({
      name: record.name,
      description: record.description ?? "",
      rulesText: record.rules.join("\n"),
      providerIds: record.providerIds,
    })
    setSnippetDialog({ open: true, editingId: record.id })
  }

  const toggleSnippetProvider = (id: string) => {
    setSnippetForm((prev) => ({
      ...prev,
      providerIds: prev.providerIds.includes(id)
        ? prev.providerIds.filter((item) => item !== id)
        : [...prev.providerIds, id],
    }))
  }

  const saveSnippet = async () => {
    if (savingSnippet) return
    const rules = snippetForm.rulesText
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
    if (!snippetForm.name.trim() || rules.length === 0) {
      showToast({ title: "请填写名称和至少一条规则", variant: "destructive" })
      return
    }
    setSavingSnippet(true)
    try {
      const isEdit = snippetDialog.editingId !== null
      const res = await fetch("/api/rule-snippets", {
        method: isEdit ? "PUT" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { id: snippetDialog.editingId } : {}),
          name: snippetForm.name,
          description: snippetForm.description,
          rules,
          providerIds: snippetForm.providerIds,
        }),
      })
      if (!res.ok) {
        showToast({
          title: isEdit ? "更新失败" : "创建失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      setSnippetDialog({ open: false, editingId: null })
      showToast({
        title: isEdit ? "更新成功" : "创建成功",
        description: `规则片段「${snippetForm.name}」已保存`,
        variant: "success",
      })
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("保存规则片段失败:", error)
      showToast({ title: "保存失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setSavingSnippet(false)
    }
  }

  const deleteSnippet = async (record: RuleSnippetRecord) => {
    const confirmed = await showConfirm({
      title: "删除规则片段",
      description: `确定删除「${record.name}」吗？`,
      confirmText: "删除",
      variant: "destructive",
    })
    if (!confirmed) return
    try {
      const res = await fetch(`/api/rule-snippets?id=${encodeURIComponent(record.id)}`, {
        method: "DELETE",
      })
      if (!res.ok) {
        showToast({
          title: "删除失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      showToast({ title: "删除成功", description: `规则片段「${record.name}」已删除`, variant: "success" })
      setReloadTick((t) => t + 1)
    } catch (error) {
      console.error("删除规则片段失败:", error)
      showToast({ title: "删除失败", description: "网络错误，请稍后重试", variant: "destructive" })
    }
  }

  if (loading) return <PageLoading />

  if (loadError) {
    return (
      <>
        <PageHeader title="规则集管理" description="集中管理规则集、托管规则与可复用规则片段" />
        <ErrorState
          title="无法加载规则集数据"
          description={loadError}
          onRetry={() => {
            setLoadError(null)
            setLoading(true)
            setReloadTick((t) => t + 1)
          }}
        />
      </>
    )
  }

  return (
    <>
      <PageHeader
        title="规则集库"
        description="规则集定义集中管理，配置只保存引用；修改后自动同步到引用它的配置"
      />

      <Tabs defaultValue="providers">
        <TabsList className="max-w-full justify-start overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <TabsTrigger value="providers" className="px-2 text-[12px] sm:px-2.5 sm:text-[13px]">
            <Server className="hidden h-3.5 w-3.5 sm:block" />
            规则集（{providers.length}）
          </TabsTrigger>
          <TabsTrigger value="hosted" className="px-2 text-[12px] sm:px-2.5 sm:text-[13px]">
            <Link2 className="hidden h-3.5 w-3.5 sm:block" />
            托管规则集（{hosted.length}）
          </TabsTrigger>
          <TabsTrigger value="snippets" className="px-2 text-[12px] sm:px-2.5 sm:text-[13px]">
            <ListFilter className="hidden h-3.5 w-3.5 sm:block" />
            规则片段（{snippets.length}）
          </TabsTrigger>
        </TabsList>

        <TabsContent value="providers">
          <Card>
            <CardHeader className="flex-row flex-wrap items-center gap-2 space-y-0 border-b pb-3">
              <CardTitle className="text-[13px]">规则集定义</CardTitle>
              <Badge variant="mono">{providers.length}</Badge>
              <span className="text-[11px] text-muted-foreground">
                已开启中转 {relayStats.relayCount} · 已缓存 {relayStats.cachedCount}
              </span>
              {canWriteRuleSets && (
                <Button size="sm" className="ml-auto" onClick={openCreateProvider}>
                  <Plus className="h-3.5 w-3.5" />
                  新建规则集
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-2.5 pt-3">
              {/* 筛选栏 */}
              {providers.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative min-w-[180px] flex-1">
                    <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      className="h-8 pl-8 text-xs"
                      placeholder="搜索名称或 URL（如 jsdelivr / mrs）"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                  </div>
                  <Select
                    value={modeFilter}
                    onValueChange={(value) =>
                      setModeFilter(value as "all" | "relay" | "direct" | "file")
                    }
                  >
                    <SelectTrigger aria-label="按模式筛选" className="h-8 w-[140px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all" className="text-xs">模式：全部</SelectItem>
                      <SelectItem value="relay" className="text-xs">模式：本地中转</SelectItem>
                      <SelectItem value="direct" className="text-xs">模式：直连远程</SelectItem>
                      <SelectItem value="file" className="text-xs">模式：本地文件</SelectItem>
                    </SelectContent>
                  </Select>
                  <Select
                    value={usageFilter}
                    onValueChange={(value) => setUsageFilter(value as "all" | "used" | "unused")}
                  >
                    <SelectTrigger aria-label="按引用状态筛选" className="h-8 w-[140px] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all" className="text-xs">引用：全部</SelectItem>
                      <SelectItem value="used" className="text-xs">引用：已被引用</SelectItem>
                      <SelectItem value="unused" className="text-xs">引用：未被引用</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              )}

              {/* 常驻批量操作栏 */}
              {canWriteRuleSets && providers.length > 0 && (
                <div
                  className={`flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 transition-colors ${
                    selectedIds.size > 0
                      ? "border-primary/25 bg-primary/5"
                      : "border-border bg-muted/30"
                  }`}
                >
                  <label className="flex cursor-pointer items-center gap-2 text-[12px] font-medium text-foreground">
                    <Checkbox
                      aria-label="全选当前筛选结果"
                      className="border-muted-foreground/45"
                      disabled={filteredProviders.length === 0}
                      checked={
                        allFilteredSelected
                          ? true
                          : someFilteredSelected
                            ? "indeterminate"
                            : false
                      }
                      onCheckedChange={(checked) => toggleSelectAllFiltered(checked === true)}
                    />
                    {selectedIds.size > 0 ? (
                      <span>
                        已选 {selectedIds.size} / {filteredProviders.length} 项
                      </span>
                    ) : (
                      <span>全选（0 / {filteredProviders.length}）</span>
                    )}
                  </label>
                  {selectedIds.size > 0 ? (
                    <>
                      {!allFilteredSelected && (
                        <button
                          type="button"
                          className="text-[11px] text-primary hover:underline"
                          onClick={() => toggleSelectAllFiltered(true)}
                        >
                          全选当前筛选 ({filteredProviders.length})
                        </button>
                      )}
                      <button
                        type="button"
                        className="text-[11px] text-muted-foreground hover:text-foreground hover:underline"
                        onClick={() => setSelectedIds(new Set())}
                      >
                        取消选择
                      </button>
                    </>
                  ) : (
                    <span className="text-[11px] text-muted-foreground">
                      未勾选时点「批量设置」将作用于当前筛选全部项
                    </span>
                  )}
                  <div className="ml-auto flex flex-wrap items-center gap-1.5">
                    <Button
                      size="sm"
                      disabled={filteredProviders.length === 0}
                      onClick={openBatchSettings}
                    >
                      <Settings2 className="h-3.5 w-3.5" />
                      批量设置
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={batchRefreshing || refreshTargetRecords.length === 0}
                      title={
                        refreshTargetRecords.length === 0
                          ? "当前没有已开启本地中转的规则集"
                          : `刷新 ${refreshTargetRecords.length} 条本地中转规则集缓存`
                      }
                      onClick={handleBatchRefresh}
                    >
                      {batchRefreshing ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <RefreshCw className="h-3.5 w-3.5" />
                      )}
                      批量刷新缓存
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      disabled={batchDeleting || selectedIds.size === 0}
                      title={selectedIds.size === 0 ? "请先勾选要删除的规则集" : "删除所选规则集"}
                      onClick={handleBatchDelete}
                    >
                      {batchDeleting ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="h-3.5 w-3.5" />
                      )}
                      批量删除
                    </Button>
                  </div>
                </div>
              )}

              {providers.length === 0 ? (
                <EmptyState
                  icon={Server}
                  title="规则集库为空"
                  description="新建规则集，或在配置编辑页打开旧配置时自动收养内联规则集"
                />
              ) : filteredProviders.length === 0 ? (
                <div className="rounded-md border border-dashed py-8 text-center text-[12px] text-muted-foreground">
                  没有符合当前筛选条件的规则集
                </div>
              ) : (
                <div className="space-y-1.5">
                  {filteredProviders.map((record) => {
                    const isRelay = record.type === "http" && record.proxyMode === "relay"
                    const proxyLabel = isRelay ? getProxyBadgeLabel(record) : null
                    const cacheInfo = isRelay ? getCacheStatusText(record) : null
                    const isSelected = selectedIds.has(record.id)
                    const isRefreshing = refreshingIds.has(record.id)
                    const isCopied = copiedRelayId === record.id

                    return (
                      <div
                        key={record.id}
                        className={`flex flex-wrap items-center gap-2 rounded-md border px-3 py-2 transition-colors ${
                          isSelected ? "border-primary/40 bg-primary/[0.03]" : ""
                        }`}
                      >
                        {canWriteRuleSets && (
                          <Checkbox
                            aria-label={`选择规则集 ${record.name}`}
                            className="border-muted-foreground/45"
                            checked={isSelected}
                            onCheckedChange={(checked) =>
                              toggleSelectOne(record.id, checked === true)
                            }
                          />
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-[12px] font-medium text-foreground">
                              {record.name}
                            </span>
                            <Badge variant="mono">{record.type}</Badge>
                            <Badge variant="mono">{record.behavior}</Badge>
                            {record.format !== "yaml" && (
                              <Badge variant="warning">{record.format}</Badge>
                            )}
                            {isRelay && <Badge variant="default">本地中转</Badge>}
                            {proxyLabel && <Badge variant="outline">{proxyLabel}</Badge>}
                            {record.presetTag && (
                              <Badge variant="secondary">{record.presetTag}</Badge>
                            )}
                            {(record.usageCount ?? 0) > 0 && (
                              <span className="text-[11px] text-muted-foreground">
                                {record.usageCount} 份配置引用
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 truncate font-mono text-[10px] text-muted-foreground/80">
                            {record.type === "file" ? record.path : record.url}
                          </p>
                          {cacheInfo && (
                            <p
                              className={`mt-0.5 text-[10px] ${
                                cacheInfo.stale
                                  ? "text-[hsl(var(--warning))]"
                                  : "text-muted-foreground"
                              }`}
                            >
                              {cacheInfo.text}
                            </p>
                          )}
                        </div>
                        <div className="flex items-center gap-0.5">
                          {isRelay && (
                            <>
                              {canWriteRuleSets && (
                                <Button
                                  variant="ghost"
                                  size="icon-sm"
                                  aria-label="立即刷新缓存"
                                  title="立即刷新缓存"
                                  disabled={isRefreshing}
                                  onClick={() => refreshSingleProvider(record)}
                                >
                                  <RefreshCw
                                    className={`h-3.5 w-3.5 ${isRefreshing ? "animate-spin" : ""}`}
                                  />
                                </Button>
                              )}
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="复制中转链接"
                                title="复制中转链接"
                                disabled={!record.relayUrl}
                                onClick={() => copyRelayUrl(record.relayUrl, record.id)}
                              >
                                {isCopied ? (
                                  <Check className="h-3.5 w-3.5 text-[hsl(var(--success))]" />
                                ) : (
                                  <Copy className="h-3.5 w-3.5" />
                                )}
                              </Button>
                            </>
                          )}
                          {canWriteRuleSets && (
                            <>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="编辑"
                                onClick={() => openEditProvider(record)}
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="删除"
                                className="hover:bg-destructive/10 hover:text-destructive"
                                onClick={() => deleteProvider(record)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="hosted">
          <Card>
            <CardHeader className="flex-row items-center gap-2 space-y-0 border-b pb-3">
              <CardTitle className="text-[13px]">托管规则集</CardTitle>
              <Badge variant="mono">{hosted.length}</Badge>
              {canWriteRuleSets && (
                <Button size="sm" className="ml-auto" onClick={openCreateHosted}>
                  <Plus className="h-3.5 w-3.5" />
                  新建托管规则集
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-3 pt-3">
              <p className="text-[12px] leading-relaxed text-muted-foreground">
                规则内容存在本服务，通过带 token 的公开链接下发；在规则集里把
                <span className="mx-1 font-mono">type</span> 设为 http、url 填下面的链接即可引用。
              </p>
              {hosted.length === 0 ? (
                <EmptyState icon={Link2} title="暂无托管规则集" description="新建后在规则集中引用它的公开链接" />
              ) : (
                <div className="space-y-2">
                  {hosted.map((record) => (
                    <div key={record.id} className="rounded-md border px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[12px] font-medium text-foreground">
                          {record.name}
                        </span>
                        <Badge variant="mono">{record.behavior}</Badge>
                        <Badge variant="mono">{record.format}</Badge>
                        <span className="text-[11px] text-muted-foreground">
                          {record.content.split("\n").length} 行
                        </span>
                        <div className="ml-auto flex items-center gap-1">
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            aria-label="复制公开链接"
                            onClick={() => copyHostedUrl(record.url)}
                          >
                            <Copy className="h-3.5 w-3.5" />
                          </Button>
                          {canWriteRuleSets && (
                            <>
                              <Button variant="ghost" size="icon-sm" aria-label="编辑" onClick={() => openEditHosted(record)}>
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon-sm"
                                aria-label="删除"
                                className="hover:bg-destructive/10 hover:text-destructive"
                                onClick={() => deleteHosted(record)}
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                      <p className="mt-1 break-all font-mono text-[10px] text-muted-foreground">
                        {record.url}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>

        <TabsContent value="snippets">
          <Card>
            <CardHeader className="flex-row items-center gap-2 space-y-0 border-b pb-3">
              <CardTitle className="text-[13px]">规则片段</CardTitle>
              <Badge variant="mono">{snippets.length}</Badge>
              {canWriteRuleSets && (
                <Button size="sm" className="ml-auto" onClick={openCreateSnippet}>
                  <Plus className="h-3.5 w-3.5" />
                  新建规则片段
                </Button>
              )}
            </CardHeader>
            <CardContent className="space-y-3 pt-3">
              <p className="text-[12px] leading-relaxed text-muted-foreground">
                一组可复用的规则（可附带依赖的规则集），在配置编辑页一键插入，依赖的规则集会一并引用。
              </p>
              {snippets.length === 0 ? (
                <EmptyState icon={ListFilter} title="暂无规则片段" description="把常用规则打包保存，配置里一键插入" />
              ) : (
                <div className="space-y-2">
                  {snippets.map((record) => (
                    <div key={record.id} className="rounded-md border px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12px] font-medium text-foreground">{record.name}</span>
                        <Badge variant="mono">{record.rules.length} 条规则</Badge>
                        {record.providerIds.map((id) => (
                          <Badge key={id} variant="secondary">
                            {providerNameById.get(id) ?? "已删除的规则集"}
                          </Badge>
                        ))}
                        {canWriteRuleSets && (
                          <div className="ml-auto flex items-center gap-1">
                            <Button variant="ghost" size="icon-sm" aria-label="编辑" onClick={() => openEditSnippet(record)}>
                              <Pencil className="h-3.5 w-3.5" />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label="删除"
                              className="hover:bg-destructive/10 hover:text-destructive"
                              onClick={() => deleteSnippet(record)}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )}
                      </div>
                      {record.description && (
                        <p className="mt-0.5 text-[11px] text-muted-foreground">{record.description}</p>
                      )}
                      <pre className="mt-1 max-h-24 overflow-auto rounded bg-muted/40 p-2 font-mono text-[10px] leading-relaxed text-muted-foreground">
                        {record.rules.join("\n")}
                      </pre>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* 批量设置对话框 */}
      <BatchRuleProviderDialog
        open={batchDialogOpen}
        onOpenChange={setBatchDialogOpen}
        selectedRecords={selectedRecords}
        onSuccess={() => setReloadTick((t) => t + 1)}
      />

      {/* 规则集编辑对话框 */}
      <Dialog
        open={providerDialog.open}
        onOpenChange={(open) =>
          !savingProvider &&
          !rotatingToken &&
          setProviderDialog({ open, editingId: open ? providerDialog.editingId : null })
        }
      >
        <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{providerDialog.editingId ? "编辑规则集" : "新建规则集"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2.5">
            <div className="space-y-1">
              <label className="text-[12px] font-medium" htmlFor="rp-name">名称</label>
              <Input
                id="rp-name"
                className="h-8 font-mono text-xs"
                placeholder="rule-providers 中的键名"
                value={providerForm.name}
                onChange={(e) => setProviderForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="rp-type">类型</label>
                <Select
                  value={providerForm.type || "http"}
                  onValueChange={(value) => setProviderForm((f) => ({ ...f, type: value }))}
                >
                  <SelectTrigger id="rp-type" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="http" className="text-xs">http</SelectItem>
                    <SelectItem value="file" className="text-xs">file</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="rp-behavior">behavior</label>
                <Select
                  value={providerForm.behavior || "domain"}
                  onValueChange={(value) => setProviderForm((f) => ({ ...f, behavior: value }))}
                >
                  <SelectTrigger id="rp-behavior" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="domain" className="text-xs">domain</SelectItem>
                    <SelectItem value="ipcidr" className="text-xs">ipcidr</SelectItem>
                    <SelectItem value="classical" className="text-xs">classical</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="rp-format">format</label>
                <Select
                  value={providerForm.format || "yaml"}
                  onValueChange={(value) => setProviderForm((f) => ({ ...f, format: value }))}
                >
                  <SelectTrigger id="rp-format" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="yaml" className="text-xs">yaml</SelectItem>
                    <SelectItem value="text" className="text-xs">text</SelectItem>
                    <SelectItem value="mrs" className="text-xs">mrs</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[12px] font-medium" htmlFor="rp-url">URL</label>
              <Input
                id="rp-url"
                className="h-8 font-mono text-xs"
                placeholder="https://..."
                disabled={providerForm.type === "file"}
                value={providerForm.url}
                onChange={(e) => setProviderForm((f) => ({ ...f, url: e.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="rp-path">path（留空自动生成）</label>
                <Input
                  id="rp-path"
                  className="h-8 font-mono text-xs"
                  placeholder="./ruleset/name.yaml"
                  value={providerForm.path}
                  onChange={(e) => setProviderForm((f) => ({ ...f, path: e.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="rp-interval">interval（秒）</label>
                <Input
                  id="rp-interval"
                  className="h-8 font-mono text-xs"
                  value={providerForm.interval}
                  onChange={(e) => setProviderForm((f) => ({ ...f, interval: e.target.value }))}
                />
              </div>
            </div>

            {providerForm.type === "http" && (
              <div className="space-y-2.5 rounded-md border bg-muted/20 p-3">
                <div className="space-y-1">
                  <label className="text-[12px] font-medium" htmlFor="rp-proxy-mode">
                    下发模式
                  </label>
                  <Select
                    value={providerForm.proxyMode}
                    onValueChange={(value) =>
                      setProviderForm((f) => ({
                        ...f,
                        proxyMode: value as "direct" | "relay",
                      }))
                    }
                  >
                    <SelectTrigger id="rp-proxy-mode" className="h-8 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="direct" className="text-xs">
                        直连远程（客户端直接拉取源 CDN）
                      </SelectItem>
                      <SelectItem value="relay" className="text-xs">
                        本地中转（服务端代拉并缓存）
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                {providerForm.proxyMode === "relay" && (
                  <>
                    <FetchProxyFields
                      idPrefix="rp-edit"
                      value={providerForm.fetchProxy}
                      onChange={(value) => setProviderForm((f) => ({ ...f, fetchProxy: value }))}
                      description="仅服务端中转拉取该规则集时生效"
                      helperText="服务端无法直连源 CDN 时，可选择代理网关通道、节点或手动代理"
                    />

                    {editingProviderRecord && editingProviderRecord.proxyMode === "relay" && (
                      <div className="space-y-2 rounded-md border bg-background p-2.5">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-muted-foreground">
                            中转地址
                          </label>
                          <div className="flex items-center gap-1.5">
                            <Input
                              readOnly
                              className="h-8 flex-1 font-mono text-[11px]"
                              value={providerForm.relayUrl}
                            />
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 px-2"
                              onClick={() =>
                                copyRelayUrl(providerForm.relayUrl, editingProviderRecord.id)
                              }
                            >
                              {copiedRelayId === editingProviderRecord.id ? (
                                <Check className="h-3.5 w-3.5" />
                              ) : (
                                <Copy className="h-3.5 w-3.5" />
                              )}
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              className="h-8 px-2"
                              disabled={rotatingToken}
                              onClick={rotateProviderToken}
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              重置
                            </Button>
                          </div>
                        </div>

                        <div className="flex items-center justify-between gap-2 pt-0.5">
                          <span className="text-[11px] text-muted-foreground">
                            {getCacheStatusText(editingProviderRecord).text}
                          </span>
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-7 px-2 text-[11px]"
                            disabled={refreshingIds.has(editingProviderRecord.id)}
                            onClick={() => refreshSingleProvider(editingProviderRecord)}
                          >
                            <RefreshCw
                              className={`h-3 w-3 ${
                                refreshingIds.has(editingProviderRecord.id) ? "animate-spin" : ""
                              }`}
                            />
                            刷新缓存
                          </Button>
                        </div>
                      </div>
                    )}
                  </>
                )}
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setProviderDialog({ open: false, editingId: null })}
              disabled={savingProvider || rotatingToken}
            >
              取消
            </Button>
            <Button onClick={saveProvider} disabled={savingProvider || rotatingToken}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 托管规则集对话框 */}
      <Dialog
        open={hostedDialog.open}
        onOpenChange={(open) => !savingHosted && setHostedDialog({ open, editingId: open ? hostedDialog.editingId : null })}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{hostedDialog.editingId ? "编辑托管规则集" : "新建托管规则集"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              <div className="col-span-full space-y-1 sm:col-span-1">
                <label className="text-[12px] font-medium" htmlFor="hrs-name">名称</label>
                <Input
                  id="hrs-name"
                  className="h-8 font-mono text-xs"
                  value={hostedForm.name}
                  onChange={(e) => setHostedForm((f) => ({ ...f, name: e.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="hrs-behavior">behavior</label>
                <Select
                  value={hostedForm.behavior || "domain"}
                  onValueChange={(value) => setHostedForm((f) => ({ ...f, behavior: value }))}
                >
                  <SelectTrigger id="hrs-behavior" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="domain" className="text-xs">domain</SelectItem>
                    <SelectItem value="ipcidr" className="text-xs">ipcidr</SelectItem>
                    <SelectItem value="classical" className="text-xs">classical</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="hrs-format">format</label>
                <Select
                  value={hostedForm.format || "yaml"}
                  onValueChange={(value) => setHostedForm((f) => ({ ...f, format: value }))}
                >
                  <SelectTrigger id="hrs-format" className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="yaml" className="text-xs">yaml</SelectItem>
                    <SelectItem value="text" className="text-xs">text</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[12px] font-medium" htmlFor="hrs-content">规则内容</label>
              <Textarea
                id="hrs-content"
                className="min-h-[220px] font-mono text-xs"
                placeholder={"payload:\n  - '+.example.com'\n  - '+.example.org'"}
                value={hostedForm.content}
                onChange={(e) => setHostedForm((f) => ({ ...f, content: e.target.value }))}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setHostedDialog({ open: false, editingId: null })} disabled={savingHosted}>
              取消
            </Button>
            <Button onClick={saveHosted} disabled={savingHosted}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 规则片段对话框 */}
      <Dialog
        open={snippetDialog.open}
        onOpenChange={(open) => !savingSnippet && setSnippetDialog({ open, editingId: open ? snippetDialog.editingId : null })}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{snippetDialog.editingId ? "编辑规则片段" : "新建规则片段"}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2.5">
            <div className="grid grid-cols-2 gap-2">
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="snip-name">名称</label>
                <Input
                  id="snip-name"
                  className="h-8 text-xs"
                  value={snippetForm.name}
                  onChange={(e) => setSnippetForm((f) => ({ ...f, name: e.target.value }))}
                />
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="snip-desc">描述（可选）</label>
                <Input
                  id="snip-desc"
                  className="h-8 text-xs"
                  value={snippetForm.description}
                  onChange={(e) => setSnippetForm((f) => ({ ...f, description: e.target.value }))}
                />
              </div>
            </div>
            <div className="space-y-1">
              <label className="text-[12px] font-medium" htmlFor="snip-rules">规则（每行一条）</label>
              <Textarea
                id="snip-rules"
                className="min-h-[160px] font-mono text-xs"
                placeholder={"RULE-SET,geosite-cn,DIRECT\nGEOIP,CN,DIRECT\nMATCH,PROXY"}
                value={snippetForm.rulesText}
                onChange={(e) => setSnippetForm((f) => ({ ...f, rulesText: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <label className="text-[12px] font-medium">依赖的规则集</label>
              <ScrollArea className="h-32 rounded-md border p-2">
                {providers.length === 0 ? (
                  <p className="p-2 text-[11px] text-muted-foreground">规则集库为空</p>
                ) : (
                  <div className="space-y-1">
                    {providers.map((record) => (
                      <label
                        key={record.id}
                        className="flex cursor-pointer items-center gap-2 rounded px-1 py-0.5 text-[11px] hover:bg-muted/50"
                      >
                        <Checkbox
                          checked={snippetForm.providerIds.includes(record.id)}
                          onCheckedChange={() => toggleSnippetProvider(record.id)}
                        />
                        <span className="font-mono">{record.name}</span>
                        <span className="text-muted-foreground">{record.behavior}</span>
                      </label>
                    ))}
                  </div>
                )}
              </ScrollArea>
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSnippetDialog({ open: false, editingId: null })} disabled={savingSnippet}>
              取消
            </Button>
            <Button onClick={saveSnippet} disabled={savingSnippet}>
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
