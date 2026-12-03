"use client"

import { useState, useMemo } from "react"
import { ChevronDown, ChevronRight, Globe, Wand2, X, AlertTriangle } from "lucide-react"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Checkbox } from "@/components/ui/checkbox"
import { Textarea } from "@/components/ui/textarea"
import {
  ENHANCED_MODES,
  applyPreset,
  parseDnsYaml,
  serializeDns,
  serializeDnsYaml,
  validateDns,
  type DnsConfig,
} from "@/lib/clash-dns"
import {
  EditorModeToggle,
  SectionYamlEditor,
  useSectionYamlSync,
  type EditorMode,
} from "./yaml-section"

function normalizeList(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return value.map((v) => String(v).trim()).filter(Boolean)
}

function findDuplicateItems(items: string[]): string[] {
  const counts = new Map<string, number>()
  for (const item of items) {
    counts.set(item, (counts.get(item) ?? 0) + 1)
  }
  const dups: string[] = []
  counts.forEach((count, key) => {
    if (count > 1) dups.push(key)
  })
  return dups
}

function DnsListTextarea({
  value,
  onChange,
  placeholder,
}: {
  value: unknown
  onChange: (list: string[]) => void
  placeholder: string
}) {
  const externalList = useMemo(() => normalizeList(value), [value])
  const externalText = useMemo(() => externalList.join("\n"), [externalList])
  const externalKey = useMemo(() => JSON.stringify(externalList), [externalList])

  // 本地草稿文本：仅当 baseExternalKey 与外部清洗结果一致时保留（允许末尾换行与编辑态空白）
  const [editing, setEditing] = useState<{ baseExternalKey: string; text: string } | null>(null)

  const displayValue =
    editing && editing.baseExternalKey === externalKey ? editing.text : externalText

  const duplicates = useMemo(() => findDuplicateItems(externalList), [externalList])

  const handleChange = (nextText: string) => {
    const cleaned = nextText
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean)
    const nextExternalKey = JSON.stringify(cleaned)
    setEditing({ baseExternalKey: nextExternalKey, text: nextText })
    onChange(cleaned)
  }

  return (
    <div className="space-y-1">
      <Textarea
        className="font-mono text-xs min-h-[76px]"
        rows={4}
        value={displayValue}
        onChange={(e) => handleChange(e.target.value)}
        onBlur={() => setEditing(null)}
        placeholder={placeholder}
      />
      {duplicates.length > 0 && (
        <p className="text-[11px] text-amber-600 dark:text-amber-400">
          存在重复项（trim 后相同）：{duplicates.join("、")}
        </p>
      )}
    </div>
  )
}

export function DnsEditor({
  dns,
  onChange,
  resetEpoch: externalResetEpoch = 0,
  onYamlErrorChange,
}: {
  dns: DnsConfig
  onChange: (dns: DnsConfig) => void
  resetEpoch?: number
  onYamlErrorChange?: (error: string | null) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [localResetEpoch, setLocalResetEpoch] = useState(0)

  const externalText = useMemo(() => serializeDnsYaml(dns), [dns])
  const yamlSync = useSectionYamlSync<DnsConfig>({
    externalText,
    resetEpoch: externalResetEpoch,
    serialize: serializeDnsYaml,
    parse: parseDnsYaml,
    onApply: onChange,
    onYamlErrorChange,
  })
  const semanticValidation = useMemo(() => validateDns(dns), [dns])

  const handleToggleMode = (nextMode: EditorMode) => {
    yamlSync.handleModeChange(nextMode)
    if (!expanded) setExpanded(true)
  }

  const textareaResetKey = `${externalResetEpoch}-${localResetEpoch}`

  const set = (key: string, value: unknown) => onChange({ ...dns, [key]: value })

  const rawFallbackFilter = dns["fallback-filter"]
  const fallbackFilter = (
    rawFallbackFilter && typeof rawFallbackFilter === "object" && !Array.isArray(rawFallbackFilter)
      ? rawFallbackFilter
      : {}
  ) as Record<string, unknown>

  const setFallbackFilter = (patch: Record<string, unknown>) =>
    set("fallback-filter", { ...fallbackFilter, ...patch })

  const serialized = serializeDns(dns)
  const configured = Object.keys(serialized).length > 0
  const enhancedMode = typeof dns["enhanced-mode"] === "string" ? dns["enhanced-mode"] : ""
  const isUnknownEnhancedMode =
    enhancedMode !== "" && !(ENHANCED_MODES as readonly string[]).includes(enhancedMode)
  const extraModes = isUnknownEnhancedMode ? [enhancedMode] : []

  // 未列入一等字段的子键（fake-ip-filter / nameserver-policy / listen / fallback-filter.* 等）原样保留，不在此展示
  const topLevelPassthroughKeys = Object.keys(serialized).filter(
    (k) =>
      ![
        "enable",
        "ipv6",
        "use-hosts",
        "default-nameserver",
        "nameserver",
        "fallback",
        "fallback-filter",
        "enhanced-mode",
        "fake-ip-range",
      ].includes(k),
  )
  const serializedFallbackFilter = serialized["fallback-filter"]
  const fallbackFilterPassthroughKeys =
    serializedFallbackFilter &&
    typeof serializedFallbackFilter === "object" &&
    !Array.isArray(serializedFallbackFilter)
      ? Object.keys(serializedFallbackFilter as Record<string, unknown>)
          .filter((k) => k !== "geoip" && k !== "ipcidr")
          .map((k) => `fallback-filter.${k}`)
      : []
  const passthroughKeys = [...topLevelPassthroughKeys, ...fallbackFilterPassthroughKeys]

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
          <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          <span className="text-[13px] font-semibold text-foreground">DNS</span>
          <Badge variant={!configured ? "secondary" : serialized.enable === true ? "success" : "outline"}>
            {!configured ? "未配置" : serialized.enable === true ? "已启用" : "未启用"}
          </Badge>
          <span className="ml-auto hidden truncate text-[11px] text-muted-foreground sm:inline">
            增强模式、Fake-IP 与回退策略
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
              warnings={semanticValidation.ok ? [] : semanticValidation.errors}
              onFormat={yamlSync.handleFormat}
              onReset={yamlSync.handleReset}
              canFormat={!yamlSync.displayError && yamlSync.hasDraftDiff}
              canReset={Boolean(yamlSync.displayError) || yamlSync.hasDraftDiff}
              hint="支持全部 dns 子键（fake-ip-filter、nameserver-policy、listen 等），可直接粘贴带 dns: 的 YAML"
              placeholder={
                "enable: true\nenhanced-mode: fake-ip\nnameserver:\n  - https://doh.pub/dns-query"
              }
            />
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
                <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <Checkbox checked={dns.enable === true} onCheckedChange={(checked) => set("enable", checked === true)} />
                  enable
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <Checkbox checked={dns.ipv6 === true} onCheckedChange={(checked) => set("ipv6", checked === true)} />
                  ipv6
                </label>
                <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                  <Checkbox
                    checked={dns["use-hosts"] === true}
                    onCheckedChange={(checked) => set("use-hosts", checked === true)}
                  />
                  use-hosts
                </label>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">enhanced-mode</Label>
                  <select
                    className="flex h-8 w-full rounded-md border border-input bg-card px-2 font-mono text-[11px] text-foreground shadow-sm transition-colors hover:border-foreground/20 focus:border-primary/60 focus:outline-none focus:ring-2 focus:ring-ring/25"
                    value={enhancedMode}
                    onChange={(e) => set("enhanced-mode", e.target.value)}
                  >
                    <option value="" className="bg-background text-foreground">
                      未设置
                    </option>
                    {[...ENHANCED_MODES, ...extraModes].map((m) => (
                      <option key={m} value={m} className="bg-background text-foreground">
                        {m}
                      </option>
                    ))}
                  </select>
                  {isUnknownEnhancedMode && (
                    <p className="flex items-start gap-1 text-[11px] leading-relaxed text-destructive">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 mt-0.5" />
                      <span>
                        当前值「{enhancedMode}」不在后端校验白名单（{ENHANCED_MODES.join(" / ")}）内，保存时将被拦截，请改选支持的值或清空。
                      </span>
                    </p>
                  )}
                </div>
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">fake-ip-range</Label>
                  <Input
                    className="font-mono text-xs"
                    value={typeof dns["fake-ip-range"] === "string" ? dns["fake-ip-range"] : ""}
                    onChange={(e) => set("fake-ip-range", e.target.value)}
                    placeholder="198.18.0.1/16"
                  />
                </div>
              </div>

              <div className="grid gap-2 md:grid-cols-3">
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">default-nameserver</Label>
                  <DnsListTextarea
                    key={`default-nameserver-${textareaResetKey}`}
                    value={dns["default-nameserver"]}
                    onChange={(list) => set("default-nameserver", list)}
                    placeholder={"223.5.5.5\n119.29.29.29"}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">nameserver</Label>
                  <DnsListTextarea
                    key={`nameserver-${textareaResetKey}`}
                    value={dns.nameserver}
                    onChange={(list) => set("nameserver", list)}
                    placeholder={"https://doh.pub/dns-query\nhttps://dns.alidns.com/dns-query"}
                  />
                </div>
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">fallback</Label>
                  <DnsListTextarea
                    key={`fallback-${textareaResetKey}`}
                    value={dns.fallback}
                    onChange={(list) => set("fallback", list)}
                    placeholder={"https://dns.cloudflare.com/dns-query\nhttps://dns.google/dns-query\ntls://8.8.4.4:853"}
                  />
                </div>
              </div>

              <div className="rounded-lg border p-2 space-y-2">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <span className="text-xs font-medium text-muted-foreground">fallback-filter</span>
                  <label className="flex cursor-pointer items-center gap-1.5 font-mono text-[11px] text-muted-foreground">
                    <Checkbox
                      checked={fallbackFilter.geoip === true}
                      onCheckedChange={(checked) => setFallbackFilter({ geoip: checked === true })}
                    />
                    geoip
                  </label>
                </div>
                <div className="space-y-1">
                  <Label className="font-mono text-[11px] text-muted-foreground">ipcidr（每行一条）</Label>
                  <DnsListTextarea
                    key={`ipcidr-${textareaResetKey}`}
                    value={fallbackFilter.ipcidr}
                    onChange={(list) => setFallbackFilter({ ipcidr: list })}
                    placeholder={"240.0.0.0/4\n0.0.0.0/32"}
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <p className="min-w-0 flex-1">
                  列表均按「每行一条」填写。其他 dns 子键（fake-ip-filter、nameserver-policy、listen 等）保留原值。
                  {passthroughKeys.length > 0 && ` 当前保留：${passthroughKeys.join("、")}`}
                </p>
                <button
                  type="button"
                  onClick={() => handleToggleMode("yaml")}
                  className="shrink-0 font-medium text-primary hover:underline"
                >
                  切换至 YAML 编辑全部子键
                </button>
              </div>
            </>
          )}

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                yamlSync.clearDraft()
                setLocalResetEpoch((n) => n + 1)
                onChange(applyPreset(dns))
              }}
            >
              <Wand2 className="h-3.5 w-3.5" />
              填入推荐配置
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-destructive"
              onClick={() => {
                yamlSync.clearDraft()
                setLocalResetEpoch((n) => n + 1)
                onChange({})
              }}
              disabled={!configured && !yamlSync.displayError}
            >
              <X className="h-3.5 w-3.5" />
              清空
            </Button>
          </div>
        </CardContent>
      )}
    </Card>
  )
}
