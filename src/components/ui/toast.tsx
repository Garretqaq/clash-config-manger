"use client"

import * as React from "react"
import { cn } from "@/lib/utils"

interface ToastProps {
  title?: string
  description?: string
  variant?: "default" | "success" | "destructive"
  onClose?: () => void
}

function Toast({ title, description, variant = "default", onClose }: ToastProps) {
  const onCloseRef = React.useRef(onClose)

  React.useEffect(() => {
    onCloseRef.current = onClose
  }, [onClose])

  React.useEffect(() => {
    const timer = setTimeout(() => {
      onCloseRef.current?.()
    }, 3000)
    return () => clearTimeout(timer)
  }, [])

  const variants = {
    default: "bg-background text-foreground border",
    success: "bg-green-500/90 text-white border-green-600",
    destructive: "bg-destructive/90 text-destructive-foreground border-destructive",
  }

  return (
    <div
      role={variant === "destructive" ? "alert" : "status"}
      aria-live={variant === "destructive" ? "assertive" : "polite"}
      className={cn(
        "pointer-events-auto w-80 max-w-full rounded-lg p-4 shadow-lg animate-in duration-300",
        variants[variant]
      )}
    >
      {title && <p className="font-medium">{title}</p>}
      {description && <p className="text-sm opacity-90 mt-1">{description}</p>}
    </div>
  )
}

// Toast 管理器
let nextToastId = 0
let toastCallback: ((props: ToastProps) => void) | null = null

export function setToastCallback(callback: ((props: ToastProps) => void) | null) {
  toastCallback = callback
}

export function showToast(props: ToastProps) {
  toastCallback?.(props)
}

export function ToastContainer() {
  const [toasts, setToasts] = React.useState<Array<ToastProps & { id: number }>>([])

  React.useEffect(() => {
    const handler = (props: ToastProps) => {
      const id = ++nextToastId
      setToasts((prev) => [...prev, { ...props, id }])
    }
    setToastCallback(handler)
    return () => {
      if (toastCallback === handler) {
        toastCallback = null
      }
    }
  }, [])

  const removeToast = React.useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id))
  }, [])

  if (toasts.length === 0) return null

  return (
    <div className="fixed bottom-4 right-4 sm:bottom-6 sm:right-6 z-[70] flex flex-col gap-2 pointer-events-none max-w-[calc(100vw-2rem)]">
      {toasts.map((toast) => (
        <Toast
          key={toast.id}
          title={toast.title}
          description={toast.description}
          variant={toast.variant}
          onClose={() => removeToast(toast.id)}
        />
      ))}
    </div>
  )
}
