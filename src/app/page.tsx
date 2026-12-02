import { redirect } from "next/navigation"
import { isInitialized } from "@/lib/config"
import { getCurrentUserFromCookies } from "@/lib/auth"

export const dynamic = "force-dynamic"

export default async function Home() {
  if (!isInitialized()) {
    redirect("/setup")
  }

  const user = await getCurrentUserFromCookies()
  if (!user) {
    redirect("/login")
  }

  redirect("/nodes")
}
