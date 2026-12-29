"use client"

import type { ClipboardEvent } from "react"
import { Plus, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { showToast } from "@/components/ui/toast"
import { MAX_SUBSCRIPTION_URLS } from "@/lib/subscription-urls"

interface SubscriptionUrlsInputProps {
  idPrefix: string
  label: string
  urls: string[]
  onChange: (nextUrls: string[]) => void
  disabled?: boolean
  allowEmpty?: boolean
}

export function SubscriptionUrlsInput({
  idPrefix,
  label,
  urls,
  onChange,
  disabled = false,
  allowEmpty = false,
}: SubscriptionUrlsInputProps) {
  const rows = urls.length > 0 ? urls : [""]
  const filledCount = rows.filter((item) => item.trim().length > 0).length
  const canAddMore = rows.length < MAX_SUBSCRIPTION_URLS

  const handleItemChange = (index: number, value: string) => {
    const next = [...rows]
    next[index] = value
    onChange(next)
  }

  const handleAddRow = () => {
    if (disabled || !canAddMore) return
    onChange([...rows, ""])
  }

  const handleRemoveRow = (index: number) => {
    if (disabled) return
    if (rows.length <= 1) {
      if (allowEmpty) onChange([""])
      return
    }
    const next = rows.filter((_, i) => i !== index)
    onChange(next.length > 0 ? next : [""])
  }

  const handlePaste = (index: number, event: ClipboardEvent<HTMLInputElement>) => {
    if (disabled) return
    const text = event.clipboardData.getData("text")
    if (!text.includes("\n") && !text.includes("\r")) return

    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0)

    if (lines.length < 2) return

    event.preventDefault()
    const merged = [...rows.slice(0, index), ...lines, ...rows.slice(index + 1)]
    if (merged.length > MAX_SUBSCRIPTION_URLS) {
      showToast({
        title: `单条订阅最多支持 ${MAX_SUBSCRIPTION_URLS} 个链接`,
        description: `已自动保留前 ${MAX_SUBSCRIPTION_URLS} 条`,
        variant: "destructive",
      })
    }
    onChange(merged.slice(0, MAX_SUBSCRIPTION_URLS))
  }

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Label htmlFor={`${idPrefix}-url-0`} className="text-[12px]">
            {label}
          </Label>
          {filledCount >= 2 && (
            <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
              已填 {filledCount} 条
            </span>
          )}
        </div>
        <button
          type="button"
          onClick={handleAddRow}
          disabled={disabled || !canAddMore}
          className="inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Plus className="h-3 w-3" />
          添加链接
        </button>
      </div>

      <div className="space-y-1.5">
        {rows.map((value, index) => {
          const showRemove = rows.length > 1
          const showClear = !showRemove && allowEmpty && value.trim().length > 0
          return (
            <div key={index} className="flex items-center gap-1.5">
              {rows.length > 1 && (
                <span className="w-5 shrink-0 text-right font-mono text-[11px] tabular-nums text-muted-foreground">
                  {index + 1}.
                </span>
              )}
              <Input
                id={`${idPrefix}-url-${index}`}
                placeholder="https://…"
                value={value}
                disabled={disabled}
                onChange={(e) => handleItemChange(index, e.target.value)}
                onPaste={(e) => handlePaste(index, e)}
                className="min-w-0 flex-1 font-mono text-[12px]"
              />
              {showRemove && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled}
                  title="移除该链接"
                  aria-label={`移除第 ${index + 1} 条订阅链接`}
                  className="shrink-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                  onClick={() => handleRemoveRow(index)}
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              )}
              {showClear && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled}
                  title="清空链接"
                  aria-label="清空订阅链接"
                  className="shrink-0 text-muted-foreground hover:text-foreground"
                  onClick={() => handleRemoveRow(index)}
                >
                  <X className="h-3.5 w-3.5" />
                </Button>
              )}
            </div>
          )
        })}
      </div>

      <p className="text-[11px] text-muted-foreground">
        {filledCount >= 2
          ? "多个链接同步时将自动合并全部节点；直连模式会拆分为多个代理集，中转模式会合并为单个代理集。"
          : `支持点击「添加链接」或直接粘贴多行链接（最多 ${MAX_SUBSCRIPTION_URLS} 条）`}
      </p>
    </div>
  )
}
