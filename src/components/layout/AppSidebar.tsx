"use client"

import { useEffect, useState } from "react"
import Link from "next/link"
import { usePathname, useRouter } from "next/navigation"
import { cn } from "@/lib/utils"
import {
  Network,
  Rss,
  FileCode2,
  Settings2,
  LayoutDashboard,
  FileText,
  Share2,
  LogOut,
  User,
  Menu,
  X,
} from "lucide-react"
import { ThemeToggle } from "./ThemeToggle"
import { useAuth } from "@/contexts/AuthContext"
import { Button } from "@/components/ui/button"

const menuItems = [
  {
    title: "订阅管理",
    href: "/subscriptions",
    icon: Rss,
  },
  {
    title: "节点管理",
    href: "/nodes",
    icon: Network,
  },
  {
    title: "模板管理",
    href: "/templates",
    icon: FileCode2,
  },
  {
    title: "配置生成",
    href: "/configs",
    icon: Settings2,
  },
  {
    title: "配置管理",
    href: "/generated-configs",
    icon: FileText,
  },
  {
    title: "分享管理",
    href: "/shares",
    icon: Share2,
  },
]

export function AppSidebar() {
  const pathname = usePathname()
  const router = useRouter()
  const { user, isLoading, logout } = useAuth()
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

  return (
    <>
      {/* 移动端顶部导航栏 */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b bg-card/80 px-4 backdrop-blur-xl md:hidden">
        <div className="flex items-center gap-3">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-9 w-9"
            onClick={() => setOpenedPathname(pathname)}
            aria-label="打开导航菜单"
            aria-expanded={mobileOpen}
          >
            <Menu className="h-5 w-5" />
          </Button>
          <div className="flex items-center gap-2">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <LayoutDashboard className="h-4 w-4" />
            </div>
            <span className="font-heading text-base font-semibold tracking-tight text-foreground">
              Clash Manager
            </span>
          </div>
        </div>
        <ThemeToggle />
      </header>

      {/* 移动端抽屉遮罩 */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 backdrop-blur-sm md:hidden"
          onClick={() => setOpenedPathname(null)}
          aria-hidden="true"
        />
      )}

      {/* 侧边栏（桌面固定，移动端可收起抽屉） */}
      <aside
        className={cn(
          "fixed left-0 top-0 z-50 md:z-40 h-screen w-64 border-r bg-card/95 md:bg-card/80 backdrop-blur-xl transition-transform duration-200 ease-in-out",
          mobileOpen ? "translate-x-0" : "-translate-x-full md:translate-x-0"
        )}
      >
        <div className="flex h-full flex-col">
          {/* Logo Section */}
          <div className="flex h-16 items-center justify-between border-b px-6">
            <div className="flex items-center gap-3">
              <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                <LayoutDashboard className="h-5 w-5" />
              </div>
              <span className="font-heading text-lg font-semibold tracking-tight text-foreground">
                Clash Manager
              </span>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8 md:hidden"
              onClick={() => setOpenedPathname(null)}
              aria-label="关闭导航菜单"
            >
              <X className="h-4 w-4" />
            </Button>
          </div>

          {/* Navigation */}
          <nav className="flex-1 space-y-1 p-4 overflow-y-auto">
            <div className="px-2 py-2">
              <h4 className="mb-2 px-2 text-xs font-semibold uppercase tracking-wider text-muted-foreground/70">
                Platform
              </h4>
              <div className="space-y-1">
                {menuItems.map((item) => {
                  const isActive = pathname === item.href || pathname.startsWith(item.href + "/")
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      onClick={() => setOpenedPathname(null)}
                      className={cn(
                        "group flex items-center justify-between rounded-lg px-3 py-2.5 text-sm font-medium transition-all duration-200 ease-in-out",
                        isActive
                          ? "bg-primary/10 text-primary"
                          : "text-muted-foreground hover:bg-muted hover:text-foreground"
                      )}
                    >
                      <div className="flex items-center gap-3">
                        <item.icon className={cn("h-4 w-4 transition-colors", isActive ? "text-primary" : "text-muted-foreground group-hover:text-foreground")} />
                        {item.title}
                      </div>
                      {isActive && (
                        <div className="h-1.5 w-1.5 rounded-full bg-primary" />
                      )}
                    </Link>
                  )
                })}
              </div>
            </div>
          </nav>

          {/* User Footer */}
          <div className="border-t p-4">
            <div className="flex items-center justify-between gap-2 rounded-xl border bg-background/50 p-2 shadow-sm">
              <div className="flex items-center gap-3 overflow-hidden">
                <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10">
                  <User className="h-4 w-4 text-primary" />
                </div>
                <div className="flex flex-col overflow-hidden">
                  <span className="truncate text-sm font-medium text-foreground">
                    {isLoading ? "加载中..." : (user?.username || "管理员")}
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    Online
                  </span>
                </div>
              </div>

              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="h-8 w-8 hover:bg-muted"
                onClick={handleLogout}
                title="退出登录"
                aria-label="退出登录"
              >
                <LogOut className="h-4 w-4 text-muted-foreground" />
              </Button>
            </div>

            <div className="mt-4 flex items-center justify-end px-2">
              <ThemeToggle />
            </div>
          </div>
        </div>
      </aside>
    </>
  )
}
