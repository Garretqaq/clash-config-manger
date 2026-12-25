"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { ShieldAlert } from "lucide-react"
import { useAuth } from "@/contexts/AuthContext"
import {
  getModuleLabel,
  getRequiredPermissionForPathname,
  hasPermission,
} from "@/lib/permissions"
import { Button, buttonVariants } from "@/components/ui/button"
import { PageLoading } from "@/components/ui/states"

export function DashboardRouteGuard({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const { user, isLoading, defaultLandingPath } = useAuth()

  const requirement = getRequiredPermissionForPathname(pathname)
  if (!requirement) {
    return <>{children}</>
  }

  if (isLoading || !user) {
    return <PageLoading />
  }

  if (hasPermission(user, requirement.module, requirement.level)) {
    return <>{children}</>
  }

  const moduleLabel = getModuleLabel(requirement.module)
  const levelLabel = requirement.level === "write" ? "可管理" : "只读"

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="w-full max-w-md rounded-lg border bg-card p-6 text-center shadow-sm">
        <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-destructive-soft text-destructive">
          <ShieldAlert className="h-6 w-6" />
        </span>
        <h2 className="mt-4 text-[17px] font-semibold text-foreground">无权访问此页面</h2>
        <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">
          当前账号缺少「{moduleLabel}」的
          <span className="font-medium text-foreground">{levelLabel}</span>
          权限。如需使用，请联系管理员在系统设置中为你授权。
        </p>
        <div className="mt-5 flex items-center justify-center gap-2">
          <Link href={defaultLandingPath} className={buttonVariants({ size: "sm" })}>
            返回可用页面
          </Link>
          <Link
            href="/settings"
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            查看我的权限
          </Link>
        </div>
      </div>
    </div>
  )
}
