"use client"

import { useCallback, useEffect } from "react"
import { create } from "zustand"
import { persist } from "zustand/middleware"

export type Theme = "light" | "dark" | "system"

interface ThemeStore {
  theme: Theme
  setTheme: (theme: Theme) => void
}

function normalizeTheme(value: unknown): Theme {
  return value === "light" || value === "dark" || value === "system" ? value : "system"
}

export function applyThemeToDocument(theme: Theme) {
  if (typeof window === "undefined") return
  const root = document.documentElement
  const safeTheme = normalizeTheme(theme)
  const systemTheme = window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light"
  const resolvedTheme = safeTheme === "system" ? systemTheme : safeTheme

  root.classList.remove("light", "dark")
  root.classList.add(resolvedTheme)
}

export const useThemeStore = create<ThemeStore>()(
  persist(
    (set) => ({
      theme: "system",
      setTheme: (theme) => set({ theme: normalizeTheme(theme) }),
    }),
    {
      name: "theme-storage",
    }
  )
)

/**
 * 全局主题同步器：统一应用主题并监听系统配色偏好变化
 */
export function ThemeSync() {
  const theme = useThemeStore((state) => state.theme)

  useEffect(() => {
    applyThemeToDocument(theme)
    if (theme !== "system") return

    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)")
    const handleChange = () => applyThemeToDocument("system")
    mediaQuery.addEventListener("change", handleChange)
    return () => mediaQuery.removeEventListener("change", handleChange)
  }, [theme])

  useEffect(() => {
    const handleStorage = (e: StorageEvent) => {
      if (e.key !== "theme-storage") return
      if (!e.newValue) {
        useThemeStore.setState({ theme: "system" })
        return
      }
      try {
        const parsed = JSON.parse(e.newValue)
        const nextTheme = normalizeTheme(parsed?.state?.theme)
        useThemeStore.setState({ theme: nextTheme })
      } catch {
        // 忽略损坏的存储值
      }
    }
    window.addEventListener("storage", handleStorage)
    return () => window.removeEventListener("storage", handleStorage)
  }, [])

  return null
}

export function useTheme() {
  const { theme, setTheme } = useThemeStore()

  const applyTheme = useCallback(
    (newTheme: Theme) => {
      const safeTheme = normalizeTheme(newTheme)
      applyThemeToDocument(safeTheme)
      setTheme(safeTheme)
    },
    [setTheme]
  )

  return { theme: normalizeTheme(theme), setTheme: applyTheme }
}
