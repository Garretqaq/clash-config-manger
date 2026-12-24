"use client"

import { useEffect, useMemo, useState } from "react"
import { Info, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { showToast } from "@/components/ui/toast"
import {
  EMPTY_FETCH_PROXY,
  FetchProxyFields,
  toFetchProxyPayload,
  type FetchProxyValue,
} from "@/components/subscription/FetchProxyFields"
import { applyRuleProviderUrlReplace, isValidHttpUrl } from "@/lib/clash-rule-providers"
import type { RuleProviderRecord } from "@/lib/types"

const INTERVAL_PRESETS = [
  { label: "1h", value: "3600" },
  { label: "6h", value: "21600" },
  { label: "12h", value: "43200" },
  { label: "24h", value: "86400" },
  { label: "7d", value: "604800" },
]

interface BatchRuleProviderDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  selectedRecords: RuleProviderRecord[]
  onSuccess: () => void
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const text = await res.text()
    if (!text) return fallback
    const data = JSON.parse(text) as { error?: unknown }
    return typeof data.error === "string" && data.error ? data.error : fallback
  } catch {
    return fallback
  }
}

export function BatchRuleProviderDialog({
  open,
  onOpenChange,
  selectedRecords,
  onSuccess,
}: BatchRuleProviderDialogProps) {
  const [applyMode, setApplyMode] = useState(false)
  const [proxyMode, setProxyMode] = useState<"direct" | "relay">("relay")

  const [applyFetchProxy, setApplyFetchProxy] = useState(false)
  const [fetchProxy, setFetchProxy] = useState<FetchProxyValue>({ ...EMPTY_FETCH_PROXY })

  const [applyInterval, setApplyInterval] = useState(false)
  const [interval, setInterval] = useState("86400")

  const [applyUrlReplace, setApplyUrlReplace] = useState(false)
  const [urlSearch, setUrlSearch] = useState("")
  const [urlReplace, setUrlReplace] = useState("")

  const [warmCache, setWarmCache] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    setApplyMode(false)
    setProxyMode("relay")
    setApplyFetchProxy(false)
    setFetchProxy({ ...EMPTY_FETCH_PROXY })
    setApplyInterval(false)
    setInterval("86400")
    setApplyUrlReplace(false)
    setUrlSearch("")
    setUrlReplace("")
    setWarmCache(false)
  }, [open])

  const httpRecords = useMemo(
    () => selectedRecords.filter((record) => record.type === "http"),
    [selectedRecords]
  )
  const fileCount = selectedRecords.length - httpRecords.length

  const urlPreview = useMemo(() => {
    if (!applyUrlReplace || !urlSearch.trim()) {
      return { matched: 0, invalidNames: [] as string[], samples: [] as Array<{ name: string; next: string }> }
    }
    let matched = 0
    const invalidNames: string[] = []
    const samples: Array<{ name: string; next: string }> = []
    for (const record of httpRecords) {
      const replaced = applyRuleProviderUrlReplace(record.url, urlSearch, urlReplace)
      if (!replaced.changed) continue
      matched += 1
      if (!isValidHttpUrl(replaced.url)) {
        invalidNames.push(record.name)
      }
      if (samples.length < 2) {
        samples.push({ name: record.name, next: replaced.url })
      }
    }
    return { matched, invalidNames, samples }
  }, [applyUrlReplace, urlSearch, urlReplace, httpRecords])

  const willHaveRelayTarget = useMemo(() => {
    if (applyMode) return proxyMode === "relay" && httpRecords.length > 0
    return httpRecords.some((record) => record.proxyMode === "relay")
  }, [applyMode, proxyMode, httpRecords])

  const hasAnySelection = applyMode || applyFetchProxy || applyInterval || applyUrlReplace
  const intervalError = useMemo(() => {
    if (!applyInterval) return null
    const num = Number(interval.trim())
    if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
      return "刷新间隔必须为正整数（秒）"
    }
    return null
  }, [applyInterval, interval])

  const urlReplaceError = useMemo(() => {
    if (!applyUrlReplace) return null
    if (!urlSearch.trim()) return "请填写要查找的文本"
    if (urlPreview.invalidNames.length > 0) {
      const preview = urlPreview.invalidNames.slice(0, 3).join("、")
      return `替换后以下规则集 URL 无效：${preview}`
    }
    return null
  }, [applyUrlReplace, urlSearch, urlPreview.invalidNames])

  const canSubmit =
    hasAnySelection &&
    !submitting &&
    !intervalError &&
    !urlReplaceError &&
    selectedRecords.length > 0

  const handleSubmit = async () => {
    if (!canSubmit) return

    const patch: Record<string, unknown> = {}
    if (applyMode) {
      patch.proxyMode = proxyMode
    }
    if (applyFetchProxy) {
      patch.fetchProxy = toFetchProxyPayload(fetchProxy)
    }
    if (applyInterval) {
      patch.interval = Number(interval.trim())
    }
    if (applyUrlReplace) {
      patch.urlReplace = { search: urlSearch, replace: urlReplace }
    }

    setSubmitting(true)
    try {
      const ids = selectedRecords.map((record) => record.id)
      const res = await fetch("/api/rule-providers/batch", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "update", ids, patch }),
      })

      if (!res.ok) {
        showToast({
          title: "批量设置失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }

      const data = (await res.json()) as {
        updatedCount: number
        skippedFileCount: number
        affectedConfigs: number
        failedConfigs: string[]
      }

      let warmSummary = ""
      if (warmCache && willHaveRelayTarget) {
        try {
          const refreshRes = await fetch("/api/rule-providers/refresh", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids }),
          })
          if (refreshRes.ok) {
            const refreshData = (await refreshRes.json()) as {
              refreshed: number
              failed: number
              skipped: number
            }
            warmSummary = `；预热缓存成功 ${refreshData.refreshed}、失败 ${refreshData.failed}`
          } else {
            warmSummary = "；预热缓存请求失败"
          }
        } catch {
          warmSummary = "；预热缓存网络异常"
        }
      }

      const failedConfigs = data.failedConfigs ?? []
      if (failedConfigs.length > 0) {
        showToast({
          title: "已更新，但部分配置同步失败",
          description: `更新 ${data.updatedCount} 条；以下配置重生成失败：${failedConfigs.join("、")}${warmSummary}`,
          variant: "destructive",
        })
      } else {
        const parts = [`已更新 ${data.updatedCount} 条规则集`]
        if (data.skippedFileCount > 0) {
          parts.push(`跳过 ${data.skippedFileCount} 条本地文件`)
        }
        if (data.affectedConfigs > 0) {
          parts.push(`同步重生成 ${data.affectedConfigs} 份配置`)
        }
        showToast({
          title: "批量设置完成",
          description: `${parts.join("，")}${warmSummary}`,
          variant: "success",
        })
      }

      onOpenChange(false)
      onSuccess()
    } catch (error) {
      console.error("批量设置规则集失败:", error)
      showToast({ title: "批量设置失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>批量设置规则集</DialogTitle>
          <DialogDescription>
            已选中 {selectedRecords.length} 条规则集（其中 {httpRecords.length} 条为 HTTP
            {fileCount > 0 ? `，${fileCount} 条本地文件将跳过 HTTP 专属项` : ""}）。未勾选的项保持各自原值。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-1">
          {/* 1. 下发模式 */}
          <div className="space-y-2 rounded-md border p-3">
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium">
              <Checkbox
                checked={applyMode}
                onCheckedChange={(checked) => setApplyMode(checked === true)}
              />
              <span>修改下发模式</span>
            </label>
            {applyMode && (
              <div className="grid grid-cols-1 gap-2 pl-6 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setProxyMode("direct")}
                  className={`rounded-md border px-3 py-2 text-left transition-colors ${
                    proxyMode === "direct"
                      ? "border-primary bg-primary/5 text-foreground"
                      : "border-border text-muted-foreground hover:bg-muted/40"
                  }`}
                >
                  <div className="text-[12px] font-medium">直连远程</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    客户端直接拉取源 CDN
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => setProxyMode("relay")}
                  className={`rounded-md border px-3 py-2 text-left transition-colors ${
                    proxyMode === "relay"
                      ? "border-primary bg-primary/5 text-foreground"
                      : "border-border text-muted-foreground hover:bg-muted/40"
                  }`}
                >
                  <div className="text-[12px] font-medium">本地中转</div>
                  <div className="mt-0.5 text-[11px] text-muted-foreground">
                    服务端代拉并缓存，隐藏源地址
                  </div>
                </button>
              </div>
            )}
          </div>

          {/* 2. 服务端拉取代理 */}
          <div className="space-y-2 rounded-md border p-3">
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium">
              <Checkbox
                checked={applyFetchProxy}
                onCheckedChange={(checked) => setApplyFetchProxy(checked === true)}
              />
              <span>修改服务端拉取代理</span>
            </label>
            {applyFetchProxy && (
              <div className="pl-6">
                <FetchProxyFields
                  idPrefix="batch-rp"
                  value={fetchProxy}
                  onChange={setFetchProxy}
                  description="仅本地中转拉取源站时生效"
                  helperText="源站无法直连时，可统一走代理网关通道、HTTP/SOCKS5 节点或固定代理"
                />
              </div>
            )}
          </div>

          {/* 3. 刷新间隔 */}
          <div className="space-y-2 rounded-md border p-3">
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium">
              <Checkbox
                checked={applyInterval}
                onCheckedChange={(checked) => setApplyInterval(checked === true)}
              />
              <span>修改刷新间隔（interval）</span>
            </label>
            {applyInterval && (
              <div className="space-y-2 pl-6">
                <div className="flex flex-wrap items-center gap-1.5">
                  {INTERVAL_PRESETS.map((preset) => (
                    <Button
                      key={preset.value}
                      type="button"
                      size="sm"
                      variant={interval.trim() === preset.value ? "default" : "outline"}
                      className="h-7 px-2.5 text-[11px]"
                      onClick={() => setInterval(preset.value)}
                    >
                      {preset.label}
                    </Button>
                  ))}
                  <div className="flex items-center gap-1.5">
                    <Input
                      className="h-7 w-24 font-mono text-xs"
                      value={interval}
                      onChange={(e) => setInterval(e.target.value)}
                      placeholder="86400"
                    />
                    <span className="text-[11px] text-muted-foreground">秒</span>
                  </div>
                </div>
                {intervalError && (
                  <p className="text-[11px] text-destructive">{intervalError}</p>
                )}
              </div>
            )}
          </div>

          {/* 4. 批量替换源 URL */}
          <div className="space-y-2 rounded-md border p-3">
            <label className="flex cursor-pointer items-center gap-2 text-[13px] font-medium">
              <Checkbox
                checked={applyUrlReplace}
                onCheckedChange={(checked) => setApplyUrlReplace(checked === true)}
              />
              <span>批量替换源 URL 前缀 / 域名</span>
            </label>
            {applyUrlReplace && (
              <div className="space-y-2 pl-6">
                <div className="grid gap-2">
                  <div className="space-y-1">
                    <Label htmlFor="batch-url-search" className="text-[11px] text-muted-foreground">
                      查找文本（按字面匹配）
                    </Label>
                    <Input
                      id="batch-url-search"
                      className="h-8 font-mono text-xs"
                      placeholder="https://cdn.jsdelivr.net/gh/"
                      value={urlSearch}
                      onChange={(e) => setUrlSearch(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="batch-url-replace" className="text-[11px] text-muted-foreground">
                      替换为
                    </Label>
                    <Input
                      id="batch-url-replace"
                      className="h-8 font-mono text-xs"
                      placeholder="https://testingcf.jsdelivr.net/gh/"
                      value={urlReplace}
                      onChange={(e) => setUrlReplace(e.target.value)}
                    />
                  </div>
                </div>
                {urlReplaceError ? (
                  <p className="text-[11px] text-destructive">{urlReplaceError}</p>
                ) : urlSearch.trim() ? (
                  <div className="space-y-1 rounded bg-muted/40 p-2 text-[11px] text-muted-foreground">
                    <div>
                      命中 <span className="font-mono font-medium text-foreground">{urlPreview.matched}</span> / {httpRecords.length} 条 HTTP 规则集
                    </div>
                    {urlPreview.samples.map((sample) => (
                      <p key={sample.name} className="truncate font-mono text-[10px]">
                        <span className="text-foreground">{sample.name}</span> → {sample.next}
                      </p>
                    ))}
                  </div>
                ) : null}
              </div>
            )}
          </div>

          <div className="space-y-2 border-t pt-2.5">
            <label
              className={`flex items-center gap-2 text-[12px] ${
                willHaveRelayTarget ? "cursor-pointer text-foreground" : "cursor-not-allowed text-muted-foreground/60"
              }`}
            >
              <Checkbox
                checked={warmCache && willHaveRelayTarget}
                disabled={!willHaveRelayTarget}
                onCheckedChange={(checked) => setWarmCache(checked === true)}
              />
              <span>保存后立即拉取并预热选中项的本地缓存</span>
            </label>
            <p className="flex items-start gap-1.5 text-[11px] text-muted-foreground">
              <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span>关联配置将在批量更新后合并重生成（每份配置仅重算一次）。</span>
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={submitting}>
            取消
          </Button>
          <Button onClick={handleSubmit} disabled={!canSubmit}>
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            应用设置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
