"use client"

import { useState, useEffect, useCallback, useRef } from "react"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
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
import { Trash2, Copy, Search, Loader2, Pencil } from "lucide-react"
import { showToast } from "@/components/ui/toast"
import { showConfirm } from "@/components/ui/confirm-dialog"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import type { ShareLink } from "@/lib/types"
import { formatDate, copyToClipboard } from "@/lib/utils"

interface ShareLinkWithStatus extends ShareLink {
  status: "active" | "expired"
  accessToken: string
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text()
    if (!text) return fallback
    const parsed = JSON.parse(text) as { error?: unknown }
    return typeof parsed.error === "string" && parsed.error ? parsed.error : fallback
  } catch {
    return fallback
  }
}

export default function SharesPage() {
  const [shareLinks, setShareLinks] = useState<ShareLinkWithStatus[]>([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState("")
  const [statusFilter, setStatusFilter] = useState<string>("all")
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [editingLink, setEditingLink] = useState<ShareLinkWithStatus | null>(null)
  const [editTitle, setEditTitle] = useState("")
  const [editSaving, setEditSaving] = useState(false)
  const [batchDeleting, setBatchDeleting] = useState(false)
  const abortControllerRef = useRef<AbortController | null>(null)

  const fetchShareLinks = useCallback(async () => {
    abortControllerRef.current?.abort()
    const controller = new AbortController()
    abortControllerRef.current = controller

    try {
      const params = new URLSearchParams()
      if (search) params.set("q", search)
      if (statusFilter !== "all") params.set("status", statusFilter)

      const res = await fetch(`/api/share?${params.toString()}`, {
        signal: controller.signal,
      })

      if (!res.ok) {
        const message = await readErrorMessage(res, `请求失败 (${res.status})`)
        showToast({ title: "获取分享列表失败", description: message, variant: "destructive" })
        return
      }

      const data = (await res.json()) as ShareLinkWithStatus[]
      if (controller.signal.aborted) return

      const list = Array.isArray(data) ? data : []
      setShareLinks(list)

      // 列表刷新后同步过滤 selectedIds，只保留当前仍存在于 shareLinks 的可见项，防止误删隐藏项
      const visibleIds = new Set(list.map((link) => link.shareId))
      setSelectedIds((prev) => {
        if (prev.size === 0) return prev
        const next = new Set<string>()
        prev.forEach((id) => {
          if (visibleIds.has(id)) next.add(id)
        })
        return next.size === prev.size ? prev : next
      })
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") return
      showToast({ title: "获取分享列表失败", description: "网络错误", variant: "destructive" })
    } finally {
      if (abortControllerRef.current === controller) {
        setLoading(false)
      }
    }
  }, [search, statusFilter])

  useEffect(() => {
    const timer = setTimeout(() => {
      fetchShareLinks()
    }, 300)
    return () => {
      clearTimeout(timer)
      abortControllerRef.current?.abort()
    }
  }, [fetchShareLinks])

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(shareLinks.map((link) => link.shareId)))
    } else {
      setSelectedIds(new Set())
    }
  }

  const handleSelectOne = (shareId: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) {
        next.add(shareId)
      } else {
        next.delete(shareId)
      }
      return next
    })
  }

  const handleDelete = async (shareId: string) => {
    const confirmed = await showConfirm({
      title: "确认删除",
      description: "确定要删除这条分享链接吗？此操作无法撤销。",
      confirmText: "删除",
      variant: "destructive",
    })

    if (!confirmed) return

    try {
      const res = await fetch(`/api/share?shareId=${encodeURIComponent(shareId)}`, {
        method: "DELETE",
      })
      if (res.ok) {
        showToast({ title: "删除成功", variant: "success" })
        setSelectedIds((prev) => {
          const next = new Set(prev)
          next.delete(shareId)
          return next
        })
        fetchShareLinks()
      } else {
        const message = await readErrorMessage(res, `请求失败 (${res.status})`)
        showToast({ title: "删除失败", description: message, variant: "destructive" })
      }
    } catch {
      showToast({ title: "删除失败", description: "网络错误", variant: "destructive" })
    }
  }

  const handleBatchDelete = async () => {
    if (selectedIds.size === 0 || batchDeleting) return

    const targetIds = shareLinks
      .filter((link) => selectedIds.has(link.shareId))
      .map((link) => link.shareId)
    if (targetIds.length === 0) return

    const confirmed = await showConfirm({
      title: "确认批量删除",
      description: `确定要删除选中的 ${targetIds.length} 条分享链接吗？此操作无法撤销。`,
      confirmText: "删除",
      variant: "destructive",
    })

    if (!confirmed) return

    setBatchDeleting(true)
    try {
      const res = await fetch("/api/share/batch-delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ shareIds: targetIds }),
      })

      if (res.ok) {
        const data = (await res.json().catch(() => ({}))) as { deleted?: unknown }
        const deletedCount = typeof data.deleted === "number" ? data.deleted : targetIds.length
        showToast({ title: `成功删除 ${deletedCount} 条分享链接`, variant: "success" })
        setSelectedIds(new Set())
        fetchShareLinks()
      } else {
        const message = await readErrorMessage(res, `请求失败 (${res.status})`)
        showToast({ title: "批量删除失败", description: message, variant: "destructive" })
      }
    } catch {
      showToast({ title: "批量删除失败", description: "网络错误", variant: "destructive" })
    } finally {
      setBatchDeleting(false)
    }
  }

  const handleCopyLink = async (link: ShareLinkWithStatus) => {
    if (!link.accessToken) {
      showToast({ title: "复制失败", description: "缺少访问令牌", variant: "destructive" })
      return
    }
    const baseUrl = typeof window !== "undefined" ? window.location.origin : ""
    const shareUrl = `${baseUrl}/api/share/${encodeURIComponent(link.shareId)}?token=${encodeURIComponent(link.accessToken)}`
    const ok = await copyToClipboard(shareUrl)
    if (ok) {
      showToast({ title: "已复制到剪贴板", variant: "success" })
    } else {
      showToast({ title: "复制失败", description: "请手动复制链接", variant: "destructive" })
    }
  }

  const handleOpenEdit = (link: ShareLinkWithStatus) => {
    setEditingLink(link)
    setEditTitle(link.title || "")
  }

  const handleSaveTitle = async () => {
    if (!editingLink || editSaving) return
    setEditSaving(true)
    try {
      const res = await fetch(`/api/share/${encodeURIComponent(editingLink.shareId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: editTitle }),
      })
      if (res.ok) {
        showToast({ title: "标题已更新", variant: "success" })
        setEditingLink(null)
        fetchShareLinks()
      } else {
        const message = await readErrorMessage(res, `请求失败 (${res.status})`)
        showToast({ title: "更新失败", description: message, variant: "destructive" })
      }
    } catch {
      showToast({ title: "更新失败", description: "网络错误", variant: "destructive" })
    } finally {
      setEditSaving(false)
    }
  }

  const formatExpiryDate = (date: string | null | undefined) => {
    if (!date) return "永久有效"
    return formatDate(date) || "-"
  }

  const allSelected =
    shareLinks.length > 0 && shareLinks.every((link) => selectedIds.has(link.shareId))

  return (
    <div>
      <PageHeader title="分享管理" description="管理已分享的配置文件链接">
        {selectedIds.size > 0 && (
          <Button
            type="button"
            variant="destructive"
            onClick={handleBatchDelete}
            disabled={batchDeleting}
          >
            {batchDeleting ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Trash2 className="h-4 w-4 mr-2" />
            )}
            删除选中 ({selectedIds.size})
          </Button>
        )}
      </PageHeader>

      {/* Filters */}
      <Card className="mb-4">
        <CardContent className="p-4">
          <div className="flex gap-4">
            <div className="relative flex-1 max-w-sm">
              <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
              <Input
                placeholder="搜索标题或配置名称..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={statusFilter} onValueChange={setStatusFilter}>
              <SelectTrigger className="w-40">
                <SelectValue placeholder="状态" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">全部</SelectItem>
                <SelectItem value="active">有效</SelectItem>
                <SelectItem value="expired">已过期</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* Share List */}
      {loading ? (
        <div className="flex items-center justify-center h-64">
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground" />
        </div>
      ) : shareLinks.length === 0 ? (
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground">
            {search || statusFilter !== "all"
              ? "没有找到匹配的分享链接"
              : "暂无分享链接"}
          </CardContent>
        </Card>
      ) : (
        <Card>
          <CardContent className="p-0">
            <div className="overflow-x-auto">
              <table className="w-full">
                <thead>
                  <tr className="border-b bg-muted/50">
                    <th className="p-4 text-left">
                      <Checkbox
                        aria-label="全选"
                        checked={allSelected}
                        onChange={(e) => handleSelectAll(e.target.checked)}
                      />
                    </th>
                    <th className="p-4 text-left font-medium">标题</th>
                    <th className="p-4 text-left font-medium">配置名称</th>
                    <th className="p-4 text-left font-medium">类型</th>
                    <th className="p-4 text-left font-medium">有效期</th>
                    <th className="p-4 text-left font-medium">浏览</th>
                    <th className="p-4 text-left font-medium">状态</th>
                    <th className="p-4 text-left font-medium">创建时间</th>
                    <th className="p-4 text-right font-medium">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {shareLinks.map((link) => (
                    <tr key={link.shareId} className="border-b hover:bg-muted/25">
                      <td className="p-4">
                        <Checkbox
                          aria-label={`选择 ${link.title || link.configName || link.shareId}`}
                          checked={selectedIds.has(link.shareId)}
                          onChange={(e) => handleSelectOne(link.shareId, e.target.checked)}
                        />
                      </td>
                      <td className="p-4 font-medium">{link.title || "-"}</td>
                      <td className="p-4">{link.configName || "-"}</td>
                      <td className="p-4">
                        <Badge variant={link.isDynamic ? "default" : "outline"}>
                          {link.isDynamic ? "动态" : "静态"}
                        </Badge>
                      </td>
                      <td className="p-4 text-sm">{formatExpiryDate(link.expiresAt)}</td>
                      <td className="p-4 text-sm">{link.views}</td>
                      <td className="p-4">
                        <Badge variant={link.status === "active" ? "default" : "secondary"}>
                          {link.status === "active" ? "有效" : "已过期"}
                        </Badge>
                      </td>
                      <td className="p-4 text-sm text-muted-foreground">
                        {formatDate(link.createdAt) || "-"}
                      </td>
                      <td className="p-4 text-right">
                        <div className="flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => handleCopyLink(link)}
                            title="复制链接"
                            aria-label="复制链接"
                          >
                            <Copy className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => handleOpenEdit(link)}
                            title="编辑标题"
                            aria-label="编辑标题"
                          >
                            <Pencil className="h-4 w-4" />
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={() => handleDelete(link.shareId)}
                            title="删除"
                            aria-label="删除"
                          >
                            <Trash2 className="h-4 w-4 text-destructive" />
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Edit Title Dialog */}
      <Dialog open={!!editingLink} onOpenChange={(open) => !open && setEditingLink(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>编辑标题</DialogTitle>
          </DialogHeader>
          <div className="space-y-2 py-4">
            <Label htmlFor="edit-title">标题（可选）</Label>
            <Input
              id="edit-title"
              placeholder="例如：给张三的订阅"
              maxLength={100}
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
            />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setEditingLink(null)}>
              取消
            </Button>
            <Button type="button" onClick={handleSaveTitle} disabled={editSaving}>
              {editSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
