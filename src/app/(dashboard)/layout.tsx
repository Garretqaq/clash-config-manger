import { redirect } from "next/navigation"
import { AppSidebar } from "@/components/layout/AppSidebar"
import { DashboardRouteGuard } from "@/components/layout/DashboardRouteGuard"
import { isInitialized } from "@/lib/config"
import { getCurrentUserFromCookies } from "@/lib/auth"

export const dynamic = "force-dynamic"

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  if (!isInitialized()) {
    redirect("/setup")
  }

  const user = await getCurrentUserFromCookies()
  if (!user) {
    redirect("/login")
  }

  return (
    <div className="min-h-screen bg-background">
      <AppSidebar />
      {/* 内边距与页头对齐：桌面 32px，窄屏 16px；内容宽度交给各页的 .page-container */}
      <main className="min-w-0 px-4 py-6 md:ml-60 md:px-8 md:py-8 xl:px-10">
        <div className="w-full">
          <DashboardRouteGuard>{children}</DashboardRouteGuard>
        </div>
      </main>
    </div>
  )
}
