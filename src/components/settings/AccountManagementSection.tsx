"use client"

import { useCallback, useEffect, useState } from "react"
import {
  KeyRound,
  Pencil,
  Plus,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserPlus,
  Users,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Switch } from "@/components/ui/switch"
import { EmptyState, ErrorState, PageLoading } from "@/components/ui/states"
import { showToast } from "@/components/ui/toast"
import { useConfirmDialog } from "@/components/ui/confirm-dialog"
import { formatPermissionSummary } from "@/lib/permissions"
import type { User } from "@/contexts/AuthContext"
import { UserFormDialog } from "./UserFormDialog"
import { ResetPasswordDialog } from "./ResetPasswordDialog"

function formatDateTime(value: string | null): string {
  if (!value) return "从未登录"
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "—"
  return date.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function AccountManagementSection() {
  const { confirm } = useConfirmDialog()
  const [users, setUsers] = useState<User[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [togglingId, setTogglingId] = useState<string | null>(null)
  const [formOpen, setFormOpen] = useState(false)
  const [editingUser, setEditingUser] = useState<User | null>(null)
  const [resetUser, setResetUser] = useState<User | null>(null)

  const loadUsers = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch("/api/users", { cache: "no-store" })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error || "获取账号列表失败")
        return
      }
      setUsers(Array.isArray(data?.users) ? (data.users as User[]) : [])
    } catch {
      setError("网络错误，无法获取账号列表")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadUsers()
  }, [loadUsers])

  const handleToggleEnabled = async (target: User, nextEnabled: boolean) => {
    if (target.role === "admin" || togglingId) return
    setTogglingId(target.id)
    try {
      const res = await fetch(`/api/users/${encodeURIComponent(target.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled: nextEnabled }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        showToast({
          title: "操作失败",
          description: data?.error || "更新账号状态失败",
          variant: "destructive",
        })
        return
      }
      showToast({
        title: nextEnabled ? "已启用账号" : "已禁用账号",
        description: nextEnabled
          ? `「${target.username}」现可重新登录`
          : `「${target.username}」的旧登录会话已立即失效`,
        variant: "success",
      })
      await loadUsers()
    } catch {
      showToast({ title: "网络错误", description: "更新状态失败", variant: "destructive" })
    } finally {
      setTogglingId(null)
    }
  }

  const handleDelete = async (target: User) => {
    if (target.role === "admin") return
    const ok = await confirm({
      title: `删除子账号「${target.username}」？`,
      description: "删除后该账号无法再登录，且其现有会话将立即失效。共享业务数据不会被删除。",
      confirmText: "删除",
      variant: "destructive",
    })
    if (!ok) return

    try {
      const res = await fetch(`/api/users/${encodeURIComponent(target.id)}`, {
        method: "DELETE",
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        showToast({
          title: "删除失败",
          description: data?.error || "删除子账号失败",
          variant: "destructive",
        })
        return
      }
      showToast({
        title: "子账号已删除",
        description: `账号「${target.username}」已移除`,
        variant: "success",
      })
      await loadUsers()
    } catch {
      showToast({ title: "网络错误", description: "删除失败", variant: "destructive" })
    }
  }

  if (loading) {
    return <PageLoading className="h-[35vh]" />
  }

  if (error) {
    return <ErrorState title="加载账号列表失败" description={error} onRetry={loadUsers} />
  }

  const subUsers = users.filter((u) => u.role !== "admin")
  const enabledSubCount = subUsers.filter((u) => u.enabled).length

  return (
    <div className="space-y-5">
      {/* 概要与操作栏 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-card p-4">
        <div className="flex flex-wrap items-center gap-6 text-[13px]">
          <div className="flex items-center gap-2">
            <Users className="h-4 w-4 text-muted-foreground" />
            <span className="text-muted-foreground">账号总数</span>
            <span className="font-semibold text-foreground">{users.length}</span>
          </div>
          <div className="flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-[hsl(var(--success))]" />
            <span className="text-muted-foreground">启用子账号</span>
            <span className="font-semibold text-foreground">
              {enabledSubCount} / {subUsers.length}
            </span>
          </div>
        </div>
        <Button
          size="sm"
          onClick={() => {
            setEditingUser(null)
            setFormOpen(true)
          }}
        >
          <Plus className="h-4 w-4" />
          新增子账号
        </Button>
      </div>

      {/* 账号列表 */}
      {users.length === 0 ? (
        <EmptyState
          icon={UserPlus}
          title="暂无账号数据"
          description="点击「新增子账号」创建使用账号并分配模块权限。"
        />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-[13px]">
              <thead className="border-b bg-muted/40 text-[12px] text-muted-foreground">
                <tr>
                  <th className="px-4 py-2.5 font-medium">账号</th>
                  <th className="px-4 py-2.5 font-medium">角色 / 状态</th>
                  <th className="px-4 py-2.5 font-medium">权限概要</th>
                  <th className="px-4 py-2.5 font-medium">最近登录</th>
                  <th className="px-4 py-2.5 text-right font-medium">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {users.map((item) => {
                  const isAdminRow = item.role === "admin"
                  return (
                    <tr key={item.id} className="transition-colors hover:bg-muted/20">
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2.5">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-[12px] font-semibold uppercase text-muted-foreground">
                            {item.username.slice(0, 1)}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-medium text-foreground">{item.username}</p>
                            {item.remark && (
                              <p className="truncate text-[11px] text-muted-foreground">
                                {item.remark}
                              </p>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-2">
                          {isAdminRow ? (
                            <Badge variant="default" className="gap-1">
                              <ShieldCheck className="h-3 w-3" />
                              初始管理员
                            </Badge>
                          ) : (
                            <>
                              <Badge variant={item.enabled ? "secondary" : "outline"}>
                                {item.enabled ? "子账号 · 启用" : "子账号 · 已禁用"}
                              </Badge>
                              <Switch
                                checked={item.enabled}
                                disabled={togglingId === item.id}
                                onCheckedChange={(checked) => handleToggleEnabled(item, checked)}
                                aria-label={`切换 ${item.username} 启用状态`}
                              />
                            </>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-muted-foreground">
                        {formatPermissionSummary(
                          item.role,
                          item.permissions,
                          item.scopes,
                          item.maskSubscriptionUrl
                        )}
                      </td>
                      <td className="px-4 py-3 text-[12px] text-muted-foreground">
                        {formatDateTime(item.lastLoginAt)}
                      </td>
                      <td className="px-4 py-3">
                        {isAdminRow ? (
                          <span className="block text-right text-[12px] text-muted-foreground">
                            受保护（改密请切换至个人安全）
                          </span>
                        ) : (
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => {
                                setEditingUser(item)
                                setFormOpen(true)
                              }}
                              title="编辑备注与权限"
                            >
                              <Pencil className="h-3.5 w-3.5" />
                              编辑
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() => setResetUser(item)}
                              title="重置密码"
                            >
                              <KeyRound className="h-3.5 w-3.5" />
                              改密
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              onClick={() => handleDelete(item)}
                              title="删除子账号"
                              aria-label={`删除 ${item.username}`}
                              className="text-muted-foreground hover:bg-destructive-soft hover:text-destructive"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      <UserFormDialog
        open={formOpen}
        editingUser={editingUser}
        onOpenChange={setFormOpen}
        onSuccess={loadUsers}
      />
      <ResetPasswordDialog
        open={resetUser !== null}
        user={resetUser}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setResetUser(null)
        }}
        onSuccess={loadUsers}
      />
    </div>
  )
}
