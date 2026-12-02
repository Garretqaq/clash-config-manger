"use client"

import { AlertTriangle, CheckCircle2, Info } from "lucide-react"
import { Toaster } from "sonner"

/*
 * Toast 渲染交给 sonner（无障碍、堆叠、关闭延迟都由它处理），
 * 上层仍用 showToast({ title, description, variant }) 这套 API，调用点无需改动。
 */
export function ToastProvider() {
  return (
    <Toaster
      position="bottom-right"
      offset={16}
      gap={8}
      visibleToasts={3}
      closeButton
      icons={{
        success: <CheckCircle2 className="h-4 w-4 text-[hsl(var(--success))]" />,
        error: <AlertTriangle className="h-4 w-4 text-destructive" />,
        info: <Info className="h-4 w-4 text-muted-foreground" />,
      }}
      toastOptions={{
        unstyled: true,
        classNames: {
          toast:
            "group flex w-[340px] max-w-[calc(100vw-2rem)] items-start gap-2.5 rounded-lg border bg-card p-3 shadow-overlay",
          content: "min-w-0 flex-1",
          icon: "mt-px shrink-0",
          title: "text-[13px] font-medium leading-snug text-foreground",
          description: "mt-0.5 text-[12px] leading-relaxed text-muted-foreground",
          closeButton:
            "absolute right-2 top-2 flex h-6 w-6 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          error: "border-destructive/30",
          success: "border-[hsl(var(--success))]/30",
        },
      }}
    />
  )
}
