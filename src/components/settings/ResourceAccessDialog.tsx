"use client"

import { useEffect, useMemo, useState } from "react"
import { Loader2, Search, Users } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { showToast } from "@/components/ui/toast"
import type { User } from "@/contexts/AuthContext"
import type { ScopedModule } from "@/lib/permissions"
import type { SharedUserSummary } from "@/lib/types"

interface ResourceAccessDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  resourceModule: ScopedModule
  resourceName: string
  ownerId?: string | null
  initialSharedUsers?: SharedUserSummary[]
  saveEndpoint: string
  onSaved: (sharedUsers: SharedUserSummary[]) => void
}

function getModulePermissionHint(user: User, mod: ScopedModule): {
  label: string
  variant: "default" | "secondary" | "outline"
} {
  const level = user.permissions[mod] ?? "none"
  const scope = user.scopes[mod] ?? "all"
  if (level === "none") {
    return { label: "无模块权限", variant: "outline" }
  }
  const levelText = level === "write" ? "可管理" : "只读"
  if (scope === "all") {
    return { label: `${levelText} · 已可见全部`, variant: "secondary" }
  }
  return {
    label: `${levelText} · 仅自己`,
    variant: level === "write" ? "default" : "secondary",
  }
}

export function ResourceAccessDialog({
  open,
  onOpenChange,
  resourceModule,
  resourceName,
  ownerId,
  initialSharedUsers,
  saveEndpoint,
  onSaved,
}: ResourceAccessDialogProps) {
  const [allUsers, setAllUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [search, setSearch] = useState("")
  const [saving, setSaving] = useState(false)

  const moduleLabel = resourceModule === "configs" ? "配置" : "分享链接"

  useEffect(() => {
    if (!open) return
    setSelectedIds(new Set((initialSharedUsers ?? []).map((item) => item.id)))
    setSearch("")
    setLoadError(null)
    setLoading(true)

    let cancelled = false
    fetch("/api/users", { cache: "no-store" })
      .then(async (res) => {
        const data = await res.json().catch(() => null)
        if (!res.ok) {
          throw new Error(data?.error || "获取子账号列表失败")
        }
        if (cancelled) return
        setAllUsers(Array.isArray(data?.users) ? (data.users as User[]) : [])
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setLoadError(error instanceof Error ? error.message : "网络错误，无法加载账号列表")
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, initialSharedUsers])

  const assignableUsers = useMemo(
    () => allUsers.filter((u) => u.role !== "admin" && u.id !== ownerId),
    [allUsers, ownerId]
  )

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase()
    if (!q) return assignableUsers
    return assignableUsers.filter(
      (u) =>
        u.username.toLowerCase().includes(q) ||
        (u.remark && u.remark.toLowerCase().includes(q))
    )
  }, [assignableUsers, search])

  const toggleOne = (id: string, checked: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }

  const handleSave = async () => {
    if (saving) return
    setSaving(true)
    try {
      const res = await fetch(saveEndpoint, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ userIds: Array.from(selectedIds) }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        showToast({
          title: "保存分配失败",
          description: data?.error || `请求失败 (${res.status})`,
          variant: "destructive",
        })
        return
      }
      const nextShared = Array.isArray(data?.sharedUsers)
        ? (data.sharedUsers as SharedUserSummary[])
        : []
      showToast({
        title: "分配已更新",
        description:
          nextShared.length > 0
            ? `已分配给 ${nextShared.length} 个子账号`
            : `已取消「${resourceName}」的全部定向分配`,
        variant: "success",
      })
      onSaved(nextShared)
      onOpenChange(false)
    } catch {
      showToast({
        title: "保存分配失败",
        description: "网络错误，请稍后重试",
        variant: "destructive",
      })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !saving && onOpenChange(next)}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-4 w-4 text-primary" />
            分配{moduleLabel}给指定用户
          </DialogTitle>
          <DialogDescription>
            将「{resourceName}」分配给选中的子账号。对方能看到并执行的操作跟随其自身的「
            {moduleLabel === "配置" ? "配置管理" : "分享管理"}」模块权限（只读或可管理）。
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="flex items-center justify-center py-10 text-[13px] text-muted-foreground">
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
            正在加载子账号…
          </div>
        ) : loadError ? (
          <div className="rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[13px] text-destructive">
            {loadError}
          </div>
        ) : assignableUsers.length === 0 ? (
          <div className="rounded-md border border-dashed py-10 text-center text-[13px] text-muted-foreground">
            暂无可分配的子账号（请先在「系统设置」中创建子账号）。
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                <Input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="搜索用户名或备注…"
                  className="h-8 pl-8 text-[12px]"
                />
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-8 text-[12px]"
                onClick={() =>
                  setSelectedIds(new Set(filteredUsers.map((u) => u.id)))
                }
                disabled={filteredUsers.length === 0}
              >
                全选
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="h-8 text-[12px]"
                onClick={() => setSelectedIds(new Set())}
                disabled={selectedIds.size === 0}
              >
                清空
              </Button>
            </div>

            <ScrollArea className="max-h-72 rounded-md border">
              {filteredUsers.length === 0 ? (
                <p className="py-8 text-center text-[12px] text-muted-foreground">
                  没有匹配的子账号
                </p>
              ) : (
                <div className="divide-y">
                  {filteredUsers.map((u) => {
                    const checked = selectedIds.has(u.id)
                    const hint = getModulePermissionHint(u, resourceModule)
                    return (
                      <label
                        key={u.id}
                        className="flex cursor-pointer items-center gap-3 px-3 py-2.5 transition-colors hover:bg-accent/40"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={(val) => toggleOne(u.id, val === true)}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5">
                            <span className="truncate text-[13px] font-medium text-foreground">
                              {u.username}
                            </span>
                            {!u.enabled && (
                              <Badge variant="outline" className="px-1.5 py-0 text-[10px]">
                                已禁用
                              </Badge>
                            )}
                          </div>
                          {u.remark && (
                            <p className="truncate text-[11px] text-muted-foreground">
                              {u.remark}
                            </p>
                          )}
                        </div>
                        <Badge variant={hint.variant} className="shrink-0 text-[10px]">
                          {hint.label}
                        </Badge>
                      </label>
                    )
                  })}
                </div>
              )}
            </ScrollArea>

            <p className="text-[11px] text-muted-foreground">
              已选择 {selectedIds.size} 个子账号 · 配置与分享的分配相互独立，不会自动连带。
            </p>
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            取消
          </Button>
          <Button
            type="button"
            onClick={handleSave}
            disabled={saving || loading || Boolean(loadError) || assignableUsers.length === 0}
          >
            {saving ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                保存中…
              </>
            ) : (
              "保存分配"
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
