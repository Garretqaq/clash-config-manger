"use client"

import { useState, useRef, useCallback, type KeyboardEvent } from "react"
import {
  SlidersHorizontal,
  Code2,
  Wand2,
  RotateCcw,
  AlertCircle,
  AlertTriangle,
} from "lucide-react"
import { Button } from "@/components/ui/button"
import { showToast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"

export type EditorMode = "visual" | "yaml"

export interface YamlParseOutcome<T> {
  ok: true
  value: T
  warnings?: string[]
}

export interface YamlParseFailure {
  ok: false
  error: string
}

export function useSectionYamlSync<T>({
  externalText,
  resetEpoch = 0,
  serialize,
  parse,
  onApply,
  onYamlErrorChange,
}: {
  externalText: string
  resetEpoch?: number
  serialize: (value: T) => string
  parse: (text: string) => YamlParseOutcome<T> | YamlParseFailure
  onApply: (value: T) => void
  onYamlErrorChange?: (error: string | null) => void
}) {
  const [mode, setMode] = useState<EditorMode>("visual")
  const [draft, setDraft] = useState<{
    baseExternalKey: string
    text: string
    error: string | null
    warnings: string[]
  } | null>(null)

  const externalKey = `${resetEpoch}::${externalText}`
  const activeDraft = draft && draft.baseExternalKey === externalKey ? draft : null

  const displayText = activeDraft ? activeDraft.text : externalText
  const displayError = activeDraft ? activeDraft.error : null
  const displayWarnings = activeDraft ? activeDraft.warnings : []

  const handleModeChange = useCallback(
    (nextMode: EditorMode) => {
      if (nextMode === mode) return
      if (nextMode === "yaml") {
        setMode("yaml")
        setDraft({
          baseExternalKey: externalKey,
          text: externalText,
          error: null,
          warnings: [],
        })
        onYamlErrorChange?.(null)
        return
      }

      if (displayError) {
        showToast({
          title: "YAML 存在语法或校验错误",
          description: "请先修复错误或点击「还原」后再切换回可视化模式",
          variant: "destructive",
        })
        return
      }

      setDraft(null)
      setMode("visual")
      onYamlErrorChange?.(null)
    },
    [mode, externalKey, externalText, displayError, onYamlErrorChange]
  )

  const handleYamlChange = useCallback(
    (nextText: string) => {
      const result = parse(nextText)
      if (result.ok) {
        const nextExternalKey = `${resetEpoch}::${serialize(result.value)}`
        setDraft({
          baseExternalKey: nextExternalKey,
          text: nextText,
          error: null,
          warnings: result.warnings ?? [],
        })
        onApply(result.value)
        onYamlErrorChange?.(null)
      } else {
        setDraft({
          baseExternalKey: externalKey,
          text: nextText,
          error: result.error,
          warnings: [],
        })
        onYamlErrorChange?.(result.error)
      }
    },
    [parse, resetEpoch, serialize, onApply, onYamlErrorChange, externalKey]
  )

  const handleFormat = useCallback(() => {
    if (displayError) return
    setDraft({
      baseExternalKey: externalKey,
      text: externalText,
      error: null,
      warnings: activeDraft?.warnings ?? [],
    })
  }, [displayError, externalKey, externalText, activeDraft])

  const handleReset = useCallback(() => {
    setDraft({
      baseExternalKey: externalKey,
      text: externalText,
      error: null,
      warnings: [],
    })
    onYamlErrorChange?.(null)
  }, [externalKey, externalText, onYamlErrorChange])

  const clearDraft = useCallback(() => {
    setDraft(null)
    onYamlErrorChange?.(null)
  }, [onYamlErrorChange])

  return {
    mode,
    displayText,
    displayError,
    displayWarnings,
    hasDraftDiff: displayText !== externalText,
    handleModeChange,
    handleYamlChange,
    handleFormat,
    handleReset,
    clearDraft,
  }
}

export function EditorModeToggle({
  mode,
  onChange,
  hasError = false,
}: {
  mode: EditorMode
  onChange: (mode: EditorMode) => void
  hasError?: boolean
}) {
  return (
    <div
      role="group"
      aria-label="切换编辑模式"
      className="inline-flex h-7 shrink-0 items-center gap-0.5 rounded-md border bg-muted/60 p-0.5"
    >
      <button
        type="button"
        onClick={() => onChange("visual")}
        aria-pressed={mode === "visual"}
        className={cn(
          "inline-flex h-[22px] items-center gap-1 rounded-[4px] px-2 text-[11px] font-medium transition-colors",
          mode === "visual"
            ? "bg-card text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <SlidersHorizontal className="h-3 w-3" />
        可视化
      </button>
      <button
        type="button"
        onClick={() => onChange("yaml")}
        aria-pressed={mode === "yaml"}
        className={cn(
          "relative inline-flex h-[22px] items-center gap-1 rounded-[4px] px-2 text-[11px] font-medium transition-colors",
          mode === "yaml"
            ? "bg-card text-foreground shadow-sm"
            : "text-muted-foreground hover:text-foreground"
        )}
      >
        <Code2 className="h-3 w-3" />
        YAML
        {hasError && (
          <span
            aria-label="YAML 有误"
            className="h-1.5 w-1.5 rounded-full bg-destructive"
          />
        )}
      </button>
    </div>
  )
}

export function SectionYamlEditor({
  value,
  onChange,
  error,
  warnings = [],
  onFormat,
  onReset,
  canFormat = false,
  canReset = false,
  placeholder = "输入 YAML 内容…",
  hint,
  minRows = 8,
  maxHeightClass = "min-h-[200px] max-h-[420px]",
}: {
  value: string
  onChange: (nextValue: string) => void
  error?: string | null
  warnings?: string[]
  onFormat?: () => void
  onReset?: () => void
  canFormat?: boolean
  canReset?: boolean
  placeholder?: string
  hint?: string
  minRows?: number
  maxHeightClass?: string
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)

  const handleKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key !== "Tab") return
    e.preventDefault()

    const el = e.currentTarget
    const start = el.selectionStart
    const end = el.selectionEnd
    const text = el.value

    if (!e.shiftKey && start === end) {
      const nextText = `${text.slice(0, start)}  ${text.slice(end)}`
      const nextPos = start + 2
      onChange(nextText)
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.setSelectionRange(nextPos, nextPos)
        }
      })
      return
    }

    // 多行或 Shift+Tab 缩进调整
    const lineStart = text.lastIndexOf("\n", start - 1) + 1
    const lineEndIdx = text.indexOf("\n", end)
    const blockEnd = lineEndIdx === -1 ? text.length : lineEndIdx
    const block = text.slice(lineStart, blockEnd)
    const lines = block.split("\n")

    if (e.shiftKey) {
      let removedFirst = 0
      let totalRemoved = 0
      const updated = lines.map((line, index) => {
        const match = line.match(/^ {1,2}/)
        const removed = match ? match[0].length : 0
        if (index === 0) removedFirst = removed
        totalRemoved += removed
        return line.slice(removed)
      })
      if (totalRemoved === 0) return
      const nextText = `${text.slice(0, lineStart)}${updated.join("\n")}${text.slice(blockEnd)}`
      const nextStart = Math.max(lineStart, start - removedFirst)
      const nextEnd = Math.max(nextStart, end - totalRemoved)
      onChange(nextText)
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.setSelectionRange(nextStart, nextEnd)
        }
      })
    } else {
      const updated = lines.map((line) => `  ${line}`)
      const nextText = `${text.slice(0, lineStart)}${updated.join("\n")}${text.slice(blockEnd)}`
      const nextStart = start + 2
      const nextEnd = end + lines.length * 2
      onChange(nextText)
      requestAnimationFrame(() => {
        if (textareaRef.current) {
          textareaRef.current.setSelectionRange(nextStart, nextEnd)
        }
      })
    }
  }

  const lineCount = value ? value.split("\n").length : 0
  const rows = Math.max(minRows, Math.min(20, lineCount + 1))

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-[11px] text-muted-foreground">
          {hint && <span className="truncate">{hint}</span>}
          <span className="shrink-0 font-mono tabular-nums">
            {lineCount} 行
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          {onFormat && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={onFormat}
              disabled={!canFormat}
            >
              <Wand2 className="h-3 w-3" />
              格式化
            </Button>
          )}
          {onReset && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="h-7 px-2 text-[11px]"
              onClick={onReset}
              disabled={!canReset}
            >
              <RotateCcw className="h-3 w-3" />
              还原
            </Button>
          )}
        </div>
      </div>

      <textarea
        ref={textareaRef}
        rows={rows}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        placeholder={placeholder}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        className={cn(
          "w-full resize-y whitespace-pre overflow-x-auto rounded-md border bg-muted/30 p-3 font-mono text-[12px] leading-relaxed text-foreground outline-none transition-colors placeholder:text-muted-foreground/70 focus:border-primary/60 focus:ring-2 focus:ring-ring/25",
          maxHeightClass,
          error && "border-destructive focus:border-destructive focus:ring-destructive/20"
        )}
      />

      {error && (
        <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[12px] leading-relaxed text-destructive">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words">{error}</span>
        </div>
      )}

      {!error && warnings.length > 0 && (
        <div className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
          {warnings.slice(0, 3).map((warning) => (
            <div key={warning} className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
              <span className="min-w-0 flex-1 break-words">{warning}</span>
            </div>
          ))}
          {warnings.length > 3 && (
            <p className="pl-5 text-[11px] opacity-80">
              还有 {warnings.length - 3} 条提示未展开
            </p>
          )}
        </div>
      )}
    </div>
  )
}
