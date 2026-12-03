"use client"

import { useState, useMemo } from "react"
import { ChevronDown, ChevronRight, Settings2, AlertTriangle } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import {
  GENERAL_FIRST_CLASS_KEYS,
  GENERAL_LOG_LEVELS,
  GENERAL_MODES,
  parseGeneralYaml,
  serializeGeneral,
  serializeGeneralYaml,
  validateGeneral,
  type GeneralConfig,
} from "@/lib/clash-general"
import {
  EditorModeToggle,
  SectionYamlEditor,
  useSectionYamlSync,
  type EditorMode,
} from "./yaml-section"

const FIRST_CLASS_KEY_SET = new Set<string>(GENERAL_FIRST_CLASS_KEYS)

export function GeneralEditor({
  general,
  onChange,
  resetEpoch = 0,
  onYamlErrorChange,
}: {
  general: GeneralConfig
  onChange: (general: GeneralConfig) => void
  resetEpoch?: number
  onYamlErrorChange?: (error: string | null) => void
}) {
  const [expanded, setExpanded] = useState(false)

  const serialized = useMemo(() => serializeGeneral(general), [general])
  const externalText = useMemo(() => serializeGeneralYaml(general), [general])
  const validation = useMemo(() => validateGeneral(general), [general])

  const yamlSync = useSectionYamlSync<GeneralConfig>({
    externalText,
    resetEpoch,
    serialize: serializeGeneralYaml,
    parse: parseGeneralYaml,
    onApply: onChange,
    onYamlErrorChange,
  })

  const setField = (key: string, value: unknown) => {
    const next: GeneralConfig = { ...general }
    if (value === undefined || value === null || value === "") {
      delete next[key]
    } else {
      next[key] = value
    }
    onChange(next)
  }

  const handleToggleMode = (nextMode: EditorMode) => {
    yamlSync.handleModeChange(nextMode)
    if (!expanded) setExpanded(true)
  }

  const mixedPortValue =
    general["mixed-port"] !== undefined && general["mixed-port"] !== null
      ? String(general["mixed-port"])
      : ""

  const modeValue = typeof general.mode === "string" ? general.mode : ""
  const isUnknownMode =
    modeValue !== "" && !(GENERAL_MODES as readonly string[]).includes(modeValue)
  const extraModes = isUnknownMode ? [modeValue] : []

  const logLevelValue = typeof general["log-level"] === "string" ? general["log-level"] : ""
  const isUnknownLogLevel =
    logLevelValue !== "" && !(GENERAL_LOG_LEVELS as readonly string[]).includes(logLevelValue)
  const extraLogLevels = isUnknownLogLevel ? [logLevelValue] : []

  const passthroughKeys = useMemo(
    () => Object.keys(serialized).filter((k) => !FIRST_CLASS_KEY_SET.has(k)),
    [serialized]
  )

  const summaryBadge = useMemo(() => {
    const parts: string[] = []
    if (typeof serialized.mode === "string" && serialized.mode) {
      parts.push(serialized.mode)
    }
    if (serialized["mixed-port"] !== undefined) {
      parts.push(String(serialized["mixed-port"]))
    }
    if (parts.length > 0) return parts.join(" · ")
    const count = Object.keys(serialized).length
    return count > 0 ? `${count} 项` : "未配置"
  }, [serialized])

  const configuredCount = Object.keys(serialized).length

  return (
    <Card>
      <div className="flex w-full items-center gap-2 px-4 py-3">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-2 text-left"
        >
          {expanded ? (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          ) : (
            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          <Settings2 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="text-[13px] font-semibold text-foreground">基础配置</span>
          <Badge variant={configuredCount > 0 ? "mono" : "secondary"}>{summaryBadge}</Badge>
          <span className="ml-auto hidden truncate text-[11px] text-muted-foreground sm:inline">
            端口、运行模式、控制面板与顶层参数
          </span>
        </button>
        <EditorModeToggle
          mode={yamlSync.mode}
          onChange={handleToggleMode}
          hasError={Boolean(yamlSync.displayError)}
        />
      </div>

      {expanded && (
        <CardContent className="space-y-3 px-4 pb-4">
          {yamlSync.mode === "yaml" ? (
            <SectionYamlEditor
              value={yamlSync.displayText}
              onChange={yamlSync.handleYamlChange}
              error={yamlSync.displayError}
              warnings={validation.ok ? [] : validation.errors}
              onFormat={yamlSync.handleFormat}
              onReset={yamlSync.handleReset}
              canFormat={!yamlSync.displayError && yamlSync.hasDraftDiff}
              canReset={Boolean(yamlSync.displayError) || yamlSync.hasDraftDiff}
              hint="支持所有 Clash/Mihomo 顶层键（如 tun、sniffer、hosts）"
              placeholder={"mixed-port: 7890\nallow-lan: true\nmode: rule\nlog-level: info"}
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <Checkbox
                    checked={general["allow-lan"] === true}
                    onCheckedChange={(checked) => setField("allow-lan", checked === true)}
                  />
                  allow-lan
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <Checkbox
                    checked={general.ipv6 === true}
                    onCheckedChange={(checked) => setField("ipv6", checked === true)}
                  />
                  ipv6
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <Checkbox
                    checked={general["unified-delay"] === true}
                    onCheckedChange={(checked) => setField("unified-delay", checked === true)}
                  />
                  unified-delay
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <Checkbox
                    checked={general["tcp-concurrent"] === true}
                    onCheckedChange={(checked) => setField("tcp-concurrent", checked === true)}
                  />
                  tcp-concurrent
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">mixed-port</Label>
                  <Input
                    className="font-mono text-xs"
                    inputMode="numeric"
                    value={mixedPortValue}
                    onChange={(e) => {
                      const raw = e.target.value
                      if (raw.trim() === "") {
                        setField("mixed-port", undefined)
                      } else if (/^\d+$/.test(raw.trim())) {
                        setField("mixed-port", Number(raw.trim()))
                      } else {
                        setField("mixed-port", raw)
                      }
                    }}
                    placeholder="7890"
                  />
                </div>

                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">mode</Label>
                  <select
                    className="flex h-8 w-full rounded-md border border-input bg-card px-2 font-mono text-[11px] text-foreground shadow-sm transition-colors hover:border-foreground/20 focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-ring/25"
                    value={modeValue}
                    onChange={(e) => setField("mode", e.target.value)}
                  >
                    <option value="" className="bg-background text-foreground">
                      未设置
                    </option>
                    {[...GENERAL_MODES, ...extraModes].map((m) => (
                      <option key={m} value={m} className="bg-background text-foreground">
                        {m}
                      </option>
                    ))}
                  </select>
                  {isUnknownMode && (
                    <p className="flex items-start gap-1 text-[11px] leading-relaxed text-destructive">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        当前值「{modeValue}」不在允许范围（{GENERAL_MODES.join(" / ")}）内
                      </span>
                    </p>
                  )}
                </div>

                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">log-level</Label>
                  <select
                    className="flex h-8 w-full rounded-md border border-input bg-card px-2 font-mono text-[11px] text-foreground shadow-sm transition-colors hover:border-foreground/20 focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-ring/25"
                    value={logLevelValue}
                    onChange={(e) => setField("log-level", e.target.value)}
                  >
                    <option value="" className="bg-background text-foreground">
                      未设置
                    </option>
                    {[...GENERAL_LOG_LEVELS, ...extraLogLevels].map((lvl) => (
                      <option key={lvl} value={lvl} className="bg-background text-foreground">
                        {lvl}
                      </option>
                    ))}
                  </select>
                  {isUnknownLogLevel && (
                    <p className="flex items-start gap-1 text-[11px] leading-relaxed text-destructive">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>
                        当前值「{logLevelValue}」不在允许范围（{GENERAL_LOG_LEVELS.join(" / ")}）内
                      </span>
                    </p>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">bind-address</Label>
                  <Input
                    className="font-mono text-xs"
                    value={typeof general["bind-address"] === "string" ? general["bind-address"] : ""}
                    onChange={(e) => setField("bind-address", e.target.value)}
                    placeholder="*"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">
                    external-controller
                  </Label>
                  <Input
                    className="font-mono text-xs"
                    value={
                      typeof general["external-controller"] === "string"
                        ? general["external-controller"]
                        : ""
                    }
                    onChange={(e) => setField("external-controller", e.target.value)}
                    placeholder="127.0.0.1:9090"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">secret</Label>
                  <Input
                    className="font-mono text-xs"
                    value={typeof general.secret === "string" ? general.secret : ""}
                    onChange={(e) => setField("secret", e.target.value)}
                    placeholder="可选 API 密钥"
                  />
                </div>
              </div>

              {!validation.ok && (
                <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[12px] text-destructive">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{validation.errors[0]}</span>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <p className="min-w-0 flex-1">
                  其他顶层键（如 tun、sniffer、hosts、geodata-mode 等）已原样保留。
                  {passthroughKeys.length > 0 && ` 当前包含：${passthroughKeys.join("、")}`}
                </p>
                <button
                  type="button"
                  onClick={() => handleToggleMode("yaml")}
                  className="shrink-0 font-medium text-primary hover:underline"
                >
                  切换至 YAML 编辑全部顶层键
                </button>
              </div>
            </>
          )}
        </CardContent>
      )}
    </Card>
  )
}
