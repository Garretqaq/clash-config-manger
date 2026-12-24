"use client"

import { useMemo, useState } from "react"
import { ChevronDown, ChevronRight, Code } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { showToast } from "@/components/ui/toast"
import {
  EditorModeToggle,
  SectionYamlEditor,
  useSectionYamlSync,
} from "@/components/config/yaml-section"
import {
  CORE_NODE_KEYS,
  EMPTY_NODE_YAML_DRAFT,
  NODE_TYPES,
  formatNodeParamValue,
  getNodeTypeParams,
  getPassthroughConfigKeys,
  parseNodeParamInput,
  parseNodeYaml,
  serializeNodeYaml,
  validateNodeDraft,
  type NodeParamValueType,
  type NodeYamlDraft,
} from "@/lib/clash-node-yaml"
import type { Group, ProxyNode } from "@/lib/types"
import { cn } from "@/lib/utils"

// Radix Select 不允许空字符串作为 value，用哨兵值表示"不分配分组"
const NO_GROUP_VALUE = "__no_group__"

const NODE_YAML_PLACEHOLDER = `- name: jp-anytls
  type: anytls
  server: jp.example.com
  port: 443
  password: your-password
  sni: www.bing.com
  skip-cert-verify: true`

export interface NodeEditorSubmitPayload {
  id?: string
  name: string
  type: string
  server: string
  port: number
  groupId: string | null
  config: Record<string, unknown>
}

interface NodeEditorDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  mode: "create" | "edit"
  node?: ProxyNode | null
  groups: Group[]
  onSubmit: (payload: NodeEditorSubmitPayload) => Promise<void>
}

function buildInitialDraft(mode: "create" | "edit", node?: ProxyNode | null): NodeYamlDraft {
  if (mode === "edit" && node) {
    const cleanConfig: Record<string, unknown> = {}
    if (node.config && typeof node.config === "object" && !Array.isArray(node.config)) {
      for (const [key, value] of Object.entries(node.config)) {
        if (!CORE_NODE_KEYS.has(key) && value !== undefined && value !== null) {
          cleanConfig[key] = value
        }
      }
    }
    return {
      name: node.name,
      type: node.type,
      server: node.server,
      port: node.port > 0 ? String(node.port) : "",
      config: cleanConfig,
    }
  }
  return { ...EMPTY_NODE_YAML_DRAFT, config: {} }
}

/**
 * 逗号分隔数组输入框：保留本地输入草稿，避免用户输入 ", " 时光标跳动或分隔符被立即吞掉
 */
function StringArrayInput({
  id,
  placeholder,
  value,
  onChange,
}: {
  id: string
  placeholder?: string
  value: unknown
  onChange: (raw: string) => void
}) {
  const externalText = useMemo(() => formatNodeParamValue(value), [value])
  const [editing, setEditing] = useState<{ baseExternal: string; text: string } | null>(null)
  const displayValue =
    editing && editing.baseExternal === externalText ? editing.text : externalText

  return (
    <Input
      id={id}
      placeholder={placeholder}
      value={displayValue}
      onChange={(e) => {
        const nextText = e.target.value
        const nextParsed = parseNodeParamInput(nextText, "string-array", value)
        const nextExternal = formatNodeParamValue(nextParsed)
        setEditing({ baseExternal: nextExternal, text: nextText })
        onChange(nextText)
      }}
      onBlur={() => setEditing(null)}
    />
  )
}

function NodeEditorDialogBody({
  mode,
  node,
  groups,
  onOpenChange,
  onSubmit,
}: Omit<NodeEditorDialogProps, "open">) {
  const [draft, setDraft] = useState<NodeYamlDraft>(() => buildInitialDraft(mode, node))
  const [groupId, setGroupId] = useState<string>(() => (mode === "edit" ? node?.groupId || "" : ""))
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const externalText = useMemo(() => serializeNodeYaml(draft), [draft])
  const yamlSync = useSectionYamlSync<NodeYamlDraft>({
    externalText,
    serialize: serializeNodeYaml,
    parse: parseNodeYaml,
    onApply: setDraft,
  })

  const typeOptions = useMemo(() => {
    if (!draft.type || NODE_TYPES.some((item) => item.value === draft.type)) {
      return NODE_TYPES
    }
    return [...NODE_TYPES, { value: draft.type, label: draft.type }]
  }, [draft.type])

  const advancedParams = useMemo(() => getNodeTypeParams(draft.type), [draft.type])
  const passthroughKeys = useMemo(
    () => getPassthroughConfigKeys(draft.type, draft.config),
    [draft.type, draft.config]
  )

  const idPrefix = mode === "edit" ? "edit-node" : "node"
  const paramIdPrefix = mode === "edit" ? "edit-param" : "param"

  const updateConfigParam = (
    key: string,
    raw: string,
    valueType: NodeParamValueType | undefined
  ) => {
    setDraft((prev) => {
      const parsed = parseNodeParamInput(raw, valueType, prev.config[key])
      const nextConfig = { ...prev.config }
      if (parsed === undefined) {
        delete nextConfig[key]
      } else {
        nextConfig[key] = parsed
      }
      return { ...prev, config: nextConfig }
    })
  }

  const handleSave = async () => {
    if (submitting) return

    if (yamlSync.displayError) {
      showToast({
        title: "YAML 格式错误",
        description: yamlSync.displayError,
        variant: "destructive",
      })
      return
    }

    const validation = validateNodeDraft(draft)
    if (!validation.ok) {
      showToast({
        title: validation.title,
        description: validation.description,
        variant: "destructive",
      })
      return
    }

    setSubmitting(true)
    try {
      await onSubmit({
        ...(mode === "edit" && node ? { id: node.id } : {}),
        ...validation.normalized,
        groupId: groupId || null,
      })
    } finally {
      setSubmitting(false)
    }
  }

  const groupSelector = (
    <div className="space-y-1.5">
      <Label htmlFor={`${idPrefix}-group`}>分配到分组（可选）</Label>
      <Select
        value={groupId || NO_GROUP_VALUE}
        onValueChange={(value) => setGroupId(value === NO_GROUP_VALUE ? "" : value)}
      >
        <SelectTrigger id={`${idPrefix}-group`}>
          <SelectValue placeholder="节点池（不分配）" />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={NO_GROUP_VALUE}>节点池（不分配）</SelectItem>
          {groups.map((group) => (
            <SelectItem key={group.id} value={group.id}>
              {group.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {yamlSync.mode === "yaml" && (
        <p className="text-[11px] text-muted-foreground">
          分组归属为平台属性，不包含在节点 YAML 中
        </p>
      )}
    </div>
  )

  return (
    <>
      <DialogHeader className="flex-row items-center justify-between gap-3 space-y-0">
        <DialogTitle>{mode === "edit" ? "编辑节点" : "添加节点"}</DialogTitle>
        <EditorModeToggle
          mode={yamlSync.mode}
          onChange={yamlSync.handleModeChange}
          hasError={Boolean(yamlSync.displayError)}
        />
      </DialogHeader>

      {yamlSync.mode === "yaml" ? (
        <div className="grid gap-4 py-1">
          <SectionYamlEditor
            value={yamlSync.displayText}
            onChange={yamlSync.handleYamlChange}
            error={yamlSync.displayError}
            warnings={yamlSync.displayWarnings}
            onFormat={yamlSync.handleFormat}
            onReset={yamlSync.handleReset}
            canFormat={!yamlSync.displayError && yamlSync.hasDraftDiff}
            canReset={Boolean(yamlSync.displayError) || yamlSync.hasDraftDiff}
            hint="支持单个 Clash 节点 YAML（映射对象、单项数组或 proxies: 包装），完整保留所有高级与嵌套字段"
            placeholder={NODE_YAML_PLACEHOLDER}
            minRows={10}
            maxHeightClass="min-h-[240px] max-h-[420px]"
          />
          {groupSelector}
        </div>
      ) : (
        <div className="grid gap-4 py-1">
          {/* 基本信息 */}
          <div className="space-y-2.5">
            <p className="text-label">基本信息</p>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-name`}>节点名称</Label>
              <Input
                id={`${idPrefix}-name`}
                placeholder="例如: 日本东京节点"
                value={draft.name}
                onChange={(e) => setDraft((prev) => ({ ...prev, name: e.target.value }))}
              />
            </div>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
              <div className={cn("space-y-1.5", draft.type === "tailscale" && "col-span-full")}>
                <Label htmlFor={`${idPrefix}-type`}>类型</Label>
                <Select
                  value={draft.type}
                  onValueChange={(value) => {
                    setDraft((prev) => ({
                      ...prev,
                      type: value,
                      // 切换协议时清空原协议专有字段
                      config: value === prev.type ? prev.config : {},
                      ...(value === "tailscale" && prev.type !== "tailscale"
                        ? { server: "", port: "" }
                        : {}),
                    }))
                  }}
                >
                  <SelectTrigger id={`${idPrefix}-type`}>
                    <SelectValue placeholder="选择类型" />
                  </SelectTrigger>
                  <SelectContent>
                    {typeOptions.map((type) => (
                      <SelectItem key={type.value} value={type.value}>
                        {type.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              {draft.type !== "tailscale" && (
                <>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${idPrefix}-server`}>服务器</Label>
                    <Input
                      id={`${idPrefix}-server`}
                      placeholder="jp.example.com"
                      value={draft.server}
                      onChange={(e) => setDraft((prev) => ({ ...prev, server: e.target.value }))}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor={`${idPrefix}-port`}>端口</Label>
                    <Input
                      id={`${idPrefix}-port`}
                      placeholder="443"
                      value={draft.port}
                      onChange={(e) => setDraft((prev) => ({ ...prev, port: e.target.value }))}
                    />
                  </div>
                </>
              )}
            </div>
            {groupSelector}
          </div>

          {/* 高级配置 */}
          <div className="border-t pt-3">
            <Button
              type="button"
              variant="ghost"
              className="h-8 w-full justify-between px-2 text-[13px]"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
            >
              <span className="flex items-center gap-1.5">
                <Code className="h-3.5 w-3.5" />
                高级配置
              </span>
              {showAdvanced ? (
                <ChevronDown className="h-3.5 w-3.5" />
              ) : (
                <ChevronRight className="h-3.5 w-3.5" />
              )}
            </Button>

            {showAdvanced && (
              <div className="mt-2 space-y-2.5 rounded-md border bg-muted/30 p-3">
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  {advancedParams.length > 0
                    ? "根据节点类型显示对应配置项，留空则不生成该字段"
                    : "当前协议暂无预置可视化字段，请切换至右上角 YAML 模式查看与编辑"}
                </p>
                {advancedParams.length > 0 && (
                  <div className="grid grid-cols-2 gap-3">
                    {advancedParams.map((param) => {
                      const inputId = `${paramIdPrefix}-${param.key}`
                      const fieldValue = draft.config[param.key]
                      return (
                        <div key={param.key} className="space-y-1">
                          <Label htmlFor={inputId} className="text-xs">
                            {param.label}
                          </Label>
                          {param.valueType === "string-array" ? (
                            <StringArrayInput
                              id={inputId}
                              placeholder={param.placeholder || param.label}
                              value={fieldValue}
                              onChange={(raw) =>
                                updateConfigParam(param.key, raw, param.valueType)
                              }
                            />
                          ) : (
                            <Input
                              id={inputId}
                              placeholder={param.placeholder || param.label}
                              value={formatNodeParamValue(fieldValue)}
                              onChange={(e) =>
                                updateConfigParam(param.key, e.target.value, param.valueType)
                              }
                            />
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
                {passthroughKeys.length > 0 && (
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    已保留 {passthroughKeys.length} 项高级/嵌套字段（{passthroughKeys.join("、")}），可切换至 YAML 模式查看与编辑
                  </p>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>
          取消
        </Button>
        <Button onClick={handleSave} disabled={submitting || Boolean(yamlSync.displayError)}>
          {mode === "edit"
            ? submitting
              ? "保存中…"
              : "保存更改"
            : submitting
              ? "添加中…"
              : "添加节点"}
        </Button>
      </DialogFooter>
    </>
  )
}

export function NodeEditorDialog({
  open,
  onOpenChange,
  mode,
  node,
  groups,
  onSubmit,
}: NodeEditorDialogProps) {
  const [session, setSession] = useState({ prevOpen: false, count: 0 })
  if (open !== session.prevOpen) {
    setSession({
      prevOpen: open,
      count: open ? session.count + 1 : session.count,
    })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-2xl">
        <NodeEditorDialogBody
          key={`${mode}-${node?.id ?? "new"}-${session.count}`}
          mode={mode}
          node={node}
          groups={groups}
          onOpenChange={onOpenChange}
          onSubmit={onSubmit}
        />
      </DialogContent>
    </Dialog>
  )
}
