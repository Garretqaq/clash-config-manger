"use client"

import { useState, useEffect, useRef } from "react"
import { useRouter } from "next/navigation"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card"
import { ScrollArea } from "@/components/ui/scroll-area"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  FileCode2,
  Download,
  Trash2,
  Eye,
  Copy,
  CopyPlus,
  Check,
  Pencil,
  Share2,
  Plus,
  Loader2,
  AlertCircle,
} from "lucide-react"
import { showToast } from "@/components/ui/toast"
import { showConfirm } from "@/components/ui/confirm-dialog"
import { ShareDialog } from "@/components/share/ShareDialog"
import type { Config } from "@/lib/types"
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

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[50vh]">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    )
  }

  if (loadError) {
    return (
      <>
        <PageHeader title="配置管理" description="管理所有已生成的配置文件">
          <Button type="button" onClick={() => router.push("/configs")}>
            <Plus className="h-4 w-4 mr-2" />
            新建配置
          </Button>
        </PageHeader>
        <Card>
          <CardContent className="flex flex-col items-center justify-center h-64 text-center space-y-4">
            <AlertCircle className="h-10 w-10 text-destructive" />
            <div>
              <p className="font-medium">加载失败</p>
              <p className="text-sm text-muted-foreground mt-1">{loadError}</p>
            </div>
            <Button type="button" onClick={handleRetry}>
              重试
            </Button>
          </CardContent>
        </Card>
      </>
    )
  }

  return (
    <>
      <PageHeader title="配置管理" description="管理所有已生成的配置文件">
        <Button type="button" onClick={() => router.push("/configs")}>
          <Plus className="h-4 w-4 mr-2" />
          新建配置
        </Button>
      </PageHeader>

      {configs.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center justify-center h-64 text-muted-foreground">
            <FileCode2 className="h-12 w-12 mb-4 opacity-50" />
            <p>暂无已保存的配置</p>
            <p className="text-sm mt-1">点击下方按钮前往配置生成页面创建配置</p>
            <Button type="button" className="mt-4" onClick={() => router.push("/configs")}>
              <Plus className="h-4 w-4 mr-2" />
              新建配置
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          {configs.map((config) => (
            <Card key={config.id} className="hover:border-primary/50 transition-colors">
              <CardHeader className="pb-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileCode2 className="h-5 w-5 text-primary shrink-0" />
                    <CardTitle className="text-lg truncate">{config.name}</CardTitle>
                  </div>
                  <span className="text-xs text-muted-foreground shrink-0">
                    {formatDate(config.createdAt) || "-"}
                  </span>
                </div>
                <CardDescription>
                  节点映射: {Object.keys(config.nodeMapping || {}).length} 个分组
                </CardDescription>
              </CardHeader>
              <CardContent>
                <pre className="text-xs text-muted-foreground bg-muted/50 p-3 rounded-lg overflow-hidden max-h-24 mb-4">
                  {config.content.slice(0, 150)}...
                </pre>
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => {
                      if (previewCopyTimerRef.current) clearTimeout(previewCopyTimerRef.current)
                      setPreviewCopied(false)
                      setPreviewConfig(config)
                    }}
                  >
                    <Eye className="h-3 w-3 mr-1" />
                    预览
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => router.push(`/configs/edit/${encodeURIComponent(config.id)}`)}
                  >
                    <Pencil className="h-3 w-3 mr-1" />
                    编辑
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => handleExport(config.content, config.name)}
                  >
                    <Download className="h-3 w-3 mr-1" />
                    导出
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="flex-1"
                    onClick={() => setShareConfig({ id: config.id, name: config.name, content: config.content })}
                  >
                    <Share2 className="h-3 w-3 mr-1" />
                    分享
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => handleCopy(config.content, config.id)}
                    title="复制配置内容"
                    aria-label="复制配置内容"
                  >
                    {copiedId === config.id ? (
                      <Check className="h-3 w-3 text-green-500" />
                    ) : (
                      <Copy className="h-3 w-3" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={duplicatingId === config.id}
                    onClick={() => handleDuplicate(config.id)}
                    title="复制为新配置"
                    aria-label="复制为新配置"
                  >
                    {duplicatingId === config.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <CopyPlus className="h-3 w-3" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    disabled={deletingId === config.id}
                    className="text-muted-foreground hover:text-destructive"
                    onClick={() => handleDelete(config.id)}
                    title="删除配置"
                    aria-label="删除配置"
                  >
                    {deletingId === config.id ? (
                      <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                      <Trash2 className="h-3 w-3" />
                    )}
                  </Button>
                </div>
              </CardContent>
            </Card>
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
        <DialogContent className="max-w-4xl max-h-[80vh]">
          <DialogHeader>
            <div className="flex items-center justify-between pr-8">
              <DialogTitle>{previewConfig?.name}</DialogTitle>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={handlePreviewCopy}
              >
                {previewCopied ? (
                  <Check className="h-4 w-4 mr-1 text-green-500" />
                ) : (
                  <Copy className="h-4 w-4 mr-1" />
                )}
                复制
              </Button>
            </div>
          </DialogHeader>
          <ScrollArea className="h-[60vh] rounded-lg border">
            <pre className="p-4 text-sm font-mono whitespace-pre-wrap">
              {previewConfig?.content}
            </pre>
          </ScrollArea>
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
    </>
  )
}
