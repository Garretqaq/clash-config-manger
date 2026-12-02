"use client"

import { toast } from "sonner"

/*
 * 保留原有的 showToast(props) 调用形状，内部转成 sonner。
 * 108 处调用点（标题 + 描述 + variant）不需要改。
 */
interface ToastProps {
  title?: string
  description?: string
  variant?: "default" | "success" | "destructive"
  onClose?: () => void
}

export function showToast({ title, description, variant = "default" }: ToastProps) {
  const options = {
    description: description || undefined,
    duration: variant === "destructive" ? 5000 : 3200,
  }

  if (variant === "destructive") {
    toast.error(title || "操作失败", options)
    return
  }
  if (variant === "success") {
    toast.success(title || "操作成功", options)
    return
  }
  toast(title || "提示", options)
}
