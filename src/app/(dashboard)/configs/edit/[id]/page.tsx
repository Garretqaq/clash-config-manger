"use client"

import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { useRouter, useParams } from "next/navigation"
import {
  DndContext,
  DragOverlay,
  DragStartEvent,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { ScrollArea } from "@/components/ui/scroll-area"
import { ResizablePanel } from "@/components/ui/resizable-panel"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import {
  Save,
  Server,
  Folder,
  Plus,
  Loader2,
  ArrowLeft,
  AlertCircle,
} from "lucide-react"
import { ClashGenerator } from "@/lib/clash-generator"
import { parseRules, serializeRules, type RuleItem } from "@/lib/clash-rules"
import {
  parseRuleProviders,
  serializeRuleProviders,
  validateRuleProviders,
  type RuleProviderItem,
} from "@/lib/clash-rule-providers"
import { RulesEditor } from "@/components/config/rules-editor"
import { RuleProvidersEditor } from "@/components/config/rule-providers-editor"
import { DnsEditor } from "@/components/config/dns-editor"
import { parseDns, serializeDns, validateDns, type DnsConfig } from "@/lib/clash-dns"
import { showToast } from "@/components/ui/toast"
import { showConfirm } from "@/components/ui/confirm-dialog"
import type { ProxyNode, Template, Group, Config, NodeMappingItem, NodeMappingValue } from "@/lib/types"
import { DroppableNodePool, DraggableGroupCard } from "@/components/config/shared-components"
import {
  RESERVED_GROUP_NAMES,
  extractGroupNames,
  buildPreviewNodes,
  createHandleDragEnd,
  createHandleRemoveNode,
  createHandleRemoveGroup,
  createHandleRemoveNestedGroup,
  separateNestedGroupsAndNodes,
  convertToSaveFormat,
  generateNodeMappingNames,
} from "@/components/config/shared-utils"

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

function buildEditorSnapshot(
  name: string,
  nodeMapping: Record<string, NodeMappingValue[]>,
  rules: RuleItem[],
  ruleProviders: RuleProviderItem[],
  dns: DnsConfig
): string {
  return JSON.stringify({
    name: name.trim(),
    nodeMapping: convertToSaveFormat(nodeMapping),
    rules,
    ruleProviders,
    dns,
  })
}

export default function EditConfigPage() {
  const router = useRouter()
  const params = useParams()
  const configId = typeof params?.id === "string" ? params.id : Array.isArray(params?.id) ? params.id[0] : ""

  const [nodes, setNodes] = useState<ProxyNode[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<{ message: string; isNotFound?: boolean } | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  const [configData, setConfigData] = useState<Config | null>(null)
  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null)
  const [nodeMapping, setNodeMapping] = useState<Record<string, NodeMappingValue[]>>({})
  const [configName, setConfigName] = useState("")
  const [rules, setRules] = useState<RuleItem[]>([])
  const [ruleProviders, setRuleProviders] = useState<RuleProviderItem[]>([])
  const [dns, setDns] = useState<DnsConfig>({})
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null)

  const [activeNode, setActiveNode] = useState<ProxyNode | null>(null)
  const [activeGroupName, setActiveGroupName] = useState<string | null>(null)

  const [isSaveOpen, setIsSaveOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isAddGroupOpen, setIsAddGroupOpen] = useState(false)
  const [newGroupName, setNewGroupName] = useState("")
  const [nodePoolWidth, setNodePoolWidth] = useState(320)

  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!configId) {
      Promise.resolve().then(() => {
        setLoadError({ message: "缺少配置 ID", isNotFound: true })
        setLoading(false)
      })
      return
    }

    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const loadAll = async () => {
      try {
        const [configRes, nodesRes, templatesRes, groupsRes] = await Promise.all([
          fetch(`/api/configs?id=${encodeURIComponent(configId)}`, { signal: controller.signal }),
          fetch("/api/nodes", { signal: controller.signal }),
          fetch("/api/templates", { signal: controller.signal }),
          fetch("/api/groups", { signal: controller.signal }),
        ])

        if (configRes.status === 404) {
          setLoadError({ message: "配置不存在或已被删除", isNotFound: true })
          return
        }
        if (!configRes.ok) {
          const msg = await readErrorMessage(configRes, `加载配置失败 (${configRes.status})`)
          setLoadError({ message: msg })
          return
        }
        if (!nodesRes.ok || !templatesRes.ok || !groupsRes.ok) {
          const failedRes = !nodesRes.ok ? nodesRes : !templatesRes.ok ? templatesRes : groupsRes
          const msg = await readErrorMessage(failedRes, `加载基础数据失败 (${failedRes.status})`)
          setLoadError({ message: msg })
          return
        }

        const [config, allNodes, templatesData, groupsData] = (await Promise.all([
          configRes.json(),
          nodesRes.json(),
          templatesRes.json(),
          groupsRes.json(),
        ])) as [Config, ProxyNode[], Template[], Group[]]

        if (controller.signal.aborted) return

        const safeNodes = Array.isArray(allNodes) ? allNodes : []
        const safeTemplates = Array.isArray(templatesData) ? templatesData : []
        const safeGroups = Array.isArray(groupsData) ? groupsData : []

        const parsedRules = parseRules(config.content)
        const parsedProviders = parseRuleProviders(config.content)
        const parsedDns = parseDns(config.content)
        const groupNames = extractGroupNames(config.content)
        const groupNameSet = new Set(groupNames)
        const nodeMap = new Map(safeNodes.map((n) => [n.id, n]))
        const rawMapping: Record<string, NodeMappingItem[]> =
          config.nodeMapping && typeof config.nodeMapping === "object" ? config.nodeMapping : {}

        let missingNodeCount = 0
        let missingGroupRefCount = 0

        const mapping: Record<string, NodeMappingValue[]> = {}
        groupNames.forEach((name) => {
          const rawItems = rawMapping[name]
          if (Array.isArray(rawItems)) {
            const validItems: NodeMappingValue[] = []
            for (const item of rawItems) {
              if (typeof item === "object" && item !== null && item.type === "group") {
                if (groupNameSet.has(item.name)) {
                  validItems.push({ type: "group", name: item.name })
                } else {
                  missingGroupRefCount += 1
                }
              } else if (typeof item === "string") {
                const node = nodeMap.get(item)
                if (node) {
                  validItems.push(node)
                } else {
                  missingNodeCount += 1
                }
              }
            }
            mapping[name] = validItems
          } else {
            mapping[name] = []
          }
        })

        const template = safeTemplates.find((t) => t.id === config.templateId) ?? null

        setLoadError(null)
        setNodes(safeNodes)
        setGroups(safeGroups)
        setConfigData(config)
        setSelectedTemplate(template)
        setRules(parsedRules)
        setRuleProviders(parsedProviders)
        setDns(parsedDns)
        setConfigName(config.name)
        setNodeMapping(mapping)
        setSavedSnapshot(
          buildEditorSnapshot(config.name, mapping, parsedRules, parsedProviders, parsedDns)
        )

        if (missingNodeCount > 0 || missingGroupRefCount > 0) {
          const hints: string[] = []
          if (missingNodeCount > 0) hints.push(`${missingNodeCount} 个已删除节点`)
          if (missingGroupRefCount > 0) hints.push(`${missingGroupRefCount} 个已移除嵌套分组`)
          showToast({
            title: "部分历史引用已失效",
            description: `已自动过滤 ${hints.join("、")}`,
          })
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return
        console.error("加载配置失败:", error)
        setLoadError({ message: "网络错误，无法加载配置数据" })
      } finally {
        if (abortRef.current === controller) {
          setLoading(false)
        }
      }
    }

    loadAll()

    return () => {
      controller.abort()
    }
  }, [configId, reloadTick])

  const handleRetry = () => {
    setLoadError(null)
    setLoading(true)
    setReloadTick((t) => t + 1)
  }

  // Dirty 状态追踪与离开未保存确认
  const isDirty = useMemo(() => {
    if (!savedSnapshot || !configData) return false
    return (
      buildEditorSnapshot(configName, nodeMapping, rules, ruleProviders, dns) !== savedSnapshot
    )
  }, [savedSnapshot, configData, configName, nodeMapping, rules, ruleProviders, dns])

  useEffect(() => {
    if (!isDirty) return
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ""
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => window.removeEventListener("beforeunload", handleBeforeUnload)
  }, [isDirty])

  // 实时预览（按 node.id 去重 + try/catch 保护）
  const { previewContent, previewError } = useMemo(() => {
    const templateContent = configData?.content || selectedTemplate?.content
    if (!templateContent) {
      return { previewContent: "", previewError: null as string | null }
    }
    try {
      const allSelectedNodes = buildPreviewNodes(nodeMapping)
      const proxyConfigs = ClashGenerator.generateProxies(allSelectedNodes)
      const nodeMappingNames = generateNodeMappingNames(nodeMapping)
      const preview = ClashGenerator.generate({
        template: templateContent,
        proxies: proxyConfigs,
        nodeMapping: nodeMappingNames,
        removeUnusedGroups: true,
        rules: serializeRules(rules),
        ruleProviders: serializeRuleProviders(ruleProviders),
        dns: serializeDns(dns),
      })
      return { previewContent: preview, previewError: null as string | null }
    } catch (error) {
      return {
        previewContent: "",
        previewError: error instanceof Error ? error.message : "YAML 预览生成失败",
      }
    }
  }, [nodeMapping, selectedTemplate, configData, rules, ruleProviders, dns])

  const handleDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as {
      node?: ProxyNode
      isGroupCard?: boolean
      groupName?: string
    }
    if (data?.node) {
      setActiveNode(data.node)
      setActiveGroupName(null)
    } else if (data?.isGroupCard && data.groupName) {
      setActiveGroupName(data.groupName)
      setActiveNode(null)
    }
  }

  const handleDragEnd = useMemo(
    () => createHandleDragEnd(nodeMapping, setNodeMapping),
    [nodeMapping]
  )

  const handleDragCancel = useCallback(() => {
    setActiveNode(null)
    setActiveGroupName(null)
  }, [])

  const handleRemoveNode = useMemo(
    () => createHandleRemoveNode(setNodeMapping),
    []
  )

  const handleRemoveGroup = useMemo(
    () => createHandleRemoveGroup(nodeMapping, setNodeMapping, rules),
    [nodeMapping, rules]
  )

  const handleRemoveNestedGroup = useMemo(
    () => createHandleRemoveNestedGroup(setNodeMapping),
    []
  )

  const handleRenameProvider = useCallback((oldName: string, newName: string) => {
    setRules((prev) => {
      let updatedCount = 0
      const next = prev.map((r) => {
        if (r.type === "RULE-SET" && r.value.trim() === oldName) {
          updatedCount += 1
          return { ...r, value: newName }
        }
        return r
      })
      if (updatedCount > 0) {
        showToast({
          title: "已同步更新规则引用",
          description: `已将 ${updatedCount} 条 RULE-SET 规则从「${oldName}」更新为「${newName}」`,
        })
        return next
      }
      return prev
    })
  }, [])

  const handleAddGroup = () => {
    const trimmed = newGroupName.trim()
    if (!trimmed) {
      showToast({ title: "请输入分组名称", variant: "destructive" })
      return
    }
    if (RESERVED_GROUP_NAMES.has(trimmed)) {
      showToast({
        title: "非法分组名称",
        description: `不能使用内置策略名 "${trimmed}" 作为分组名称`,
        variant: "destructive",
      })
      return
    }
    if (nodeMapping[trimmed]) {
      showToast({ title: "分组已存在", description: "该分组名称已存在", variant: "destructive" })
      return
    }

    setNodeMapping((prev) => ({
      ...prev,
      [trimmed]: [],
    }))
    showToast({ title: "添加成功", description: `分组 "${trimmed}" 已添加`, variant: "success" })
    setIsAddGroupOpen(false)
    setNewGroupName("")
  }

  const ruleTargets = useMemo(
    () => ["DIRECT", "REJECT", "REJECT-DROP", "PASS", ...Object.keys(nodeMapping)],
    [nodeMapping]
  )

  const ruleProviderNames = useMemo(
    () => Array.from(new Set(ruleProviders.map((p) => p.name.trim()).filter(Boolean))),
    [ruleProviders]
  )

  const handleSaveConfig = async () => {
    if (isSaving || !configData) return

    const trimmedName = configName.trim()
    if (!trimmedName) {
      showToast({ title: "请输入配置名称", description: "配置名称不能为空", variant: "destructive" })
      return
    }

    const validTargets = new Set(ruleTargets)
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i]
      if (!r.type || !r.target) {
        showToast({
          title: "规则不完整",
          description: `第 ${i + 1} 条规则缺少类型或目标`,
          variant: "destructive",
        })
        return
      }
      if (!validTargets.has(r.target)) {
        showToast({
          title: "规则目标无效",
          description: `第 ${i + 1} 条规则引用了不存在的目标 "${r.target}"`,
          variant: "destructive",
        })
        return
      }
      if (r.type !== "MATCH" && r.type !== "FINAL" && !r.value) {
        showToast({
          title: "规则不完整",
          description: `第 ${i + 1} 条规则缺少值`,
          variant: "destructive",
        })
        return
      }
    }

    const rpValidation = validateRuleProviders(rules, ruleProviders)
    if (!rpValidation.ok) {
      showToast({ title: "规则集校验失败", description: rpValidation.errors[0], variant: "destructive" })
      return
    }

    const dnsValidation = validateDns(dns)
    if (!dnsValidation.ok) {
      showToast({ title: "DNS 配置校验失败", description: dnsValidation.errors[0], variant: "destructive" })
      return
    }

    const nodeMappingIds = convertToSaveFormat(nodeMapping)
    const templateId = configData.templateId || selectedTemplate?.id || ""

    setIsSaving(true)
    try {
      const res = await fetch("/api/configs", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: configId,
          name: trimmedName,
          templateId,
          nodeMapping: nodeMappingIds,
          rules: serializeRules(rules),
          ruleProviders: serializeRuleProviders(ruleProviders),
          dns: serializeDns(dns),
        }),
      })

      if (res.ok) {
        setSavedSnapshot(buildEditorSnapshot(trimmedName, nodeMapping, rules, ruleProviders, dns))
        setIsSaveOpen(false)
        showToast({ title: "更新成功", description: "配置已成功更新", variant: "success" })
        router.push("/generated-configs")
      } else {
        const message = await readErrorMessage(res, `更新失败 (${res.status})`)
        showToast({ title: "更新失败", description: message, variant: "destructive" })
      }
    } catch (error) {
      console.error("保存配置失败:", error)
      showToast({ title: "保存失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setIsSaving(false)
    }
  }

  const handleCancel = async () => {
    if (isDirty) {
      const confirmed = await showConfirm({
        title: "放弃未保存的更改？",
        description: "当前配置有未保存的修改，离开将丢失这些更改。",
        confirmText: "离开",
        cancelText: "继续编辑",
        variant: "destructive",
      })
      if (!confirmed) return
    }
    router.push("/generated-configs")
  }

  const nodesByGroup = useMemo(() => {
    const result: Record<string, ProxyNode[]> = {}
    result["ungrouped"] = nodes.filter((n) => !n.groupId)
    nodes.forEach((node) => {
      if (node.groupId) {
        if (!result[node.groupId]) result[node.groupId] = []
        result[node.groupId].push(node)
      }
    })
    return result
  }, [nodes])

  const poolGroupList = useMemo(() => {
    const list: { id: string; name: string; nodes: ProxyNode[] }[] = []
    if (nodesByGroup["ungrouped"]?.length > 0) {
      list.push({ id: "ungrouped", name: "未分组", nodes: nodesByGroup["ungrouped"] })
    }
    groups.forEach((group) => {
      if (nodesByGroup[group.id]?.length > 0) {
        list.push({ id: group.id, name: group.name, nodes: nodesByGroup[group.id] })
      }
    })
    return list
  }, [nodesByGroup, groups])

  const sensors = useSensors(
    useSensor(PointerSensor, {
      activationConstraint: {
        distance: 8,
      },
    }),
    useSensor(KeyboardSensor)
  )

  if (loading) {
    return (
      <div className="flex items-center justify-center h-[50vh] flex-col gap-4">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
        <p className="text-muted-foreground">正在加载配置数据...</p>
      </div>
    )
  }

  if (loadError || !configData) {
    return (
      <div className="flex items-center justify-center h-[50vh] px-4">
        <Card className="max-w-md w-full text-center">
          <CardContent className="pt-6 space-y-4">
            <AlertCircle className="h-12 w-12 text-destructive mx-auto" />
            <div>
              <h2 className="text-lg font-semibold">无法加载配置</h2>
              <p className="text-sm text-muted-foreground mt-1">
                {loadError?.message || "未能获取配置数据"}
              </p>
            </div>
            <div className="flex items-center justify-center gap-2">
              <Button type="button" variant="outline" onClick={() => router.push("/generated-configs")}>
                <ArrowLeft className="h-4 w-4 mr-2" />
                返回配置管理
              </Button>
              {!loadError?.isNotFound && (
                <Button type="button" onClick={handleRetry}>
                  重试
                </Button>
              )}
            </div>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      onDragStart={handleDragStart}
      onDragEnd={(event) => {
        setActiveNode(null)
        setActiveGroupName(null)
        handleDragEnd(event)
      }}
      onDragCancel={handleDragCancel}
    >
      <PageHeader
        title="编辑配置"
        description={`配置名称: ${configName || configData.name}${isDirty ? "（有未保存更改）" : ""}`}
      >
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={handleCancel}>
            <ArrowLeft className="h-4 w-4 mr-2" />
            取消
          </Button>
          <Button type="button" onClick={() => setIsSaveOpen(true)} disabled={isSaving}>
            <Save className="h-4 w-4 mr-2" />
            保存
          </Button>
        </div>
      </PageHeader>

      <div className="flex gap-6">
        {/* 左侧：节点池（支持拖回，可调整宽度） */}
        <ResizablePanel
          width={nodePoolWidth}
          minWidth={200}
          maxWidth={500}
          onWidthChange={setNodePoolWidth}
        >
          <DroppableNodePool poolGroupList={poolGroupList} />
        </ResizablePanel>

        {/* 右侧：分组配置 + 预览 */}
        <div className="flex-1 space-y-4 min-w-0">
          {/* 模板信息（只读） */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">使用模板</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="flex items-center gap-2">
                <Badge variant="outline" className="text-sm">
                  {selectedTemplate?.name || "模板已删除（已分叉独立配置）"}
                </Badge>
                {selectedTemplate?.isDefault && <Badge variant="secondary">默认</Badge>}
              </div>
            </CardContent>
          </Card>

          {/* 分组区域：不再受 selectedTemplate 存在与否门控，保证已分叉配置独立可编辑 */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">分组配置</CardTitle>
            </CardHeader>
            <CardContent>
              <div className="grid gap-4 md:grid-cols-2">
                {Object.keys(nodeMapping).map((groupName) => {
                  const items = nodeMapping[groupName] || []
                  const { nestedGroups, nodes: groupNodes } = separateNestedGroupsAndNodes(
                    items,
                    nodeMapping
                  )

                  return (
                    <DraggableGroupCard
                      key={groupName}
                      groupName={groupName}
                      nodes={groupNodes}
                      nestedGroups={nestedGroups}
                      onRemoveNode={(nodeId) => handleRemoveNode(groupName, nodeId)}
                      onRemoveGroup={() => handleRemoveGroup(groupName)}
                      onRemoveNestedGroup={(nestedGroupName) =>
                        handleRemoveNestedGroup(groupName, nestedGroupName)
                      }
                    />
                  )
                })}
              </div>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-4 w-full"
                onClick={() => setIsAddGroupOpen(true)}
              >
                <Plus className="h-4 w-4 mr-2" />
                添加分组
              </Button>
            </CardContent>
          </Card>

          {/* 规则配置 */}
          <RulesEditor
            rules={rules}
            onChange={setRules}
            ruleTargets={ruleTargets}
            ruleProviderNames={ruleProviderNames}
          />

          {/* 规则集（rule-providers） */}
          <RuleProvidersEditor
            providers={ruleProviders}
            onChange={setRuleProviders}
            onRenameProvider={handleRenameProvider}
          />

          {/* DNS 配置 */}
          <DnsEditor dns={dns} onChange={setDns} />

          {/* 配置预览 */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">配置预览</CardTitle>
            </CardHeader>
            <CardContent>
              {previewError ? (
                <div className="rounded-lg border border-destructive/50 bg-destructive/10 p-4 text-sm text-destructive flex items-start gap-2">
                  <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                  <span>预览生成失败：{previewError}</span>
                </div>
              ) : (
                <ScrollArea className="h-[300px] rounded-lg border">
                  <pre className="p-4 text-xs font-mono whitespace-pre-wrap">
                    {previewContent || "暂无预览内容"}
                  </pre>
                </ScrollArea>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      {/* 拖拽预览 */}
      <DragOverlay>
        {activeNode && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-md border bg-card shadow-lg">
            <Server className="h-3 w-3 text-primary" />
            <span className="text-sm">{activeNode.name}</span>
          </div>
        )}
        {activeGroupName && (
          <div className="flex items-center gap-2 px-3 py-2 rounded-md border bg-card shadow-lg">
            <Folder className="h-3.5 w-3.5 text-primary" />
            <span className="text-sm font-medium">{activeGroupName}</span>
          </div>
        )}
      </DragOverlay>

      {/* 保存配置对话框 */}
      <Dialog open={isSaveOpen} onOpenChange={(open) => !isSaving && setIsSaveOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>保存配置</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">配置名称</label>
              <Input
                placeholder="例如: 我的配置"
                value={configName}
                disabled={isSaving}
                onChange={(e) => setConfigName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    handleSaveConfig()
                  }
                }}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsSaveOpen(false)}
              disabled={isSaving}
            >
              取消
            </Button>
            <Button type="button" onClick={handleSaveConfig} disabled={isSaving}>
              {isSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              保存
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 添加分组对话框 */}
      <Dialog
        open={isAddGroupOpen}
        onOpenChange={(open) => {
          setIsAddGroupOpen(open)
          if (!open) setNewGroupName("")
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>添加分组</DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <div className="space-y-2">
              <label className="text-sm font-medium">分组名称</label>
              <Input
                placeholder="例如: 香港节点"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    handleAddGroup()
                  }
                }}
              />
            </div>
          </div>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setIsAddGroupOpen(false)
                setNewGroupName("")
              }}
            >
              取消
            </Button>
            <Button type="button" onClick={handleAddGroup}>添加</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DndContext>
  )
}
