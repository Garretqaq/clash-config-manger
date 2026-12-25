"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { cn } from "@/lib/utils"
import {
  Network,
  Rss,
  FileCode2,
  FileText,
  Library,
  Share2,
  LayoutDashboard,
  LogOut,
  Menu,
  X,
  Waypoints,
  Settings,
} from "lucide-react"
import { ThemeToggle } from "./ThemeToggle"
import { useAuth } from "@/contexts/AuthContext"
import type { PermissionModule } from "@/lib/permissions"

interface NavItem {
  title: string
  href: string
  icon: React.ComponentType<{ className?: string }>
  module?: PermissionModule
}

interface NavGroup {
  label: string
  items: NavItem[]
}

/*
 * 导航顺序：节点/订阅（数据来源）→ 配置/分享（日常产出）→ 模板/规则集（低频维护）→ 代理网关（独立旁支）→ 系统设置。
 * 无权限的业务模块自动隐藏；系统设置对所有已登录账号可见。
 */
const navGroups: NavGroup[] = [
  {
    label: "数据",
    items: [
      { title: "节点管理", href: "/nodes", icon: Network, module: "nodes" },
      { title: "订阅管理", href: "/subscriptions", icon: Rss, module: "subscriptions" },
    ],
  },
  {
    label: "配置",
    items: [
      { title: "配置管理", href: "/generated-configs", icon: FileText, module: "configs" },
      { title: "分享管理", href: "/shares", icon: Share2, module: "shares" },
    ],
  },
  {
    label: "素材",
    items: [
      { title: "模板管理", href: "/templates", icon: FileCode2, module: "templates" },
      { title: "规则集管理", href: "/rule-sets", icon: Library, module: "rule-sets" },
    ],
  },
  {
    label: "代理",
    items: [
      { title: "代理网关", href: "/proxy-gateway", icon: Waypoints, module: "proxy-gateway" },
    ],
  },
  {
    label: "系统",
    items: [{ title: "系统设置", href: "/settings", icon: Settings }],
  },
]

export function AppSidebar() {
  const pathname = usePathname()
  const router = useRouter()
  const { user, isLoading, isAdmin, defaultLandingPath, canRead, logout } = useAuth()
  // 用当前路径记住抽屉是否打开，路由变化后自动关闭，避免 useEffect 里 setState
  const [openedPathname, setOpenedPathname] = useState<string | null>(null)
  const mobileOpen = openedPathname === pathname

  useEffect(() => {
    if (!mobileOpen) return
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpenedPathname(null)
      }
    }
    document.addEventListener("keydown", handleKeyDown)
    return () => document.removeEventListener("keydown", handleKeyDown)
  }, [mobileOpen])

  const handleLogout = async () => {
    await logout()
    router.replace("/login")
  }

  const isActive = (href: string) =>
    pathname === href || pathname.startsWith(href + "/")

  const visibleGroups = navGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => !item.module || (!isLoading && canRead(item.module))),
    }))
    .filter((group) => group.items.length > 0)

  const navList = (
    <nav className="flex-1 space-y-6 overflow-y-auto px-3 py-4">
      {visibleGroups.map((group) => (
        <div key={group.label} className="space-y-0.5">
          <p className="px-2.5 pb-1.5 text-[11px] font-medium uppercase tracking-[0.09em] text-muted-foreground/70">
            {group.label}
          </p>
          {group.items.map((item) => {
            const active = isActive(item.href)
            return (
              <Link
                key={item.href}
                href={item.href}
                onClick={() => setOpenedPathname(null)}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "group relative flex h-9 items-center gap-2.5 rounded-md px-2.5 text-[13px] font-medium transition-colors duration-150",
                  active
                    ? "bg-card text-foreground shadow-sm ring-1 ring-border"
                    : "text-muted-foreground hover:bg-accent/70 hover:text-foreground"
                )}
              >
                <span
                  aria-hidden="true"
                  className={cn(
                    "absolute left-0 top-1/2 h-4 w-[2px] -translate-y-1/2 rounded-full bg-primary transition-opacity",
                    active ? "opacity-100" : "opacity-0"
                  )}
                />
                <item.icon
                  className={cn(
                    "h-4 w-4 shrink-0 transition-colors",
                    active ? "text-primary" : "text-muted-foreground group-hover:text-foreground"
                  )}
                />
                {item.title}
              </Link>
            )
          })}
        </div>
      ))}
    </nav>
  )

  const brand = (
    <Link
      href={defaultLandingPath}
      className="flex items-center gap-2.5 rounded-md px-1 py-1 transition-opacity hover:opacity-80"
    >
      <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
        <LayoutDashboard className="h-5 w-5" />
      </span>
      <span className="text-[13px] font-semibold tracking-[-0.01em] text-foreground">
        Clash Manager
      </span>
    </Link>
  )

  return (
    <>
      {/* 移动端顶部栏 */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-card/85 px-4 backdrop-blur-md md:hidden">
        <div className="flex items-center gap-2">
          <button
            type="button"
            className="-ml-1.5 flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            onClick={() => setOpenedPathname(pathname)}
            aria-label="打开导航菜单"
            aria-expanded={mobileOpen}
          >
            <Menu className="h-5 w-5" />
          </button>
          {brand}
        </div>
        <ThemeToggle />
      </header>

      {/* 移动端抽屉遮罩 */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 animate-overlay-in bg-foreground/25 backdrop-blur-[2px] dark:bg-black/60 md:hidden"
          onClick={() => setOpenedPathname(null)}
          aria-hidden="true"
        />
      )}

      <aside
        className={cn(
          "fixed left-0 top-0 z-50 flex h-screen w-60 flex-col border-r bg-[hsl(var(--sidebar))] transition-transform duration-200 ease-out md:z-30 md:translate-x-0",
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        )}
      >
        <div className="flex h-14 shrink-0 items-center justify-between border-b px-3">
          {brand}
          <button
            type="button"
            className="flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground md:hidden"
            onClick={() => setOpenedPathname(null)}
            aria-label="关闭导航菜单"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {navList}

        {/* 底部：账号入口（直达设置）与主题、退出控制条 */}
        <div className="shrink-0 border-t p-3">
          <div className="flex items-center gap-2 rounded-md px-1 py-1">
            <Link
              href="/settings"
              onClick={() => setOpenedPathname(null)}
              title="前往系统设置"
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-1 py-0.5 transition-colors hover:bg-accent/70"
            >
              <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-muted text-[11px] font-semibold uppercase text-muted-foreground">
                {(user?.username || "A").slice(0, 1)}
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-[13px] font-medium leading-tight text-foreground">
                  {isLoading ? "加载中…" : user?.username || "账号"}
                </p>
                <p className="truncate text-[11px] leading-tight text-muted-foreground">
                  {isLoading ? "验证中" : isAdmin ? "管理员" : "子账号"}
                </p>
              </div>
            </Link>
            <ThemeToggle />
            <button
              type="button"
              onClick={handleLogout}
              title="退出登录"
              aria-label="退出登录"
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>
    </>
  )
}
