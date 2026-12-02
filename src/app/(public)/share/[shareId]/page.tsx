import crypto from "crypto"
import { prisma } from "@/lib/db"
import { ConfigViewer } from "@/components/share/ConfigViewer"

export const dynamic = "force-dynamic"

interface PageProps {
  params: Promise<{ shareId: string }>
  searchParams?: Promise<{ token?: string | string[] }>
}

export default async function SharePage({ params, searchParams }: PageProps) {
  const { shareId } = await params
  const resolvedSearchParams = searchParams ? await searchParams : undefined
  const rawToken =
    typeof resolvedSearchParams?.token === "string"
      ? resolvedSearchParams.token
      : Array.isArray(resolvedSearchParams?.token)
      ? resolvedSearchParams.token[0] ?? ""
      : ""
  const token = rawToken.trim()

  // 未携带 token 时不查询数据库，避免存在性枚举或元数据泄露，由前端引导输入访问令牌
  if (!token) {
    return <ConfigViewer shareId={shareId} initialConfigName="" initialToken="" />
  }

  const shareLink = await prisma.shareLink.findUnique({
    where: { shareId },
    select: {
      id: true,
      accessToken: true,
      configName: true,
      expiresAt: true,
    },
  })

  const providedDigest = crypto.createHash("sha256").update(token).digest()
  const expectedDigest = crypto
    .createHash("sha256")
    .update(shareLink?.accessToken ?? "")
    .digest()
  const isValidToken =
    Boolean(shareLink) && crypto.timingSafeEqual(providedDigest, expectedDigest)

  // 未找到或 token 校验失败统一展示模糊错误卡片，避免泄漏分享是否存在
  if (!shareLink || !isValidToken) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-[380px] rounded-lg border bg-card p-6 text-center shadow-elevated">
          <h1 className="text-[15px] font-semibold text-foreground">无法访问此分享</h1>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            链接不存在，或访问令牌无效
          </p>
        </div>
      </div>
    )
  }

  if (shareLink.expiresAt && new Date() > shareLink.expiresAt) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-[380px] rounded-lg border bg-card p-6 text-center shadow-elevated">
          <h1 className="text-[15px] font-semibold text-foreground">链接已过期</h1>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            此分享链接已过期，无法继续访问
          </p>
        </div>
      </div>
    )
  }

  return (
    <ConfigViewer
      shareId={shareId}
      initialConfigName={shareLink.configName || "未命名配置"}
      initialToken={token}
    />
  )
}
