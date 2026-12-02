"use client"

import { useEffect, useState, useRef, type FormEvent } from "react"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { ScrollArea } from "@/components/ui/scroll-area"
import { Copy, Check, Download, AlertCircle, Loader2, KeyRound } from "lucide-react"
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
      <div className="min-h-screen flex items-center justify-center bg-muted/50">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    )
  }

  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted/50 px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent className="pt-6">
            <AlertCircle className="h-12 w-12 text-destructive mx-auto mb-4" />
            <h1 className="text-xl font-bold mb-2">
              {error === "分享链接不存在" ? "无法访问此分享配置" : error}
            </h1>
            <p className="text-muted-foreground">
              {error === "分享链接不存在"
                ? "链接不存在或已被删除"
                : error === "分享链接已过期"
                ? "此分享链接已过期，无法继续访问"
                : "无法访问此分享配置"}
            </p>
          </CardContent>
        </Card>
      </div>
    )
  }

  if (!activeToken || !data) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-muted/50 px-4">
        <Card className="max-w-md w-full">
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <KeyRound className="h-5 w-5 text-primary" />
              需要访问令牌
            </CardTitle>
            <CardDescription>
              请输入分享链接对应的访问令牌以查看并下载配置
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleTokenSubmit} className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="share-access-token">访问令牌</Label>
                <Input
                  id="share-access-token"
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder="请输入访问令牌"
                  value={tokenInput}
                  onChange={(e) => {
                    setTokenInput(e.target.value)
                    if (tokenError) setTokenError(null)
                  }}
                />
                {tokenError && (
                  <p className="text-xs text-destructive">{tokenError}</p>
                )}
              </div>
              <Button type="submit" className="w-full" disabled={!tokenInput.trim()}>
                查看配置
              </Button>
            </form>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="min-h-screen bg-muted/50">
      <div className="container mx-auto py-8 px-4">
        <Card className="max-w-4xl mx-auto">
          <CardHeader>
            <div className="flex items-start justify-between gap-4">
              <div>
                <CardTitle className="text-xl">{data.configName}</CardTitle>
              </div>
              <div className="flex gap-2 shrink-0">
                <Button type="button" variant="outline" size="sm" onClick={handleCopy}>
                  {copied ? (
                    <Check className="h-4 w-4 mr-1 text-green-500" />
                  ) : (
                    <Copy className="h-4 w-4 mr-1" />
                  )}
                  复制
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={handleDownload}>
                  <Download className="h-4 w-4 mr-1" />
                  下载
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <ScrollArea className="h-[60vh] rounded-lg border">
              <pre className="p-4 text-sm font-mono whitespace-pre-wrap">
                {data.content}
              </pre>
            </ScrollArea>
          </CardContent>
        </Card>
      </div>
    </div>
  )
}
