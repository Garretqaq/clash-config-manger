"use client"

import { useState, useEffect, useCallback, useMemo, useRef } from "react"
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
import { Trash2, Copy, Search, Loader2, Pencil, Share2 as Share2Icon, Users } from "lucide-react"
import { showToast } from "@/components/ui/toast"
import { showConfirm } from "@/components/ui/confirm-dialog"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { EmptyState, PageLoading } from "@/components/ui/states"
import { useAuth } from "@/contexts/AuthContext"
import { ResourceAccessDialog } from "@/components/settings/ResourceAccessDialog"
import type { ShareLink, SharedUserSummary } from "@/lib/types"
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
  const { user, isAdmin, canWrite, isOwnOnly } = useAuth()
  const canWriteShares = canWrite("shares")
  const sharesOwnOnly = isOwnOnly("shares")
  const [ownerFilter, setOwnerFilter] = useState<string>("all")
  const [assignLink, setAssignLink] = useState<ShareLinkWithStatus | null>(null)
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

  const ownerOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const link of shareLinks) {
      if (link.ownerId) {
        map.set(link.ownerId, link.ownerName || "未知账号")
      }
    }
    return Array.from(map.entries()).map(([id, name]) => ({ id, name }))
  }, [shareLinks])

  const visibleShareLinks = useMemo(() => {
    if (sharesOwnOnly || ownerFilter === "all") return shareLinks
    if (ownerFilter === "mine") {
      return shareLinks.filter((link) => link.ownerId === user?.id)
    }
    return shareLinks.filter((link) => link.ownerId === ownerFilter)
  }, [shareLinks, sharesOwnOnly, ownerFilter, user?.id])

  const visibleSelectedIds = useMemo(
    () =>
      visibleShareLinks
        .filter((link) => selectedIds.has(link.shareId))
        .map((link) => link.shareId),
    [visibleShareLinks, selectedIds]
  )

  const handleSelectAll = (checked: boolean) => {
    if (checked) {
      setSelectedIds(new Set(visibleShareLinks.map((link) => link.shareId)))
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
    if (visibleSelectedIds.length === 0 || batchDeleting) return

    const targetIds = visibleSelectedIds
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
    visibleShareLinks.length > 0 && visibleShareLinks.every((link) => selectedIds.has(link.shareId))

  return (
    <div>
      <PageHeader
        title="分享管理"
        description={
          sharesOwnOnly ? "仅显示你创建的及管理员分配给你的分享链接" : "管理已分享的配置文件链接"
        }
      >
        {canWriteShares && visibleSelectedIds.length > 0 && (
          <Button variant="destructive" size="sm" onClick={handleBatchDelete} disabled={batchDeleting}>
            {batchDeleting ? <Loader2 className="animate-spin" /> : <Trash2 />}
            删除选中 {visibleSelectedIds.length}
          </Button>
        )}
      </PageHeader>

      <div className="flex flex-wrap items-center gap-2 pb-3">
        <div className="relative w-full max-w-xs">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder="搜索标题或配置名称…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-8"
          />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="w-36">
            <SelectValue placeholder="状态" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="active">有效</SelectItem>
            <SelectItem value="expired">已过期</SelectItem>
          </SelectContent>
        </Select>
        {!sharesOwnOnly && ownerOptions.length > 1 && (
          <Select value={ownerFilter} onValueChange={setOwnerFilter}>
            <SelectTrigger className="w-36">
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
        )}
        <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
          {visibleShareLinks.length} 条
        </span>
      </div>

      {loading ? (
        <PageLoading />
      ) : visibleShareLinks.length === 0 ? (
        <EmptyState
          icon={Share2Icon}
          title={
            search || statusFilter !== "all" || ownerFilter !== "all"
              ? "没有匹配的分享链接"
              : "暂无分享链接"
          }
          description={
            search || statusFilter !== "all" || ownerFilter !== "all"
              ? "换个关键词，或把筛选切回全部"
              : "在「配置管理」里对任一配置点击分享，即可生成带令牌的访问链接"
          }
        />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left">
              <thead>
                <tr className="border-b bg-muted/40">
                  {canWriteShares && (
                    <th className="w-10 px-3 py-2">
                      <Checkbox
                        aria-label="全选"
                        checked={allSelected}
                        onCheckedChange={(checked) => handleSelectAll(checked === true)}
                      />
                    </th>
                  )}
                  <th className="px-3 py-2 text-label">标题</th>
                  <th className="hidden px-3 py-2 text-label md:table-cell">配置名称</th>
                  {!sharesOwnOnly && (
                    <th className="hidden px-3 py-2 text-label md:table-cell">归属</th>
                  )}
                  <th className="hidden px-3 py-2 text-label sm:table-cell">类型</th>
                  <th className="px-3 py-2 text-label">有效期</th>
                  <th className="hidden px-3 py-2 text-label text-right sm:table-cell">浏览</th>
                  <th className="px-3 py-2 text-label">状态</th>
                  <th className="hidden px-3 py-2 text-label lg:table-cell">创建时间</th>
                  <th className="px-3 py-2 text-label text-right">操作</th>
                </tr>
              </thead>
              <tbody>
                {visibleShareLinks.map((link) => (
                  <tr
                    key={link.shareId}
                    className="border-b transition-colors last:border-0 hover:bg-accent/40"
                  >
                    {canWriteShares && (
                      <td className="px-3 py-2">
                        <Checkbox
                          aria-label={`选择 ${link.title || link.configName || link.shareId}`}
                          checked={selectedIds.has(link.shareId)}
                          onCheckedChange={(checked) => handleSelectOne(link.shareId, checked === true)}
                        />
                      </td>
                    )}
                    <td className="max-w-[220px] truncate px-3 py-2 text-[13px] font-medium text-foreground">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate">
                          {link.title || <span className="text-muted-foreground">—</span>}
                        </span>
                        {sharesOwnOnly && link.ownerId && link.ownerId !== user?.id && (
                          <Badge variant="secondary" className="shrink-0 px-1.5 py-0 text-[10px] font-normal">
                            分配给我
                          </Badge>
                        )}
                      </div>
                    </td>
                    <td className="hidden max-w-[220px] truncate px-3 py-2 text-[13px] text-muted-foreground md:table-cell">
                      {link.configName || "—"}
                    </td>
                    {!sharesOwnOnly && (
                      <td className="hidden max-w-[160px] px-3 py-2 text-[12px] text-muted-foreground md:table-cell">
                        <div className="flex items-center gap-1">
                          <span className="truncate">{link.ownerName || "—"}</span>
                          {isAdmin && (link.sharedUsers?.length ?? 0) > 0 && (
                            <button
                              type="button"
                              onClick={() => setAssignLink(link)}
                              title={`已分配给：${link.sharedUsers!.map((u) => u.username).join("、")}`}
                              className="inline-flex shrink-0 items-center rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary hover:bg-primary/15"
                            >
                              +{link.sharedUsers!.length}
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                    <td className="hidden px-3 py-2 sm:table-cell">
                      <Badge variant={link.isDynamic ? "default" : "outline"}>
                        {link.isDynamic ? "动态" : "静态"}
                      </Badge>
                    </td>
                    <td className="whitespace-nowrap px-3 py-2 text-[12px] text-muted-foreground">
                      {formatExpiryDate(link.expiresAt)}
                    </td>
                    <td className="hidden px-3 py-2 text-right font-mono text-[12px] tabular-nums text-muted-foreground sm:table-cell">
                      {link.views}
                    </td>
                    <td className="px-3 py-2">
                      <Badge variant={link.status === "active" ? "success" : "secondary"}>
                        {link.status === "active" ? "有效" : "已过期"}
                      </Badge>
                    </td>
                    <td className="hidden whitespace-nowrap px-3 py-2 font-mono text-[11px] tabular-nums text-muted-foreground lg:table-cell">
                      {formatDate(link.createdAt) || "—"}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex items-center justify-end gap-0.5">
                        <Button
                          variant="ghost"
                          size="icon-sm"
                          onClick={() => handleCopyLink(link)}
                          title="复制链接"
                          aria-label="复制链接"
                        >
                          <Copy />
                        </Button>
                        {isAdmin && (
                          <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={() => setAssignLink(link)}
                            title="分配给用户"
                            aria-label="分配给用户"
                          >
                            <Users />
                          </Button>
                        )}
                        {canWriteShares && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => handleOpenEdit(link)}
                              title="编辑标题"
                              aria-label="编辑标题"
                            >
                              <Pencil />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => handleDelete(link.shareId)}
                              title="删除"
                              aria-label="删除"
                              className="hover:bg-destructive/10 hover:text-destructive"
                            >
                              <Trash2 />
                            </Button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 编辑标题对话框 */}
      <Dialog open={!!editingLink} onOpenChange={(open) => !open && setEditingLink(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader>
            <DialogTitle>编辑标题</DialogTitle>
            <DialogDescription>标题只用于自己辨认，不会出现在分享页</DialogDescription>
          </DialogHeader>
          <div className="space-y-1.5 py-1">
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
            <Button variant="outline" onClick={() => setEditingLink(null)}>
              取消
            </Button>
            <Button onClick={handleSaveTitle} disabled={editSaving}>
              {editSaving ? "保存中…" : "保存"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 定向分配对话框 */}
      {assignLink && (
        <ResourceAccessDialog
          open={true}
          onOpenChange={(open) => !open && setAssignLink(null)}
          resourceModule="shares"
          resourceName={assignLink.title || assignLink.configName || assignLink.shareId}
          ownerId={assignLink.ownerId}
          initialSharedUsers={assignLink.sharedUsers}
          saveEndpoint={`/api/share/${encodeURIComponent(assignLink.shareId)}/access`}
          onSaved={(sharedUsers: SharedUserSummary[]) => {
            setShareLinks((prev) =>
              prev.map((item) =>
                item.shareId === assignLink.shareId ? { ...item, sharedUsers } : item
              )
            )
          }}
        />
      )}
    </div>
  )
}
