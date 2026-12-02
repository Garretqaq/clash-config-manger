import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "@/lib/utils"

/*
 * 徽标只承担"分类"和"状态"两种语义：
 * - 分类用 mono / outline（协议名、分组数），靠字距而不是靠颜色区分；
 * - 状态用 success / warning / destructive 的柔和底色，一眼能扫。
 */
const badgeVariants = cva(
  "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[11px] font-medium leading-4 whitespace-nowrap",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary/10 text-primary",
        secondary: "border-transparent bg-muted text-muted-foreground",
        outline: "border-border bg-card text-muted-foreground",
        mono: "border-border bg-muted/60 font-mono uppercase tracking-[0.04em] text-muted-foreground",
        success: "border-transparent bg-success-soft",
        warning: "border-transparent bg-warning-soft",
        destructive: "border-transparent bg-destructive-soft",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

export interface BadgeProps
  extends React.HTMLAttributes<HTMLSpanElement>,
    VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return (
    <span className={cn(badgeVariants({ variant }), className)} {...props} />
  )
}

export { Badge, badgeVariants }
