"use client"

import { useEffect, useState, useRef, type FormEvent } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Copy, Check, Download, AlertCircle, Loader2, KeyRound, LayoutDashboard } from "lucide-react"
import { showToast } from "@/components/ui/toast"
import { copyToClipboard, sanitizeFilename } from "@/lib/utils"

interface ConfigViewerProps {
  shareId: string
  initialConfigName: string
  initialToken?: string
}

interface ShareData {
  configName: string
  content: string
}

function parseFilenameFromDisposition(header: string | null): string {
  if (!header) return ""
  const utf8Match = header.match(/filename\*=UTF-8''([^;]+)/i)
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim()).replace(/\.ya?ml$/i, "")
    } catch {
      // ignore malformed URI sequence
    }
  }
  const plainMatch = header.match(/filename="([^"]+)"/i)
  if (plainMatch?.[1]) {
    return plainMatch[1].trim().replace(/\.ya?ml$/i, "")
  }
  return ""
}

export function ConfigViewer({ shareId, initialConfigName, initialToken = "" }: ConfigViewerProps) {
  const normalizedInitialToken = initialToken.trim()
  const [activeToken, setActiveToken] = useState(normalizedInitialToken)
  const [tokenInput, setTokenInput] = useState(normalizedInitialToken)
  const [tokenError, setTokenError] = useState<string | null>(null)
  const [data, setData] = useState<ShareData | null>(null)
  const [loading, setLoading] = useState(Boolean(normalizedInitialToken))
  const [error, setError] = useState<string | null>(null)
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!activeToken) return

    const controller = new AbortController()

    const load = async () => {
      try {
        const res = await fetch(
          `/api/share/${encodeURIComponent(shareId)}?token=${encodeURIComponent(activeToken)}`,
          { signal: controller.signal }
        )

        if (res.status === 401 || res.status === 403) {
          setTokenError("访问令牌无效，请检查后重新输入")
          setData(null)
          setActiveToken("")
          return
        }

        if (res.status === 404) {
          setError("分享链接不存在")
          return
        }

        if (res.status === 410) {
          setError("分享链接已过期")
          return
        }

        if (res.status === 429) {
          setError("请求过于频繁，请稍后再试")
          return
        }

        if (!res.ok) {
          setError("获取配置失败")
          return
        }

        const content = await res.text()
        const resolvedName =
          initialConfigName ||
          parseFilenameFromDisposition(res.headers.get("Content-Disposition")) ||
          "分享配置"
        setData({
          configName: resolvedName,
          content,
        })
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return
        setError("网络错误，请稍后重试")
      } finally {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      }
    }

    load()

    return () => {
      controller.abort()
    }
  }, [shareId, initialConfigName, activeToken])

  const handleTokenSubmit = (e: FormEvent) => {
    e.preventDefault()
    const trimmed = tokenInput.trim()
    if (!trimmed) {
      setTokenError("请输入访问令牌")
      return
    }
    setTokenError(null)
    setError(null)
    setLoading(true)
    setActiveToken(trimmed)
  }

  const handleCopy = async () => {
    if (!data?.content) return
    const ok = await copyToClipboard(data.content)
    if (!ok) {
      showToast({ title: "复制失败", description: "请手动复制配置内容", variant: "destructive" })
      return
    }
    setCopied(true)
    showToast({ title: "已复制到剪贴板", variant: "success" })
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 2000)
  }

  const handleDownload = () => {
    if (!data?.content) return
    const blob = new Blob([data.content], { type: "text/yaml;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = `${sanitizeFilename(data.configName, "config")}.yaml`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-[380px] rounded-lg border bg-card p-6 text-center shadow-elevated">
          <span className="mx-auto flex h-10 w-10 items-center justify-center rounded-md bg-destructive-soft">
            <AlertCircle className="h-4 w-4" />
          </span>
          <h1 className="mt-3 text-[15px] font-semibold text-foreground">
            {error === "分享链接不存在" ? "无法访问此分享" : error}
          </h1>
          <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
            {error === "分享链接不存在"
              ? "链接不存在或已被删除"
              : error === "分享链接已过期"
                ? "此分享链接已过期，无法继续访问"
                : "无法访问此分享配置"}
          </p>
        </div>
      </div>
    )
  }

  if (!activeToken || !data) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background px-4">
        <div className="w-full max-w-[380px]">
          <div className="mb-6 text-center">
            <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <LayoutDashboard className="h-6 w-6" />
            </span>
            <h1 className="mt-3 text-[17px] font-semibold tracking-[-0.02em] text-foreground">
              需要访问令牌
            </h1>
            <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
              请输入分享链接对应的访问令牌以查看并下载配置
            </p>
          </div>

          <form onSubmit={handleTokenSubmit} className="rounded-lg border bg-card p-5 shadow-elevated">
            <div className="space-y-1.5">
              <Label htmlFor="share-access-token">访问令牌</Label>
              <Input
                id="share-access-token"
                type="text"
                autoComplete="off"
                spellCheck={false}
                placeholder="请输入访问令牌"
                className="font-mono text-[12px]"
                value={tokenInput}
                onChange={(e) => {
                  setTokenInput(e.target.value)
                  if (tokenError) setTokenError(null)
                }}
              />
              {tokenError && <p className="text-[11px] text-destructive">{tokenError}</p>}
            </div>
            <Button type="submit" className="mt-4 w-full" size="lg" disabled={!tokenInput.trim()}>
              <KeyRound />
              查看配置
            </Button>
          </form>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-background">
      <div className="mx-auto w-full max-w-4xl px-4 py-8">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-label">共享配置</p>
            <h1 className="mt-0.5 truncate text-[17px] font-semibold tracking-[-0.02em] text-foreground">
              {data.configName}
            </h1>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Button variant="outline" size="sm" onClick={handleCopy}>
              {copied ? (
                <Check className="text-[hsl(var(--success))]" />
              ) : (
                <Copy />
              )}
              {copied ? "已复制" : "复制"}
            </Button>
            <Button size="sm" onClick={handleDownload}>
              <Download />
              下载
            </Button>
          </div>
        </div>

        <div className="overflow-hidden rounded-lg border bg-card shadow-soft">
          <div className="flex items-center gap-2 border-b px-3 py-2">
            <span className="font-mono text-[11px] text-muted-foreground">YAML</span>
            <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
              {data.content.split("\n").length} 行
            </span>
          </div>
          <ScrollArea className="h-[calc(100vh-16rem)] min-h-[320px]">
            <pre className="p-4 font-mono text-[12px] leading-relaxed whitespace-pre-wrap">
              {data.content}
            </pre>
          </ScrollArea>
        </div>

        <p className="mt-4 text-center text-[11px] text-muted-foreground">
          由 Clash Config Manager 提供
        </p>
      </div>
    </div>
  )
}
