import { redirect } from "next/navigation"
import { isInitialized } from "@/lib/config"

export const dynamic = "force-dynamic"

export default async function SetupLayout({
  children,
}: {
  children: React.ReactNode
}) {
  if (isInitialized()) {
    redirect("/nodes")
  }

  return children
}
