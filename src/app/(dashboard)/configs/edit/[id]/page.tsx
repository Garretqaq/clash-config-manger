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
import { ErrorState, PageLoading } from "@/components/ui/states"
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
import { parseRules, serializeRules, validateRules, type RuleItem } from "@/lib/clash-rules"
import {
  hasCompleteProviderIds,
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
import type {
  ProxyNode,
  Template,
  Group,
  Config,
  NodeMappingItem,
  NodeMappingValue,
  RuleProviderRecord,
  RuleSnippetRecord,
} from "@/lib/types"
import { DroppableNodePool, DraggableGroupCard } from "@/components/config/shared-components"
import { applySnippetProviders, applySnippetRules } from "@/lib/rule-snippet-utils"
import {
  RESERVED_GROUP_NAMES,
  extractGroupNames,
  buildPreviewNodes,
  createHandleDragEnd,
  createHandleRemoveNode,
  createHandleRemoveGroup,
  createHandleRemoveNestedGroup,
  createHandleRemoveMountedGroup,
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
  const [library, setLibrary] = useState<RuleProviderRecord[]>([])
  const [snippets, setSnippets] = useState<RuleSnippetRecord[]>([])
  const [savedSnapshot, setSavedSnapshot] = useState<string | null>(null)

  const [isSnippetOpen, setIsSnippetOpen] = useState(false)
  const [snippetName, setSnippetName] = useState("")
  const [snippetDesc, setSnippetDesc] = useState("")
  const [isSnippetSaving, setIsSnippetSaving] = useState(false)

  const [activeNode, setActiveNode] = useState<ProxyNode | null>(null)
  const [activeGroupName, setActiveGroupName] = useState<string | null>(null)

  const [isSaveOpen, setIsSaveOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isAddGroupOpen, setIsAddGroupOpen] = useState(false)
  const [newGroupName, setNewGroupName] = useState("")
  const [nodePoolWidth, setNodePoolWidth] = useState(360)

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
        const [configRes, nodesRes, templatesRes, groupsRes, libraryRes, snippetsRes] =
          await Promise.all([
            fetch(`/api/configs?id=${encodeURIComponent(configId)}`, { signal: controller.signal }),
            fetch("/api/nodes", { signal: controller.signal }),
            fetch("/api/templates", { signal: controller.signal }),
            fetch("/api/groups", { signal: controller.signal }),
            fetch("/api/rule-providers", { signal: controller.signal }),
            fetch("/api/rule-snippets", { signal: controller.signal }),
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
        if (!nodesRes.ok || !templatesRes.ok || !groupsRes.ok || !libraryRes.ok || !snippetsRes.ok) {
          const failedRes = !nodesRes.ok
            ? nodesRes
            : !templatesRes.ok
              ? templatesRes
              : !groupsRes.ok
                ? groupsRes
                : !libraryRes.ok
                  ? libraryRes
                  : snippetsRes
          const msg = await readErrorMessage(failedRes, `加载基础数据失败 (${failedRes.status})`)
          setLoadError({ message: msg })
          return
        }

        const [config, allNodes, templatesData, groupsData, libraryData, snippetsData] =
          (await Promise.all([
            configRes.json(),
            nodesRes.json(),
            templatesRes.json(),
            groupsRes.json(),
            libraryRes.json(),
            snippetsRes.json(),
          ])) as [
            Config & { ruleProviders?: RuleProviderItem[] },
            ProxyNode[],
            Template[],
            Group[],
            RuleProviderRecord[],
            RuleSnippetRecord[],
          ]

        if (controller.signal.aborted) return

        const safeNodes = Array.isArray(allNodes) ? allNodes : []
        const safeTemplates = Array.isArray(templatesData) ? templatesData : []
        const safeGroups = Array.isArray(groupsData) ? groupsData : []

        const parsedRules = parseRules(config.content)
        const parsedProviders =
          Array.isArray(config.ruleProviders) && config.ruleProviders.length > 0
            ? config.ruleProviders
            : parseRuleProviders(config.content)
        const parsedDns = parseDns(config.content)
        const groupNames = extractGroupNames(config.content)
        const groupNameSet = new Set(groupNames)
        const nodeMap = new Map(safeNodes.map((n) => [n.id, n]))
        const rawMapping: Record<string, NodeMappingItem[]> =
          config.nodeMapping && typeof config.nodeMapping === "object" ? config.nodeMapping : {}

        let missingNodeCount = 0
        let missingGroupRefCount = 0
        let missingNodeGroupCount = 0

        // 节点池分组 id → 名称与节点快照，用于把整组引用还原成可渲染的挂载项
        const nodesByGroupId = new Map<string, ProxyNode[]>()
        for (const node of safeNodes) {
          if (!node.groupId) continue
          const list = nodesByGroupId.get(node.groupId)
          if (list) list.push(node)
          else nodesByGroupId.set(node.groupId, [node])
        }
        const groupById = new Map(safeGroups.map((g) => [g.id, g]))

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
              } else if (typeof item === "object" && item !== null && item.type === "nodeGroup") {
                const nodeGroup = groupById.get(item.id)
                if (nodeGroup) {
                  validItems.push({
                    type: "nodeGroup",
                    id: nodeGroup.id,
                    name: nodeGroup.name,
                    nodes: nodesByGroupId.get(nodeGroup.id) ?? [],
                  })
                } else {
                  missingNodeGroupCount += 1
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
        setLibrary(Array.isArray(libraryData) ? libraryData : [])
        setSnippets(Array.isArray(snippetsData) ? snippetsData : [])
        setConfigName(config.name)

        // 配置 GET 会收养内联规则集；只有当返回的库列表尚未包含这些新 ID 时才补拉
        const knownLibraryIds = new Set(
          (Array.isArray(libraryData) ? libraryData : []).map((record) => record.id)
        )
        const needsLibraryRefresh =
          Array.isArray(config.ruleProviders) &&
          config.ruleProviders.some(
            (provider) =>
              typeof provider.id === "string" && provider.id.length > 0 && !knownLibraryIds.has(provider.id)
          )
        if (needsLibraryRefresh) {
          fetch("/api/rule-providers", { signal: controller.signal })
            .then((res) => (res.ok ? res.json() : null))
            .then((data: unknown) => {
              if (!controller.signal.aborted && Array.isArray(data)) {
                setLibrary(data as RuleProviderRecord[])
              }
            })
            .catch(() => {})
        }
        setNodeMapping(mapping)
        setSavedSnapshot(
          buildEditorSnapshot(config.name, mapping, parsedRules, parsedProviders, parsedDns)
        )

        if (missingNodeCount > 0 || missingGroupRefCount > 0 || missingNodeGroupCount > 0) {
          const hints: string[] = []
          if (missingNodeCount > 0) hints.push(`${missingNodeCount} 个已删除节点`)
          if (missingGroupRefCount > 0) hints.push(`${missingGroupRefCount} 个已移除嵌套分组`)
          if (missingNodeGroupCount > 0) hints.push(`${missingNodeGroupCount} 个已删除的引用分组`)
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
      nodeGroup?: { name: string }
    }
    if (data?.node) {
      setActiveNode(data.node)
      setActiveGroupName(null)
    } else if (data?.isGroupCard && data.groupName) {
      setActiveGroupName(data.groupName)
      setActiveNode(null)
    } else if (data?.nodeGroup) {
      setActiveGroupName(data.nodeGroup.name)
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

  const handleRemoveMountedGroup = useMemo(
    () => createHandleRemoveMountedGroup(setNodeMapping),
    []
  )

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

    const ruleValidation = validateRules(rules, {
      targets: ruleTargets,
      providerNames: ruleProviderNames,
    })
    if (!ruleValidation.ok) {
      showToast({
        title: "规则校验失败",
        description: ruleValidation.errors[0],
        variant: "destructive",
      })
      return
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
          ...(hasCompleteProviderIds(ruleProviders)
            ? { ruleProviderIds: ruleProviders.map((p) => p.id as string) }
            : { ruleProviders: serializeRuleProviders(ruleProviders) }),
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

  const handleApplySnippet = (snippet: RuleSnippetRecord) => {
    const providerResult = applySnippetProviders(ruleProviders, snippet, library)
    const ruleResult = applySnippetRules(rules, snippet.rules)
    const addedProviders = providerResult.providers.length - ruleProviders.length
    setRuleProviders(providerResult.providers)
    setRules(ruleResult.rules)

    const details: string[] = [`新增 ${ruleResult.added} 条规则`]
    if (addedProviders > 0) details.push(`引用 ${addedProviders} 个规则集`)
    if (ruleResult.skipped > 0) details.push(`跳过 ${ruleResult.skipped} 条重复或冲突规则`)
    if (providerResult.missing.length > 0) details.push("部分依赖规则集已被删除")
    showToast({
      title: `已应用「${snippet.name}」`,
      description: details.join("，"),
      variant: "success",
    })
  }

  const handleSaveSnippet = async () => {
    if (isSnippetSaving) return
    if (!snippetName.trim()) {
      showToast({ title: "请输入片段名称", variant: "destructive" })
      return
    }
    const serialized = serializeRules(rules)
    if (serialized.length === 0) {
      showToast({ title: "当前没有规则", description: "至少需要一条规则才能保存为片段", variant: "destructive" })
      return
    }

    setIsSnippetSaving(true)
    try {
      const res = await fetch("/api/rule-snippets", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: snippetName.trim(),
          description: snippetDesc.trim(),
          rules: serialized,
          providerIds: ruleProviders.map((p) => p.id).filter(Boolean),
        }),
      })
      if (!res.ok) {
        showToast({
          title: "保存失败",
          description: await readErrorMessage(res, `请求失败 (${res.status})`),
          variant: "destructive",
        })
        return
      }
      const created = (await res.json()) as RuleSnippetRecord
      setSnippets((prev) => [created, ...prev])
      setIsSnippetOpen(false)
      setSnippetName("")
      setSnippetDesc("")
      showToast({ title: "已保存规则片段", description: `片段「${created.name}」可在其他配置中复用`, variant: "success" })
    } catch (error) {
      console.error("保存规则片段失败:", error)
      showToast({ title: "保存失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setIsSnippetSaving(false)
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
    return <PageLoading />
  }

  if (loadError || !configData) {
    return (
      <>
        <PageHeader title="编辑配置" description="调整分组、规则与 DNS 后保存" />
        <ErrorState
          title="无法加载配置"
          description={loadError?.message || "未能获取配置数据"}
          onRetry={loadError?.isNotFound ? undefined : handleRetry}
        />
        <div className="mt-3 flex justify-center">
          <Button variant="outline" size="sm" onClick={() => router.push("/generated-configs")}>
            <ArrowLeft />
            返回配置管理
          </Button>
        </div>
      </>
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
        title={configName || configData.name}
        description={isDirty ? "有未保存的更改" : "编辑配置的分组、规则与 DNS"}
      >
        <div className="flex items-center gap-2">
          {isDirty && <Badge variant="warning">未保存</Badge>}
          <Button variant="outline" size="sm" onClick={handleCancel}>
            <ArrowLeft />
            取消
          </Button>
          <Button size="sm" onClick={() => setIsSaveOpen(true)} disabled={isSaving}>
            <Save />
            保存
          </Button>
        </div>
      </PageHeader>

      <div className="flex gap-5">
        {/* 左侧：节点池（支持拖回，可调整宽度） */}
        <ResizablePanel
          width={nodePoolWidth}
          minWidth={200}
          maxWidth={560}
          onWidthChange={setNodePoolWidth}
        >
          <DroppableNodePool poolGroupList={poolGroupList} />
        </ResizablePanel>

        {/* 右侧：分组配置 + 预览 */}
        <div className="min-w-0 flex-1 space-y-4">
          {/* 模板信息（只读） */}
          <div className="flex flex-wrap items-center gap-2 rounded-lg border bg-card px-5 py-3.5 shadow-soft">
            <span className="text-[13px] font-semibold text-foreground">使用模板</span>
            <Badge variant="mono">
              {selectedTemplate?.name || "模板已删除（已分叉）"}
            </Badge>
            {selectedTemplate?.isDefault && <Badge variant="secondary">默认</Badge>}
          </div>

          {/* 分组区域：不再受 selectedTemplate 存在与否门控，保证已分叉配置独立可编辑 */}
          <Card>
            <CardHeader className="flex-row items-center gap-2 space-y-0 border-b pb-3">
              <CardTitle className="text-[13px]">分组配置</CardTitle>
              <Badge variant="mono">{Object.keys(nodeMapping).length}</Badge>
            </CardHeader>
            <CardContent className="pt-3">
              <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
                {Object.keys(nodeMapping).map((groupName) => {
                  const items = nodeMapping[groupName] || []
                  const { nestedGroups, mountedGroups, nodes: groupNodes } =
                    separateNestedGroupsAndNodes(items, nodeMapping)

                  return (
                    <DraggableGroupCard
                      key={groupName}
                      groupName={groupName}
                      nodes={groupNodes}
                      nestedGroups={nestedGroups}
                      mountedGroups={mountedGroups}
                      onRemoveNode={(nodeId) => handleRemoveNode(groupName, nodeId)}
                      onRemoveGroup={() => handleRemoveGroup(groupName)}
                      onRemoveNestedGroup={(nestedGroupName) =>
                        handleRemoveNestedGroup(groupName, nestedGroupName)
                      }
                      onRemoveMountedGroup={(nodeGroupId, nodeGroupName) =>
                        handleRemoveMountedGroup(groupName, nodeGroupId, nodeGroupName)
                      }
                    />
                  )
                })}
              </div>
              <Button variant="outline" size="sm" className="mt-3 w-full" onClick={() => setIsAddGroupOpen(true)}>
                <Plus />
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
            snippets={snippets}
            onApplySnippet={handleApplySnippet}
            onSaveSnippet={() => setIsSnippetOpen(true)}
          />

          {/* 规则集（rule-providers） */}
          <RuleProvidersEditor
            providers={ruleProviders}
            onChange={setRuleProviders}
            library={library}
          />

          {/* DNS 配置 */}
          <DnsEditor dns={dns} onChange={setDns} />

          {/* 配置预览 */}
          <Card>
            <CardHeader className="flex-row items-center gap-2 space-y-0 border-b pb-3">
              <CardTitle className="text-[13px]">配置预览</CardTitle>
              <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
                {previewContent ? `${previewContent.split("\n").length} 行` : "—"}
              </span>
            </CardHeader>
            <CardContent className="pt-3">
              {previewError ? (
                <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[12px] leading-relaxed">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>预览生成失败：{previewError}</span>
                </div>
              ) : (
                <ScrollArea className="h-[300px] rounded-md border bg-muted/30">
                  <pre className="p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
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
          <div className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 shadow-overlay">
            <Server className="h-3 w-3 text-muted-foreground" />
            <span className="text-[12px] text-foreground">{activeNode.name}</span>
          </div>
        )}
        {activeGroupName && (
          <div className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 shadow-overlay">
            <Folder className="h-3.5 w-3.5 text-muted-foreground" />
            <span className="text-[12px] font-medium text-foreground">{activeGroupName}</span>
          </div>
        )}
      </DragOverlay>

      {/* 保存配置对话框 */}
      <Dialog open={isSaveOpen} onOpenChange={(open) => !isSaving && setIsSaveOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>保存配置</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5 py-1">
            <div className="space-y-1.5">
              <label className="text-[13px] font-medium" htmlFor="edit-config-name">配置名称</label>
              <Input
                id="edit-config-name"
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
            <Button variant="outline" onClick={() => setIsSaveOpen(false)} disabled={isSaving}>
              取消
            </Button>
            <Button onClick={handleSaveConfig} disabled={isSaving}>
              {isSaving && <Loader2 className="animate-spin" />}
              保存更改
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 保存规则片段对话框 */}
      <Dialog open={isSnippetOpen} onOpenChange={(open) => !isSnippetSaving && setIsSnippetOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>保存为规则片段</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5 py-1">
            <div className="space-y-1.5">
              <label className="text-[13px] font-medium" htmlFor="snippet-name">片段名称</label>
              <Input
                id="snippet-name"
                placeholder="例如：国内直连 + 兜底代理"
                value={snippetName}
                disabled={isSnippetSaving}
                onChange={(e) => setSnippetName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[13px] font-medium" htmlFor="snippet-desc">描述（可选）</label>
              <Input
                id="snippet-desc"
                value={snippetDesc}
                disabled={isSnippetSaving}
                onChange={(e) => setSnippetDesc(e.target.value)}
              />
            </div>
            <p className="text-[11px] text-muted-foreground">
              将保存当前 {rules.length} 条规则，并记录当前引用的 {ruleProviders.length} 个规则集。
            </p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setIsSnippetOpen(false)} disabled={isSnippetSaving}>
              取消
            </Button>
            <Button onClick={handleSaveSnippet} disabled={isSnippetSaving}>
              {isSnippetSaving && <Loader2 className="animate-spin" />}
              保存片段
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
          <div className="space-y-1.5 py-1">
            <div className="space-y-1.5">
              <label className="text-[13px] font-medium" htmlFor="edit-new-group">分组名称</label>
              <Input
                id="edit-new-group"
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
              variant="outline"
              onClick={() => {
                setIsAddGroupOpen(false)
                setNewGroupName("")
              }}
            >
              取消
            </Button>
            <Button onClick={handleAddGroup}>添加分组</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DndContext>
  )
}
