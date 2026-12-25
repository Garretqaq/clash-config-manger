"use client"

import { useState, useEffect, useMemo, useRef } from "react"
import { useRouter } from "next/navigation"
import { PageHeader } from "@/components/layout/PageHeader"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { EmptyState, ErrorState, PageLoading } from "@/components/ui/states"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import {
  FileCode2,
  Download,
  Trash2,
  Eye,
  Copy,
  CopyPlus,
  Check,
  Pencil,
  PenLine,
  Share2,
  Plus,
  Loader2,
  MoreHorizontal,
  Users,
} from "lucide-react"
import { showToast } from "@/components/ui/toast"
import { showConfirm } from "@/components/ui/confirm-dialog"
import { useAuth } from "@/contexts/AuthContext"
import { ShareDialog } from "@/components/share/ShareDialog"
import { ResourceAccessDialog } from "@/components/settings/ResourceAccessDialog"
import type { Config, SharedUserSummary } from "@/lib/types"
import { formatDate, copyToClipboard, sanitizeFilename } from "@/lib/utils"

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

export default function GeneratedConfigsPage() {
  const router = useRouter()
  const { user, isAdmin, canWrite, isOwnOnly } = useAuth()
  const canWriteConfigs = canWrite("configs")
  const canWriteShares = canWrite("shares")
  const configsOwnOnly = isOwnOnly("configs")
  const [ownerFilter, setOwnerFilter] = useState<string>("all")
  const [assignConfig, setAssignConfig] = useState<Config | null>(null)
  const [configs, setConfigs] = useState<Config[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [previewConfig, setPreviewConfig] = useState<Config | null>(null)
  const [copiedId, setCopiedId] = useState<string | null>(null)
  const [previewCopied, setPreviewCopied] = useState(false)
  const [shareConfig, setShareConfig] = useState<{ id: string; name: string; content: string } | null>(null)
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)
  const [renameConfig, setRenameConfig] = useState<Config | null>(null)
  const [renameValue, setRenameValue] = useState("")
  const [isRenaming, setIsRenaming] = useState(false)

  const abortRef = useRef<AbortController | null>(null)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const previewCopyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
      if (previewCopyTimerRef.current) clearTimeout(previewCopyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const loadConfigs = async () => {
      try {
        const res = await fetch("/api/configs", { signal: controller.signal })
        if (!res.ok) {
          const message = await readErrorMessage(res, `获取配置失败 (${res.status})`)
          setLoadError(message)
          return
        }
        const data = (await res.json()) as Config[]
        if (controller.signal.aborted) return
        setLoadError(null)
        setConfigs(Array.isArray(data) ? data : [])
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return
        console.error("获取配置失败:", error)
        setLoadError("网络错误，无法获取配置列表")
      } finally {
        if (abortRef.current === controller) {
          setLoading(false)
        }
      }
    }

    loadConfigs()

    return () => {
      controller.abort()
    }
  }, [reloadTick])

  const handleRetry = () => {
    setLoadError(null)
    setLoading(true)
    setReloadTick((t) => t + 1)
  }

  const handleExport = (content: string, name: string) => {
    const blob = new Blob([content], { type: "text/yaml;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${sanitizeFilename(name, "config")}.yaml`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  const handleCopy = async (content: string, id: string) => {
    const ok = await copyToClipboard(content)
    if (!ok) {
      showToast({ title: "复制失败", description: "请手动复制配置内容", variant: "destructive" })
      return
    }
    setCopiedId(id)
    showToast({ title: "已复制", description: "配置内容已复制到剪贴板", variant: "success" })
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      setCopiedId((curr) => (curr === id ? null : curr))
    }, 2000)
  }

  const handlePreviewCopy = async () => {
    if (!previewConfig?.content) return
    const ok = await copyToClipboard(previewConfig.content)
    if (!ok) {
      showToast({ title: "复制失败", description: "请手动复制配置内容", variant: "destructive" })
      return
    }
    setPreviewCopied(true)
    showToast({ title: "已复制", description: "配置内容已复制到剪贴板", variant: "success" })
    if (previewCopyTimerRef.current) clearTimeout(previewCopyTimerRef.current)
    previewCopyTimerRef.current = setTimeout(() => setPreviewCopied(false), 2000)
  }

  const handleRename = async () => {
    if (isRenaming || !renameConfig) return
    const trimmed = renameValue.trim()
    if (!trimmed) {
      showToast({ title: "请输入配置名称", description: "配置名称不能为空", variant: "destructive" })
      return
    }
    if (trimmed === renameConfig.name) {
      setRenameConfig(null)
      return
    }

    setIsRenaming(true)
    try {
      const res = await fetch("/api/configs", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: renameConfig.id, name: trimmed }),
      })

      if (res.ok) {
        const updated = (await res.json()) as Config
        setConfigs((prev) =>
          prev.map((c) =>
            c.id === updated.id ? { ...c, name: updated.name, updatedAt: updated.updatedAt } : c
          )
        )
        setPreviewConfig((prev) =>
          prev && prev.id === updated.id
            ? { ...prev, name: updated.name, updatedAt: updated.updatedAt }
            : prev
        )
        setRenameConfig(null)
        showToast({ title: "重命名成功", description: `已更新为 "${updated.name}"`, variant: "success" })
      } else {
        const message = await readErrorMessage(res, `重命名失败 (${res.status})`)
        showToast({ title: "重命名失败", description: message, variant: "destructive" })
      }
    } catch (error) {
      console.error("重命名配置失败:", error)
      showToast({ title: "重命名失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setIsRenaming(false)
    }
  }

  const handleDuplicate = async (id: string) => {
    if (duplicatingId) return
    setDuplicatingId(id)
    try {
      const res = await fetch("/api/configs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ duplicateFromId: id }),
      })

      if (res.ok) {
        const data = (await res.json()) as Config
        setConfigs((prev) => [data, ...prev])
        showToast({ title: "复制成功", description: `已创建 "${data.name}"`, variant: "success" })
      } else {
        const message = await readErrorMessage(res, `复制失败 (${res.status})`)
        showToast({ title: "复制失败", description: message, variant: "destructive" })
      }
    } catch (error) {
      console.error("复制配置失败:", error)
      showToast({ title: "复制失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setDuplicatingId(null)
    }
  }

  const handleDelete = async (id: string) => {
    if (deletingId) return
    const confirmed = await showConfirm({
      title: "删除配置",
      description: "确定要删除这个配置吗？",
      variant: "destructive",
    })
    if (!confirmed) return

    setDeletingId(id)
    try {
      const res = await fetch(`/api/configs?id=${encodeURIComponent(id)}`, { method: "DELETE" })
      if (res.ok) {
        setConfigs((prev) => prev.filter((c) => c.id !== id))
        showToast({ title: "删除成功", description: "配置已删除", variant: "success" })
      } else {
        const message = await readErrorMessage(res, `删除失败 (${res.status})`)
        showToast({ title: "删除失败", description: message, variant: "destructive" })
      }
    } catch (error) {
      console.error("删除配置失败:", error)
      showToast({ title: "删除失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setDeletingId(null)
    }
  }

  const ownerOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const c of configs) {
      if (c.ownerId) {
        map.set(c.ownerId, c.ownerName || "未知账号")
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }))
  }, [configs])

  const visibleConfigs = useMemo(() => {
    if (configsOwnOnly || ownerFilter === "all") return configs
    if (ownerFilter === "mine") {
      return configs.filter((c) => c.ownerId === user?.id)
    }
    return configs.filter((c) => c.ownerId === ownerFilter)
  }, [configs, configsOwnOnly, ownerFilter, user?.id])

  const headerDescription = configsOwnOnly
    ? "仅显示你创建的及管理员分配给你的配置文件"
    : "管理所有已生成的配置文件"

  if (loading) {
    return <PageLoading />
  }

  if (loadError) {
    return (
      <>
        <PageHeader title="配置管理" description={headerDescription}>
          {canWriteConfigs && (
            <Button size="sm" onClick={() => router.push("/configs")}>
              <Plus />
              新建配置
            </Button>
          )}
        </PageHeader>
        <ErrorState title="加载失败" description={loadError} onRetry={handleRetry} />
      </>
    )
  }

  return (
    <>
      <PageHeader title="配置管理" description={headerDescription}>
        {canWriteConfigs && (
          <Button size="sm" onClick={() => router.push("/configs")}>
            <Plus />
            新建配置
          </Button>
        )}
      </PageHeader>

      {!configsOwnOnly && ownerOptions.length > 1 && (
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <Select value={ownerFilter} onValueChange={setOwnerFilter}>
            <SelectTrigger className="w-40">
              <SelectValue placeholder="归属账号" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部账号</SelectItem>
              <SelectItem value="mine">仅自己创建</SelectItem>
              {ownerOptions.map((opt) => (
                <SelectItem key={opt.id} value={opt.id}>
                  {opt.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
            {visibleConfigs.length} / {configs.length} 份
          </span>
        </div>
      )}

      {visibleConfigs.length === 0 ? (
        <EmptyState
          icon={FileCode2}
          title={configs.length === 0 ? "暂无已保存的配置" : "没有匹配该账号的配置"}
          description={
            configs.length > 0
              ? "把归属账号筛选切回「全部账号」"
              : canWriteConfigs
                ? "前往「配置生成」选择模板、拖入节点，即可生成第一份配置文件"
                : "目前还没有已保存的配置文件"
          }
          action={
            configs.length === 0 && canWriteConfigs ? (
              <Button size="sm" onClick={() => router.push("/configs")}>
                <Plus />
                新建配置
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
          {visibleConfigs.map((config) => (
            <div key={config.id} className="flex flex-col rounded-lg border bg-card shadow-soft">
              <div className="flex items-start justify-between gap-2 p-5 pb-2.5">
                <div className="flex min-w-0 items-center gap-2">
                  <FileCode2 className="h-4 w-4 shrink-0 text-muted-foreground" />
                  <h3 className="truncate text-[13px] font-semibold text-foreground">{config.name}</h3>
                </div>
                <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                  {formatDate(config.createdAt) || "—"}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2 px-5 pb-2.5 text-[12px] text-muted-foreground">
                <span>{Object.keys(config.nodeMapping || {}).length} 个分组</span>
                {!configsOwnOnly && config.ownerName && (
                  <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                    {config.ownerName}
                  </Badge>
                )}
                {configsOwnOnly && config.ownerId && config.ownerId !== user?.id && (
                  <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                    分配给我
                  </Badge>
                )}
                {isAdmin && (config.sharedUsers?.length ?? 0) > 0 && (
                  <button
                    type="button"
                    onClick={() => setAssignConfig(config)}
                    title={`已分配给：${config.sharedUsers!.map((u) => u.username).join("、")}`}
                    className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/15"
                  >
                    <Users className="h-2.5 w-2.5" />
                    共享 {config.sharedUsers!.length} 人
                  </button>
                )}
              </div>

              <pre className="mx-5 mb-4 max-h-24 flex-1 overflow-hidden rounded-md border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                {config.content.slice(0, 150)}
              </pre>

              <div className="flex flex-wrap items-center gap-1 border-t px-2.5 py-2">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    if (previewCopyTimerRef.current) clearTimeout(previewCopyTimerRef.current)
                    setPreviewCopied(false)
                    setPreviewConfig(config)
                  }}
                >
                  <Eye />
                  预览
                </Button>
                {canWriteConfigs && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => router.push(`/configs/edit/${encodeURIComponent(config.id)}`)}
                  >
                    <Pencil />
                    编辑
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleExport(config.content, config.name)}
                >
                  <Download />
                  导出
                </Button>
                {canWriteShares && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => setShareConfig({ id: config.id, name: config.name, content: config.content })}
                  >
                    <Share2 />
                    分享
                  </Button>
                )}

                <div className="ml-auto flex items-center gap-0.5">
                  {isAdmin && (
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => setAssignConfig(config)}
                      title="分配给用户"
                      aria-label={`将配置 ${config.name} 分配给用户`}
                    >
                      <Users />
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    size="icon-sm"
                    onClick={() => handleCopy(config.content, config.id)}
                    title="复制配置内容"
                    aria-label="复制配置内容"
                  >
                    {copiedId === config.id ? (
                      <Check className="h-3.5 w-3.5 text-[hsl(var(--success))]" />
                    ) : (
                      <Copy />
                    )}
                  </Button>

                  {canWriteConfigs && (
                    <DropdownMenu modal={false}>
                      <DropdownMenuTrigger asChild>
                        <Button variant="ghost" size="icon-sm" aria-label={`${config.name} 的更多操作`}>
                          <MoreHorizontal />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-40">
                        {isAdmin && (
                          <DropdownMenuItem onSelect={() => setAssignConfig(config)}>
                            <Users className="h-3.5 w-3.5" />
                            分配给用户
                          </DropdownMenuItem>
                        )}
                        <DropdownMenuItem
                          disabled={isRenaming}
                          onSelect={() => {
                            setRenameConfig(config)
                            setRenameValue(config.name)
                          }}
                        >
                          <PenLine className="h-3.5 w-3.5" />
                          重命名
                        </DropdownMenuItem>
                        <DropdownMenuItem
                          disabled={duplicatingId === config.id}
                          onSelect={() => handleDuplicate(config.id)}
                        >
                          <CopyPlus className="h-3.5 w-3.5" />
                          复制为新配置
                        </DropdownMenuItem>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          disabled={deletingId === config.id}
                          className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                          onSelect={() => handleDelete(config.id)}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          删除配置
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* 预览对话框 */}
      <Dialog
        open={!!previewConfig}
        onOpenChange={(open) => {
          if (!open) {
            if (previewCopyTimerRef.current) clearTimeout(previewCopyTimerRef.current)
            setPreviewCopied(false)
            setPreviewConfig(null)
          }
        }}
      >
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle className="pr-24">{previewConfig?.name}</DialogTitle>
            <DialogDescription>生成的 YAML 配置内容</DialogDescription>
          </DialogHeader>
          <div className="relative">
            <Button
              variant="outline"
              size="sm"
              className="absolute right-2 top-2 z-10 bg-card"
              onClick={handlePreviewCopy}
            >
              {previewCopied ? (
                <Check className="h-3.5 w-3.5 text-[hsl(var(--success))]" />
              ) : (
                <Copy />
              )}
              复制
            </Button>
            <ScrollArea className="h-[60vh] rounded-md border bg-muted/30">
              <pre className="p-4 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">
                {previewConfig?.content}
              </pre>
            </ScrollArea>
          </div>
        </DialogContent>
      </Dialog>

      {/* 重命名对话框 */}
      <Dialog
        open={!!renameConfig}
        onOpenChange={(open) => {
          if (!open && !isRenaming) setRenameConfig(null)
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重命名配置</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5 py-1">
            <label className="text-[13px] font-medium" htmlFor="rename-config-name">
              配置名称
            </label>
            <Input
              id="rename-config-name"
              autoFocus
              value={renameValue}
              disabled={isRenaming}
              onChange={(e) => setRenameValue(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void handleRename()
                }
              }}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRenameConfig(null)} disabled={isRenaming}>
              取消
            </Button>
            <Button onClick={() => void handleRename()} disabled={isRenaming || !renameValue.trim()}>
              {isRenaming && <Loader2 className="animate-spin" />}
              确定
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 分享对话框 */}
      <ShareDialog
        open={!!shareConfig}
        onOpenChange={(open) => !open && setShareConfig(null)}
        configId={shareConfig?.id}
        configName={shareConfig?.name || ""}
        configContent={shareConfig?.content || ""}
      />

      {/* 定向分配对话框 */}
      {assignConfig && (
        <ResourceAccessDialog
          open={true}
          onOpenChange={(open) => !open && setAssignConfig(null)}
          resourceModule="configs"
          resourceName={assignConfig.name}
          ownerId={assignConfig.ownerId}
          initialSharedUsers={assignConfig.sharedUsers}
          saveEndpoint={`/api/configs/${encodeURIComponent(assignConfig.id)}/access`}
          onSaved={(sharedUsers: SharedUserSummary[]) => {
            setConfigs((prev) =>
              prev.map((c) => (c.id === assignConfig.id ? { ...c, sharedUsers } : c))
            )
          }}
        />
      )}
    </>
  )
}
