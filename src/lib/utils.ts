import { type ClassValue, clsx } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

export function formatDate(date: Date | string): string {
  if (date === null || date === undefined || date === "") return ""
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return ""
  return d.toLocaleString("zh-CN", { timeZone: "Asia/Shanghai" })
}

export function formatDateTime(date: Date | string): string {
  if (date === null || date === undefined || date === "") return ""
  const d = new Date(date)
  if (Number.isNaN(d.getTime())) return ""
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    timeZone: "Asia/Shanghai"
  })
}

function execCommandCopy(text: string): boolean {
  if (typeof document === "undefined") {
    return false
  }
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const container =
    active?.closest('[role="dialog"], [role="menu"], [data-radix-popper-content-wrapper]') ??
    document.body
  const textarea = document.createElement("textarea")
  textarea.value = text
  textarea.setAttribute("readonly", "")
  textarea.style.position = "fixed"
  textarea.style.top = "0"
  textarea.style.left = "0"
  textarea.style.width = "1px"
  textarea.style.height = "1px"
  textarea.style.padding = "0"
  textarea.style.border = "0"
  textarea.style.opacity = "0"
  container.appendChild(textarea)
  try {
    textarea.focus({ preventScroll: true })
    textarea.select()
    textarea.setSelectionRange(0, text.length)
    return document.execCommand("copy")
  } finally {
    container.removeChild(textarea)
    active?.focus?.({ preventScroll: true })
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (
      typeof window !== "undefined" &&
      window.isSecureContext &&
      typeof navigator !== "undefined" &&
      navigator.clipboard?.writeText
    ) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        // 降级到 execCommand（权限受限时 writeText 会抛错）
      }
    }
    return execCommandCopy(text)
  } catch {
    return false
  }
}

export function sanitizeFilename(name: string, fallback = "config"): string {
  const cleaned = String(name ?? "")
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, "_")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim()
  if (!cleaned || cleaned === "." || cleaned === "..") {
    return fallback
  }
  return cleaned.slice(0, 200)
}
