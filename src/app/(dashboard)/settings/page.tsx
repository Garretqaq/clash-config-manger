"use client"

import Link from "next/link"
import { ShieldCheck, User as UserIcon } from "lucide-react"
import { PageHeader } from "@/components/layout/PageHeader"
import { Badge } from "@/components/ui/badge"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PageLoading } from "@/components/ui/states"
import { useAuth } from "@/contexts/AuthContext"
import {
  PERMISSION_MODULES,
  type PermissionLevel,
  formatPermissionSummary,
  isScopedModule,
} from "@/lib/permissions"
import { AccountManagementSection } from "@/components/settings/AccountManagementSection"
import { PasswordChangeSection } from "@/components/settings/PasswordChangeSection"

const LEVEL_BADGE_MAP: Record<PermissionLevel, { label: string; variant: "default" | "secondary" | "outline" }> = {
  write: { label: "可管理", variant: "default" },
  read: { label: "只读", variant: "secondary" },
  none: { label: "不可访问", variant: "outline" },
}

export default function SettingsPage() {
  const { user, isLoading, isAdmin } = useAuth()

  if (isLoading || !user) {
    return <PageLoading />
  }

  return (
    <div className="page-container">
      <PageHeader
        title="系统设置"
        description={
          isAdmin
            ? "管理使用账号、分配模块权限，并维护管理员自身的安全设置。"
            : "查看当前账号获授的模块权限，或修改自己的登录密码。"
        }
      />

      {isAdmin ? (
        <Tabs defaultValue="accounts" className="space-y-5">
          <TabsList>
            <TabsTrigger value="accounts">账号管理</TabsTrigger>
            <TabsTrigger value="security">个人安全</TabsTrigger>
          </TabsList>

          <TabsContent value="accounts">
            <AccountManagementSection />
          </TabsContent>

          <TabsContent value="security">
            <PasswordChangeSection />
          </TabsContent>
        </Tabs>
      ) : (
        <div className="space-y-6">
          {/* 账号概览 */}
          <div className="rounded-lg border bg-card p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="flex h-10 w-10 items-center justify-center rounded-full bg-primary/10 text-sm font-semibold uppercase text-primary">
                  {user.username.slice(0, 1)}
                </span>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-[15px] font-semibold text-foreground">{user.username}</h2>
                    <Badge variant="secondary" className="gap-1">
                      <UserIcon className="h-3 w-3" />
                      子账号
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-[12px] text-muted-foreground">
                    {user.remark ? `${user.remark} · ` : ""}
                    {formatPermissionSummary(
                      user.role,
                      user.permissions,
                      user.scopes,
                      user.maskSubscriptionUrl
                    )}
                  </p>
                </div>
              </div>
              {user.lastLoginAt && (
                <p className="text-[12px] text-muted-foreground">
                  最近登录：{new Date(user.lastLoginAt).toLocaleString("zh-CN")}
                </p>
              )}
            </div>
          </div>

          {/* 权限一览 */}
          <div className="rounded-lg border bg-card">
            <div className="flex items-center gap-2 border-b px-5 py-3.5">
              <ShieldCheck className="h-4 w-4 text-primary" />
              <h2 className="text-[15px] font-semibold text-foreground">我的模块权限</h2>
            </div>
            <div className="divide-y">
              {PERMISSION_MODULES.map((mod) => {
                const level = user.permissions[mod.key] ?? "none"
                const meta = LEVEL_BADGE_MAP[level]
                const scopeSuffix =
                  level !== "none" && isScopedModule(mod.key)
                    ? user.scopes[mod.key] === "own"
                      ? " · 仅自己"
                      : " · 全部"
                    : ""
                return (
                  <div
                    key={mod.key}
                    className="flex flex-wrap items-center justify-between gap-3 px-5 py-3"
                  >
                    <div className="min-w-0">
                      {level !== "none" ? (
                        <Link
                          href={mod.href}
                          className="text-[13px] font-medium text-foreground hover:text-primary hover:underline"
                        >
                          {mod.label}
                        </Link>
                      ) : (
                        <p className="text-[13px] font-medium text-muted-foreground">{mod.label}</p>
                      )}
                      <p className="text-[12px] text-muted-foreground">{mod.description}</p>
                    </div>
                    <Badge variant={meta.variant}>
                      {meta.label}
                      {scopeSuffix}
                    </Badge>
                  </div>
                )
              })}
            </div>
          </div>

          {/* 自助修改密码 */}
          <PasswordChangeSection />
        </div>
      )}
    </div>
  )
}
