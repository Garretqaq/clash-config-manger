import { redirect } from "next/navigation"
import { AppSidebar } from "@/components/layout/AppSidebar"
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
    <div className="flex min-h-screen flex-col md:flex-row">
      <AppSidebar />
      <main className="flex-1 min-w-0 md:ml-64 p-4 md:p-8">
        {children}
      </main>
    </div>
  )
}
