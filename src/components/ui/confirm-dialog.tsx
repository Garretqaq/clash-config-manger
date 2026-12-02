"use client"

import * as React from "react"
import { createPortal } from "react-dom"
import { cn } from "@/lib/utils"
import { X } from "lucide-react"

interface ConfirmDialogProps {
  open: boolean
  title: string
  description: string
  confirmText?: string
  cancelText?: string
  variant?: "default" | "destructive"
  onConfirm: () => void
  onCancel: () => void
}

function ConfirmDialogInner({
  open,
  title,
  description,
  confirmText = "确定",
  cancelText = "取消",
  variant = "default",
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  const titleId = React.useId()
  const descriptionId = React.useId()
  const dialogRef = React.useRef<HTMLDivElement>(null)
  const onCancelRef = React.useRef(onCancel)

  React.useEffect(() => {
    onCancelRef.current = onCancel
  }, [onCancel])

  // 打开时绑定 ESC（捕获阶段，避免穿透关闭底层 Dialog）、锁定滚动并管理焦点
  React.useEffect(() => {
    if (!open) return

    const previousActiveElement = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = "hidden"
    dialogRef.current?.focus()

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault()
        e.stopPropagation()
        onCancelRef.current()
      }
    }

    document.addEventListener("keydown", handleKeyDown, true)
    return () => {
      document.removeEventListener("keydown", handleKeyDown, true)
      document.body.style.overflow = previousOverflow
      previousActiveElement?.focus?.()
    }
  }, [open])

  if (!open) return null

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/50 backdrop-blur-sm"
        onClick={onCancel}
      />

      {/* Dialog */}
      <div
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        tabIndex={-1}
        className="relative z-10 w-full max-w-sm rounded-lg bg-background border shadow-lg animate-in focus:outline-none"
      >
        <div className="flex flex-col space-y-1.5 p-6">
          <div className="flex items-start justify-between gap-2">
            <h3 id={titleId} className="text-lg font-semibold">
              {title}
            </h3>
            <button
              type="button"
              onClick={onCancel}
              aria-label="关闭"
              className="rounded-sm opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:outline-none focus:ring-2 focus:ring-ring focus:ring-offset-2"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <p id={descriptionId} className="text-sm text-muted-foreground">
            {description}
          </p>
        </div>
        <div className="flex items-center justify-end space-x-2 p-4 pt-0">
          <button
            type="button"
            onClick={onCancel}
            className={cn(
              "inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors",
              "h-9 px-4 py-2",
              "bg-secondary text-secondary-foreground hover:bg-secondary/80"
            )}
          >
            {cancelText}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={cn(
              "inline-flex items-center justify-center rounded-md text-sm font-medium transition-colors",
              "h-9 px-4 py-2",
              variant === "destructive"
                ? "bg-destructive text-destructive-foreground hover:bg-destructive/90"
                : "bg-primary text-primary-foreground hover:bg-primary/90"
            )}
          >
            {confirmText}
          </button>
        </div>
      </div>
    </div>
  )
}

export interface ConfirmOptions {
  title: string
  description: string
  confirmText?: string
  cancelText?: string
  variant?: "default" | "destructive"
}

type ConfirmState = (ConfirmOptions & {
  id: number
  resolve: (value: boolean) => void
}) | null

let nextConfirmId = 0
let confirmState: ConfirmState = null
const listeners = new Set<() => void>()

function notifyListeners() {
  listeners.forEach((listener) => listener())
}

function subscribeConfirmStore(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

function getConfirmSnapshot(): ConfirmState {
  return confirmState
}

function getServerConfirmSnapshot(): ConfirmState {
  return null
}

function settleConfirm(id: number, result: boolean) {
  if (!confirmState || confirmState.id !== id) return
  const current = confirmState
  confirmState = null
  notifyListeners()
  current.resolve(result)
}

export function showConfirm(config: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    // 并发调用时将前一个未决 Promise 结算为 false，避免永久悬停
    const previous = confirmState
    confirmState = {
      id: ++nextConfirmId,
      title: config.title,
      description: config.description,
      confirmText: config.confirmText,
      cancelText: config.cancelText,
      variant: config.variant,
      resolve,
    }
    notifyListeners()
    if (previous) {
      previous.resolve(false)
    }
  })
}

function ConfirmDialogHost() {
  const state = React.useSyncExternalStore(
    subscribeConfirmStore,
    getConfirmSnapshot,
    getServerConfirmSnapshot
  )
  const [mounted, setMounted] = React.useState(false)

  React.useEffect(() => {
    setMounted(true)
  }, [])

  const handleConfirm = React.useCallback(() => {
    if (state) {
      settleConfirm(state.id, true)
    }
  }, [state])

  const handleCancel = React.useCallback(() => {
    if (state) {
      settleConfirm(state.id, false)
    }
  }, [state])

  if (!mounted || !state) return null

  return createPortal(
    <ConfirmDialogInner
      open={true}
      title={state.title}
      description={state.description}
      confirmText={state.confirmText}
      cancelText={state.cancelText}
      variant={state.variant}
      onConfirm={handleConfirm}
      onCancel={handleCancel}
    />,
    document.body
  )
}

// 兼容保留 useConfirmDialog()：调用页不再订阅 store 状态，避免开关弹窗触发整页重渲染
export function useConfirmDialog() {
  const ConfirmDialog = React.useMemo(() => <ConfirmDialogHost />, [])
  return {
    confirm: showConfirm,
    ConfirmDialog,
  }
}
