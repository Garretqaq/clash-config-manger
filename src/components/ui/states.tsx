import * as React from "react"
import { AlertCircle, Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

/* 全页加载：只用一个旋转图标，不铺卡片、不写"加载中"文字堆叠 */
export function PageLoading({ className }: { className?: string }) {
  return (
    <div className={cn("flex h-[50vh] items-center justify-center", className)}>
      <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      <span className="sr-only">加载中</span>
    </div>
  )
}

/* 空状态：图标 + 一句说明 + 一个下一步动作。整块留白，不放插图 */
export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
  className,
}: {
  icon: React.ComponentType<{ className?: string }>
  title: string
  description?: string
  action?: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-16 text-center",
        className
      )}
    >
      <span className="flex h-11 w-11 items-center justify-center rounded-md border bg-muted/40">
        <Icon className="h-4 w-4 text-muted-foreground" />
      </span>
      <p className="mt-3 text-sm font-medium text-foreground">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-[13px] leading-relaxed text-muted-foreground">{description}</p>
      )}
      {action && <div className="mt-4">{action}</div>}
    </div>
  )
}

/* 错误状态：与空状态同一版式，只换语义色与动作 */
export function ErrorState({
  title,
  description,
  onRetry,
  retryLabel = "重试",
  className,
}: {
  title: string
  description?: string
  onRetry?: () => void
  retryLabel?: string
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-lg border border-dashed px-6 py-16 text-center",
        className
      )}
    >
      <span className="flex h-10 w-10 items-center justify-center rounded-md bg-destructive-soft">
        <AlertCircle className="h-4 w-4" />
      </span>
      <p className="mt-3 text-sm font-medium text-foreground">{title}</p>
      {description && (
        <p className="mt-1 max-w-sm text-[13px] leading-relaxed text-muted-foreground">{description}</p>
      )}
      {onRetry && (
        <Button type="button" variant="outline" size="sm" className="mt-4" onClick={onRetry}>
          {retryLabel}
        </Button>
      )}
    </div>
  )
}
