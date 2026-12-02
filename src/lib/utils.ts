import { type ClassValue, clsx } from "clsx"
import { extendTailwindMerge } from "tailwind-merge"

// 自定义主题键必须显式登记给 tailwind-merge，否则它按命名猜分组：
// bg-check（自定义的 backgroundImage）会被当成背景色，与 checked:bg-primary 同组合并、
// 丢掉排在前面的那个 —— 表现就是勾选后只剩白勾画在白底上，看着像勾不上。
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'bg-image': ['bg-check'],
    },
  },
})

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

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        // 降级到 execCommand（部分 HTTP 环境或权限受限时 writeText 会抛错）
      }
    }
    if (typeof document === "undefined") {
      return false
    }
    const textarea = document.createElement("textarea")
    textarea.value = text
    textarea.setAttribute("readonly", "")
    textarea.style.position = "fixed"
    textarea.style.top = "-9999px"
    textarea.style.left = "-9999px"
    textarea.style.opacity = "0"
    document.body.appendChild(textarea)
    try {
      textarea.focus()
      textarea.select()
      return document.execCommand("copy")
    } finally {
      document.body.removeChild(textarea)
    }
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
