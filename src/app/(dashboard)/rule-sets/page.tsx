"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
  Plus,
  Pencil,
  Trash2,
  Copy,
  Server,
  ListFilter,
  Link2,
} from "lucide-react"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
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
import type { HostedRuleSetRecord, RuleProviderRecord, RuleSnippetRecord } from "@/lib/types"

const SELECT_CLASS =
  "flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"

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

interface ProviderForm {
  name: string
  type: string
  behavior: string
  format: string
  url: string
  path: string
  interval: string
}

const EMPTY_PROVIDER_FORM: ProviderForm = {
  name: "",
  type: "http",
  behavior: "domain",
  format: "yaml",
  url: "",
  path: "",
  interval: "86400",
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
  const [providers, setProviders] = useState<RuleProviderRecord[]>([])
  const [hosted, setHosted] = useState<HostedRuleSetRecord[]>([])
  const [snippets, setSnippets] = useState<RuleSnippetRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  const [providerDialog, setProviderDialog] = useState<{ open: boolean; editingId: string | null }>(
    { open: false, editingId: null }
  )
  const [providerForm, setProviderForm] = useState<ProviderForm>(EMPTY_PROVIDER_FORM)
  const [savingProvider, setSavingProvider] = useState(false)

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

  // ---------------- 规则集 ----------------

  const openCreateProvider = () => {
    setProviderForm(EMPTY_PROVIDER_FORM)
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
          ...providerForm,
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
            <CardHeader className="flex-row items-center gap-2 space-y-0 border-b pb-3">
              <CardTitle className="text-[13px]">规则集定义</CardTitle>
              <Badge variant="mono">{providers.length}</Badge>
              <Button size="sm" className="ml-auto" onClick={openCreateProvider}>
                <Plus className="h-3.5 w-3.5" />
                新建规则集
              </Button>
            </CardHeader>
            <CardContent className="pt-3">
              {providers.length === 0 ? (
                <EmptyState icon={Server} title="规则集库为空" description="新建规则集，或在配置编辑页打开旧配置时自动收养内联规则集" />
              ) : (
                <div className="space-y-1.5">
                  {providers.map((record) => (
                    <div
                      key={record.id}
                      className="flex flex-wrap items-center gap-2 rounded-md border px-3 py-2"
                    >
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
                      </div>
                      <Button variant="ghost" size="icon-sm" aria-label="编辑" onClick={() => openEditProvider(record)}>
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
                    </div>
                  ))}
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
              <Button size="sm" className="ml-auto" onClick={openCreateHosted}>
                <Plus className="h-3.5 w-3.5" />
                新建托管规则集
              </Button>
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
              <Button size="sm" className="ml-auto" onClick={openCreateSnippet}>
                <Plus className="h-3.5 w-3.5" />
                新建规则片段
              </Button>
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

      {/* 规则集编辑对话框 */}
      <Dialog
        open={providerDialog.open}
        onOpenChange={(open) => !savingProvider && setProviderDialog({ open, editingId: open ? providerDialog.editingId : null })}
      >
        <DialogContent>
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
                <select
                  id="rp-type"
                  className={SELECT_CLASS}
                  value={providerForm.type}
                  onChange={(e) => setProviderForm((f) => ({ ...f, type: e.target.value }))}
                >
                  <option value="http">http</option>
                  <option value="file">file</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="rp-behavior">behavior</label>
                <select
                  id="rp-behavior"
                  className={SELECT_CLASS}
                  value={providerForm.behavior}
                  onChange={(e) => setProviderForm((f) => ({ ...f, behavior: e.target.value }))}
                >
                  <option value="domain">domain</option>
                  <option value="ipcidr">ipcidr</option>
                  <option value="classical">classical</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="rp-format">format</label>
                <select
                  id="rp-format"
                  className={SELECT_CLASS}
                  value={providerForm.format}
                  onChange={(e) => setProviderForm((f) => ({ ...f, format: e.target.value }))}
                >
                  <option value="yaml">yaml</option>
                  <option value="text">text</option>
                  <option value="mrs">mrs</option>
                </select>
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
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setProviderDialog({ open: false, editingId: null })} disabled={savingProvider}>
              取消
            </Button>
            <Button onClick={saveProvider} disabled={savingProvider}>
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
                <select
                  id="hrs-behavior"
                  className={SELECT_CLASS}
                  value={hostedForm.behavior}
                  onChange={(e) => setHostedForm((f) => ({ ...f, behavior: e.target.value }))}
                >
                  <option value="domain">domain</option>
                  <option value="ipcidr">ipcidr</option>
                  <option value="classical">classical</option>
                </select>
              </div>
              <div className="space-y-1">
                <label className="text-[12px] font-medium" htmlFor="hrs-format">format</label>
                <select
                  id="hrs-format"
                  className={SELECT_CLASS}
                  value={hostedForm.format}
                  onChange={(e) => setHostedForm((f) => ({ ...f, format: e.target.value }))}
                >
                  <option value="yaml">yaml</option>
                  <option value="text">text</option>
                </select>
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
