"use client"

import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { useRouter } from "next/navigation"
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
import { Save, Server, Folder, Loader2, AlertCircle, AlertTriangle, Cloud } from "lucide-react"
import { ErrorState, PageLoading } from "@/components/ui/states"
import { cn } from "@/lib/utils"
import { ClashGenerator } from "@/lib/clash-generator"
import { parseRules, serializeRules, validateRules, type RuleItem } from "@/lib/clash-rules"
import {
  hasCompleteProviderIds,
  parseRuleProviders,
  serializeRuleProviders,
  validateRuleProviders,
  type RuleProviderItem,
} from "@/lib/clash-rule-providers"
import {
  buildProxyProvidersMap,
  findConflictingProxyNames,
  findDuplicateProxyNames,
  parseProxyGroupMeta,
  validateProxyGroupMeta,
  DEFAULT_PROVIDER_INTERVAL,
  type ProxyGroupMeta,
} from "@/lib/clash-proxy-providers"
import { RulesEditor } from "@/components/config/rules-editor"
import { RuleProvidersEditor } from "@/components/config/rule-providers-editor"
import { DnsEditor } from "@/components/config/dns-editor"
import { GeneralEditor } from "@/components/config/general-editor"
import { ProxyGroupsEditor } from "@/components/config/proxy-groups-editor"
import { parseDns, serializeDns, validateDns, type DnsConfig } from "@/lib/clash-dns"
import {
  parseGeneral,
  serializeGeneral,
  validateGeneral,
  type GeneralConfig,
} from "@/lib/clash-general"
import { showToast } from "@/components/ui/toast"
import { showConfirm } from "@/components/ui/confirm-dialog"
import type {
  ProxyNode,
  Template,
  Group,
  Subscription,
  NodeMappingValue,
  SubscriptionProviderMount,
  RuleProviderRecord,
  RuleSnippetRecord,
} from "@/lib/types"
import { DroppableNodePool } from "@/components/config/shared-components"
import { AddGroupDialog, EditGroupMetaDialog } from "@/components/config/group-dialogs"
import { applySnippetProviders, applySnippetRules } from "@/lib/rule-snippet-utils"
import {
  extractGroupNames,
  buildPreviewNodes,
  isSubscriptionProviderMount,
  isGroupLevelItem,
  createHandleDragEnd,
  createHandleRemoveNode,
  createHandleRemoveGroup,
  createHandleRemoveNestedGroup,
  createHandleRemoveSubscriptionProvider,
  createHandleRemoveMountedGroup,
  createHandleReorderGroups,
  convertToSaveFormat,
  generateNodeMappingNames,
  generateUseMapping,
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

function buildConfigSnapshot(
  templateId: string,
  nodeMapping: Record<string, NodeMappingValue[]>,
  groupMeta: Record<string, ProxyGroupMeta>,
  rules: RuleItem[],
  ruleProviders: RuleProviderItem[],
  dns: DnsConfig,
  general: GeneralConfig
): string {
  return JSON.stringify({
    templateId,
    nodeMapping: convertToSaveFormat(nodeMapping),
    groupMeta,
    rules,
    ruleProviders,
    dns,
    general,
  })
}

function buildTemplateState(template: Template) {
  const groupNames = extractGroupNames(template.content)
  const mapping: Record<string, NodeMappingValue[]> = {}
  groupNames.forEach((name) => {
    mapping[name] = []
  })
  const parsedGroupMeta = parseProxyGroupMeta(template.content)
  const parsedRules = parseRules(template.content)
  const parsedProviders = parseRuleProviders(template.content)
  const parsedDns = parseDns(template.content)
  const parsedGeneral = parseGeneral(template.content)
  return { mapping, parsedGroupMeta, parsedRules, parsedProviders, parsedDns, parsedGeneral }
}

export default function ConfigsPage() {
  const router = useRouter()
  const [nodes, setNodes] = useState<ProxyNode[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [subscriptions, setSubscriptions] = useState<Subscription[]>([])
  const [templates, setTemplates] = useState<Template[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  const [selectedTemplate, setSelectedTemplate] = useState<Template | null>(null)
  const [nodeMapping, setNodeMapping] = useState<Record<string, NodeMappingValue[]>>({})
  const [groupMeta, setGroupMeta] = useState<Record<string, ProxyGroupMeta>>({})
  const [configName, setConfigName] = useState("")
  const [activeNode, setActiveNode] = useState<ProxyNode | null>(null)
  const [activeGroupName, setActiveGroupName] = useState<string | null>(null)
  const [activeSubName, setActiveSubName] = useState<string | null>(null)

  const [isSaveOpen, setIsSaveOpen] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [isAddGroupOpen, setIsAddGroupOpen] = useState(false)
  const [editingMetaGroup, setEditingMetaGroup] = useState<string | null>(null)
  const [nodePoolWidth, setNodePoolWidth] = useState(360)
  const [rules, setRules] = useState<RuleItem[]>([])
  const [ruleProviders, setRuleProviders] = useState<RuleProviderItem[]>([])
  const [dns, setDns] = useState<DnsConfig>({})
  const [general, setGeneral] = useState<GeneralConfig>({})
  const [resetEpoch, setResetEpoch] = useState(0)
  const [yamlErrors, setYamlErrors] = useState<Record<string, string | null>>({})
  const [library, setLibrary] = useState<RuleProviderRecord[]>([])
  const [snippets, setSnippets] = useState<RuleSnippetRecord[]>([])
  const [baselineSnapshot, setBaselineSnapshot] = useState<string | null>(null)

  const [isSnippetOpen, setIsSnippetOpen] = useState(false)
  const [snippetName, setSnippetName] = useState("")
  const [snippetDesc, setSnippetDesc] = useState("")
  const [isSnippetSaving, setIsSnippetSaving] = useState(false)

  const abortRef = useRef<AbortController | null>(null)

  const ruleTargets = useMemo(
    () => ["DIRECT", "REJECT", "REJECT-DROP", "PASS", ...Object.keys(nodeMapping)],
    [nodeMapping]
  )

  const ruleProviderNames = useMemo(
    () => Array.from(new Set(ruleProviders.map((p) => p.name.trim()).filter(Boolean))),
    [ruleProviders]
  )

  const applyTemplate = useCallback(async (template: Template) => {
    const base = buildTemplateState(template)
    let providers = base.parsedProviders
    let libraryData: RuleProviderRecord[] | null = null

    // 模板里的内联 rule-providers 收养进规则集库，配置只保存引用
    if (base.parsedProviders.length > 0) {
      try {
        const res = await fetch("/api/rule-providers/adopt", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ content: template.content }),
        })
        if (res.ok) {
          const adopted = (await res.json()) as { providers?: RuleProviderItem[] }
          if (Array.isArray(adopted.providers) && adopted.providers.length > 0) {
            providers = adopted.providers
            const libraryRes = await fetch("/api/rule-providers")
            if (libraryRes.ok) {
              libraryData = (await libraryRes.json()) as RuleProviderRecord[]
            }
          }
        }
      } catch (error) {
        console.error("收养模板规则集失败，使用内联定义:", error)
      }
    }

    setSelectedTemplate(template)
    setNodeMapping(base.mapping)
    setGroupMeta(base.parsedGroupMeta)
    setRules(base.parsedRules)
    setRuleProviders(providers)
    setDns(base.parsedDns)
    setGeneral(base.parsedGeneral)
    setResetEpoch((n) => n + 1)
    setYamlErrors({})
    if (libraryData) setLibrary(Array.isArray(libraryData) ? libraryData : [])
    setBaselineSnapshot(
      buildConfigSnapshot(
        template.id,
        base.mapping,
        base.parsedGroupMeta,
        base.parsedRules,
        providers,
        base.parsedDns,
        base.parsedGeneral
      )
    )
  }, [])

  const handleSectionYamlError = useCallback((section: string, error: string | null) => {
    setYamlErrors((prev) => {
      if ((prev[section] ?? null) === error) return prev
      return { ...prev, [section]: error }
    })
  }, [])

  const handleGeneralYamlError = useCallback(
    (error: string | null) => handleSectionYamlError("基础配置", error),
    [handleSectionYamlError]
  )
  const handleProxyGroupsYamlError = useCallback(
    (error: string | null) => handleSectionYamlError("分组配置", error),
    [handleSectionYamlError]
  )
  const handleRulesYamlError = useCallback(
    (error: string | null) => handleSectionYamlError("规则", error),
    [handleSectionYamlError]
  )
  const handleRuleProvidersYamlError = useCallback(
    (error: string | null) => handleSectionYamlError("规则集", error),
    [handleSectionYamlError]
  )
  const handleDnsYamlError = useCallback(
    (error: string | null) => handleSectionYamlError("DNS", error),
    [handleSectionYamlError]
  )

  const activeYamlErrorEntries = useMemo(
    () =>
      Object.entries(yamlErrors).filter(([, err]) => Boolean(err)) as Array<[string, string]>,
    [yamlErrors]
  )
  const hasYamlErrors = activeYamlErrorEntries.length > 0

  const isDirty = useMemo(() => {
    if (!selectedTemplate || !baselineSnapshot) return false
    if (hasYamlErrors) return true
    if (configName.trim() !== "") return true
    return (
      buildConfigSnapshot(
        selectedTemplate.id,
        nodeMapping,
        groupMeta,
        rules,
        ruleProviders,
        dns,
        general
      ) !== baselineSnapshot
    )
  }, [
    selectedTemplate,
    baselineSnapshot,
    hasYamlErrors,
    configName,
    nodeMapping,
    groupMeta,
    rules,
    ruleProviders,
    dns,
    general,
  ])

  useEffect(() => {
    if (!isDirty) return
    const handleBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ""
    }
    window.addEventListener("beforeunload", handleBeforeUnload)
    return () => window.removeEventListener("beforeunload", handleBeforeUnload)
  }, [isDirty])

  const handleSelectTemplate = async (template: Template) => {
    if (selectedTemplate?.id === template.id && !isDirty) return
    if (isDirty) {
      const confirmed = await showConfirm({
        title: "切换模板",
        description: "切换模板将覆盖当前未保存的分组、规则与 DNS 修改，确定继续吗？",
        confirmText: "确定切换",
        cancelText: "取消",
        variant: "destructive",
      })
      if (!confirmed) return
    }
    await applyTemplate(template)
  }

  useEffect(() => {
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller

    const loadAll = async () => {
      try {
        const [nodesRes, templatesRes, groupsRes, subsRes, libraryRes, snippetsRes] =
          await Promise.all([
            fetch("/api/nodes", { signal: controller.signal }),
            fetch("/api/templates", { signal: controller.signal }),
            fetch("/api/groups", { signal: controller.signal }),
            fetch("/api/subscriptions", { signal: controller.signal }),
            fetch("/api/rule-providers", { signal: controller.signal }),
            fetch("/api/rule-snippets", { signal: controller.signal }),
          ])

        if (
          !nodesRes.ok ||
          !templatesRes.ok ||
          !groupsRes.ok ||
          !subsRes.ok ||
          !libraryRes.ok ||
          !snippetsRes.ok
        ) {
          const failedRes = !nodesRes.ok
            ? nodesRes
            : !templatesRes.ok
              ? templatesRes
              : !groupsRes.ok
                ? groupsRes
                : !subsRes.ok
                  ? subsRes
                  : !libraryRes.ok
                    ? libraryRes
                    : snippetsRes
          const msg = await readErrorMessage(failedRes, `加载数据失败 (${failedRes.status})`)
          setLoadError(msg)
          return
        }

        const [nodesData, templatesData, groupsData, subsData, libraryData, snippetsData] =
          (await Promise.all([
            nodesRes.json(),
            templatesRes.json(),
            groupsRes.json(),
            subsRes.json(),
            libraryRes.json(),
            snippetsRes.json(),
          ])) as [
            ProxyNode[],
            Template[],
            Group[],
            Subscription[],
            RuleProviderRecord[],
            RuleSnippetRecord[],
          ]

        if (controller.signal.aborted) return

        const safeNodes = Array.isArray(nodesData) ? nodesData : []
        const safeTemplates = Array.isArray(templatesData) ? templatesData : []
        const safeGroups = Array.isArray(groupsData) ? groupsData : []
        const safeSubs = Array.isArray(subsData) ? subsData : []

        setLoadError(null)
        setNodes(safeNodes)
        setGroups(safeGroups)
        setSubscriptions(safeSubs)
        setTemplates(safeTemplates)
        setLibrary(Array.isArray(libraryData) ? libraryData : [])
        setSnippets(Array.isArray(snippetsData) ? snippetsData : [])

        if (safeTemplates.length > 0) {
          const defaultTemplate = safeTemplates.find((t) => t.isDefault)
          await applyTemplate(defaultTemplate || safeTemplates[0])
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === "AbortError") return
        console.error("获取数据失败:", error)
        setLoadError("网络错误，无法加载配置生成器数据")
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
  }, [applyTemplate, reloadTick])

  const handleRetry = () => {
    setLoadError(null)
    setLoading(true)
    setReloadTick((t) => t + 1)
  }

  // 实时更新预览（按 node.id 去重 + proxy-providers + 重名/冲突即时预警）
  const { previewContent, previewError, previewWarnings } = useMemo(() => {
    if (!selectedTemplate || !selectedTemplate.content) {
      return {
        previewContent: "",
        previewError: null as string | null,
        previewWarnings: [] as string[],
      }
    }
    try {
      const allSelectedNodes = buildPreviewNodes(nodeMapping)
      const proxyConfigs = ClashGenerator.generateProxies(allSelectedNodes)

      const warnings: string[] = []
      const dupNames = findDuplicateProxyNames(proxyConfigs)
      if (dupNames.length > 0) {
        const previewList = dupNames.slice(0, 3).map((n) => `「${n}」`).join("、")
        const suffix = dupNames.length > 3 ? ` 等 ${dupNames.length} 个` : ""
        warnings.push(`存在重名节点：${previewList}${suffix}，保存前请先在节点页改名`)
      }
      const conflictNames = findConflictingProxyNames(proxyConfigs, Object.keys(nodeMapping))
      if (conflictNames.length > 0) {
        warnings.push(
          `节点名与策略组或内置策略名冲突：${conflictNames.map((n) => `「${n}」`).join("、")}`
        )
      }

      const subById = new Map(subscriptions.map((s) => [s.id, s]))
      const referencedSubIds = Array.from(
        new Set(
          Object.values(nodeMapping)
            .flat()
            .filter(isSubscriptionProviderMount)
            .map((item) => item.id)
        )
      )
      const referencedSubs = referencedSubIds
        .map((id) => subById.get(id))
        .filter((s): s is Subscription => Boolean(s))
        .map((s) => ({
          id: s.id,
          name: s.name,
          url: s.url,
          enabled: s.enabled,
          providerToken: s.providerToken,
          relayUrl: s.relayUrl,
          proxyMode: s.proxyMode ?? "direct",
          interval: s.interval ?? DEFAULT_PROVIDER_INTERVAL,
          namePrefix: s.namePrefix ?? "",
          filter: s.filter ?? "",
          excludeFilter: s.excludeFilter ?? "",
        }))

      const origin = typeof window !== "undefined" ? window.location.origin : ""
      const { proxyProviders, providerKeyBySubId } = buildProxyProvidersMap(referencedSubs, {
        baseUrl: origin,
      })

      const nodeMappingNames = generateNodeMappingNames(nodeMapping)
      const useMapping = generateUseMapping(nodeMapping, providerKeyBySubId)

      const preview = ClashGenerator.generate({
        template: selectedTemplate.content,
        proxies: proxyConfigs,
        nodeMapping: nodeMappingNames,
        useMapping,
        proxyProviders,
        groupMeta,
        removeUnusedGroups: true,
        rules: serializeRules(rules),
        ruleProviders: serializeRuleProviders(ruleProviders),
        dns: serializeDns(dns),
        general: serializeGeneral(general),
      })
      return {
        previewContent: preview,
        previewError: null as string | null,
        previewWarnings: warnings,
      }
    } catch (error) {
      return {
        previewContent: "",
        previewError: error instanceof Error ? error.message : "YAML 预览生成失败",
        previewWarnings: [] as string[],
      }
    }
  }, [nodeMapping, groupMeta, subscriptions, selectedTemplate, rules, ruleProviders, dns, general])

  const handleDragStart = (event: DragStartEvent) => {
    const data = event.active.data.current as {
      node?: ProxyNode
      isGroupCard?: boolean
      groupName?: string
      nodeGroup?: { name: string }
      subscriptionProvider?: { name: string }
    }
    if (data?.node) {
      setActiveNode(data.node)
      setActiveGroupName(null)
      setActiveSubName(null)
    } else if (data?.isGroupCard && data.groupName) {
      setActiveGroupName(data.groupName)
      setActiveNode(null)
      setActiveSubName(null)
    } else if (data?.nodeGroup) {
      setActiveGroupName(data.nodeGroup.name)
      setActiveNode(null)
      setActiveSubName(null)
    } else if (data?.subscriptionProvider) {
      setActiveSubName(data.subscriptionProvider.name)
      setActiveNode(null)
      setActiveGroupName(null)
    }
  }

  const handleDragEnd = useMemo(
    () => createHandleDragEnd(nodeMapping, setNodeMapping),
    [nodeMapping]
  )

  const handleDragCancel = useCallback(() => {
    setActiveNode(null)
    setActiveGroupName(null)
    setActiveSubName(null)
  }, [])

  const handleRemoveNode = useMemo(
    () => createHandleRemoveNode(setNodeMapping),
    []
  )

  const handleRemoveGroup = useMemo(
    () =>
      createHandleRemoveGroup(nodeMapping, setNodeMapping, rules, (removedName) => {
        setGroupMeta((prev) => {
          const next = { ...prev }
          delete next[removedName]
          return next
        })
      }),
    [nodeMapping, rules]
  )

  const handleRemoveNestedGroup = useMemo(
    () => createHandleRemoveNestedGroup(setNodeMapping),
    []
  )

  const handleRemoveSubscriptionProvider = useMemo(
    () => createHandleRemoveSubscriptionProvider(setNodeMapping),
    []
  )

  const handleRemoveMountedGroup = useMemo(
    () => createHandleRemoveMountedGroup(setNodeMapping),
    []
  )

  const handleReorderGroups = useMemo(
    () => createHandleReorderGroups(setNodeMapping),
    []
  )

  const handleAddGroup = (payload: {
    groupName: string
    meta: ProxyGroupMeta
    subscriptionIds: string[]
    attachToGroups: string[]
  }) => {
    const { groupName: trimmed, meta, subscriptionIds, attachToGroups } = payload
    const subById = new Map(subscriptions.map((s) => [s.id, s]))
    const mountedSubs: SubscriptionProviderMount[] = subscriptionIds
      .map((id) => subById.get(id))
      .filter((s): s is Subscription => Boolean(s))
      .map((s) => ({
        type: "subscription",
        id: s.id,
        name: s.name,
        proxyMode: s.proxyMode === "relay" || !s.url?.trim() ? "relay" : "direct",
        enabled: s.enabled,
        namePrefix: s.namePrefix,
      }))

    setNodeMapping((prev) => {
      const next: Record<string, NodeMappingValue[]> = {
        ...prev,
        [trimmed]: mountedSubs,
      }
      for (const target of attachToGroups) {
        if (!next[target]) continue
        const currentItems = next[target]
        const already = currentItems.some(
          (item) => isGroupLevelItem(item) && item.type === "group" && item.name === trimmed
        )
        if (already) continue
        const groupLevel = currentItems.filter(isGroupLevelItem)
        const groupNodes = currentItems.filter(
          (item): item is ProxyNode => !isGroupLevelItem(item)
        )
        next[target] = [...groupLevel, { type: "group", name: trimmed }, ...groupNodes]
      }
      return next
    })

    setGroupMeta((prev) => ({ ...prev, [trimmed]: meta }))
    showToast({ title: "添加成功", description: `分组 "${trimmed}" 已添加`, variant: "success" })
  }

  const handleApplyGroupsParsed = useCallback(
    (
      nextNodeMapping: Record<string, NodeMappingValue[]>,
      nextGroupMeta: Record<string, ProxyGroupMeta>
    ) => {
      setNodeMapping(nextNodeMapping)
      setGroupMeta(nextGroupMeta)
    },
    []
  )

  const handleApplySnippet = (snippet: RuleSnippetRecord) => {
    const providerResult = applySnippetProviders(ruleProviders, snippet, library)
    const ruleResult = applySnippetRules(rules, snippet.rules)
    const addedProviders = providerResult.providers.length - ruleProviders.length
    setRuleProviders(providerResult.providers)
    setRules(ruleResult.rules)
    handleSectionYamlError("规则", null)
    handleSectionYamlError("规则集", null)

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

  const handleSaveConfig = async () => {
    if (isSaving || !selectedTemplate) return

    if (activeYamlErrorEntries.length > 0) {
      const [section, message] = activeYamlErrorEntries[0]
      showToast({
        title: `${section} YAML 存在错误`,
        description: message,
        variant: "destructive",
      })
      return
    }

    const trimmedName = configName.trim()
    if (!trimmedName) {
      showToast({ title: "请输入配置名称", description: "配置名称不能为空", variant: "destructive" })
      return
    }

    const generalValidation = validateGeneral(general)
    if (!generalValidation.ok) {
      showToast({
        title: "基础配置校验失败",
        description: generalValidation.errors[0],
        variant: "destructive",
      })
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

    const groupMetaValidation = validateProxyGroupMeta(groupMeta)
    if (!groupMetaValidation.ok) {
      showToast({ title: "分组设置校验失败", description: groupMetaValidation.error, variant: "destructive" })
      return
    }

    const nodeMappingIds = convertToSaveFormat(nodeMapping)

    setIsSaving(true)
    try {
      const res = await fetch("/api/configs", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmedName,
          templateId: selectedTemplate.id,
          nodeMapping: nodeMappingIds,
          groupMeta: groupMetaValidation.value,
          rules: serializeRules(rules),
          ...(hasCompleteProviderIds(ruleProviders)
            ? { ruleProviderIds: ruleProviders.map((p) => p.id as string) }
            : { ruleProviders: serializeRuleProviders(ruleProviders) }),
          dns: serializeDns(dns),
          general: serializeGeneral(general),
        }),
      })

      if (res.ok) {
        setBaselineSnapshot(
          buildConfigSnapshot(
            selectedTemplate.id,
            nodeMapping,
            groupMeta,
            rules,
            ruleProviders,
            dns,
            general
          )
        )
        setIsSaveOpen(false)
        setConfigName("")
        showToast({ title: "保存成功", description: "配置已成功保存", variant: "success" })
        router.push("/generated-configs")
      } else {
        const message = await readErrorMessage(res, `保存失败 (${res.status})`)
        showToast({ title: "保存失败", description: message, variant: "destructive" })
      }
    } catch (error) {
      console.error("保存配置失败:", error)
      showToast({ title: "保存失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setIsSaving(false)
    }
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
    const list: {
      id: string
      name: string
      nodes: ProxyNode[]
      subscriptionId?: string | null
    }[] = []
    if (nodesByGroup["ungrouped"]?.length > 0) {
      list.push({ id: "ungrouped", name: "未分组", nodes: nodesByGroup["ungrouped"] })
    }
    groups.forEach((group) => {
      if (nodesByGroup[group.id]?.length > 0) {
        list.push({
          id: group.id,
          name: group.name,
          nodes: nodesByGroup[group.id],
          subscriptionId: group.subscriptionId,
        })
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

  if (loadError) {
    return (
      <>
        <PageHeader title="配置生成" description="选择模板，拖拽节点生成配置文件" />
        <ErrorState title="加载失败" description={loadError} onRetry={handleRetry} />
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
        setActiveSubName(null)
        handleDragEnd(event)
      }}
      onDragCancel={handleDragCancel}
    >
      <PageHeader title="配置生成" description="选择模板，把节点或远程订阅拖进分组，再保存为配置文件">
        <div className="flex items-center gap-2">
          {hasYamlErrors && <Badge variant="destructive">YAML 有误</Badge>}
          <Button
            size="sm"
            onClick={() => {
              if (activeYamlErrorEntries.length > 0) {
                const [section, message] = activeYamlErrorEntries[0]
                showToast({
                  title: `${section} YAML 存在错误`,
                  description: message,
                  variant: "destructive",
                })
                return
              }
              setIsSaveOpen(true)
            }}
            disabled={!selectedTemplate || isSaving}
          >
            <Save />
            保存配置
          </Button>
        </div>
      </PageHeader>

      <div className="flex flex-col gap-5 lg:flex-row">
        {/* 左侧：节点与代理集（支持拖回，可调整宽度） */}
        <ResizablePanel
          width={nodePoolWidth}
          minWidth={200}
          maxWidth={560}
          onWidthChange={setNodePoolWidth}
        >
          <DroppableNodePool poolGroupList={poolGroupList} subscriptions={subscriptions} />
        </ResizablePanel>

        {/* 右侧：分组配置 + 预览 */}
        <div className="min-w-0 flex-1 space-y-4">
          {/* 模板选择 */}
          <div className="rounded-lg border bg-card shadow-soft">
            <div className="flex items-center gap-2 border-b px-5 py-3.5">
              <span className="text-[13px] font-semibold text-foreground">模板</span>
              {selectedTemplate && <Badge variant="mono">{selectedTemplate.name}</Badge>}
            </div>
            <div className="p-4">
              {templates.length === 0 ? (
                <p className="text-[12px] text-muted-foreground">暂无可用模板，请先在模板管理页创建模板</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {templates.map((template) => {
                    const active = selectedTemplate?.id === template.id
                    return (
                      <button
                        key={template.id}
                        type="button"
                        onClick={() => handleSelectTemplate(template)}
                        aria-pressed={active}
                        className={cn(
                          "flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12px] font-medium transition-colors",
                          active
                            ? "border-primary/40 bg-primary/[0.07] text-foreground"
                            : "border-input bg-card text-muted-foreground hover:border-foreground/20 hover:text-foreground"
                        )}
                      >
                        {template.name}
                        {template.isDefault && (
                          <span className="font-mono text-[10px] uppercase text-muted-foreground">默认</span>
                        )}
                      </button>
                    )
                  })}
                </div>
              )}
            </div>
          </div>

          {/* 各区块配置（支持可视化 / YAML 切换） */}
          {selectedTemplate && (
            <div className="space-y-4">
              <GeneralEditor
                general={general}
                onChange={setGeneral}
                resetEpoch={resetEpoch}
                onYamlErrorChange={handleGeneralYamlError}
              />
              <ProxyGroupsEditor
                nodeMapping={nodeMapping}
                groupMeta={groupMeta}
                nodes={nodes}
                subscriptions={subscriptions}
                rules={rules}
                resetEpoch={resetEpoch}
                onApplyParsed={handleApplyGroupsParsed}
                onAddGroup={() => setIsAddGroupOpen(true)}
                onRemoveNode={handleRemoveNode}
                onRemoveGroup={handleRemoveGroup}
                onRemoveNestedGroup={handleRemoveNestedGroup}
                onRemoveSubscriptionProvider={handleRemoveSubscriptionProvider}
                onRemoveMountedGroup={handleRemoveMountedGroup}
                onEditGroupMeta={(groupName) => setEditingMetaGroup(groupName)}
                onReorderGroups={handleReorderGroups}
                onYamlErrorChange={handleProxyGroupsYamlError}
              />
              <RulesEditor
                rules={rules}
                onChange={setRules}
                ruleTargets={ruleTargets}
                ruleProviderNames={ruleProviderNames}
                snippets={snippets}
                onApplySnippet={handleApplySnippet}
                onSaveSnippet={() => setIsSnippetOpen(true)}
                resetEpoch={resetEpoch}
                onYamlErrorChange={handleRulesYamlError}
              />
              <RuleProvidersEditor
                providers={ruleProviders}
                onChange={setRuleProviders}
                library={library}
                rules={rules}
                resetEpoch={resetEpoch}
                onYamlErrorChange={handleRuleProvidersYamlError}
              />
              <DnsEditor
                dns={dns}
                onChange={setDns}
                resetEpoch={resetEpoch}
                onYamlErrorChange={handleDnsYamlError}
              />
            </div>
          )}

          {/* 配置预览 */}
          <Card>
            <CardHeader className="flex-row items-center gap-2 space-y-0 border-b pb-3">
              <CardTitle className="text-[13px]">配置预览</CardTitle>
              <span className="ml-auto font-mono text-[11px] tabular-nums text-muted-foreground">
                {previewContent ? `${previewContent.split("\n").length} 行` : "—"}
              </span>
            </CardHeader>
            <CardContent className="pt-3 space-y-2">
              {previewWarnings.length > 0 && (
                <div className="space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-[12px] text-amber-700 dark:text-amber-300">
                  {previewWarnings.map((warning) => (
                    <div key={warning} className="flex items-start gap-2">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                      <span>{warning}</span>
                    </div>
                  ))}
                </div>
              )}
              {previewError ? (
                <div className="flex items-start gap-2 rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[12px] leading-relaxed">
                  <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>预览生成失败：{previewError}</span>
                </div>
              ) : (
                <ScrollArea className="h-[300px] rounded-md border bg-muted/30">
                  <pre className="p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap">
                    {previewContent || "选择模板后将显示预览"}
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
        {activeSubName && (
          <div className="flex items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 shadow-overlay">
            <Cloud className="h-3.5 w-3.5 text-sky-500" />
            <span className="text-[12px] font-medium text-foreground">{activeSubName}</span>
          </div>
        )}
      </DragOverlay>

      {/* 保存规则片段对话框 */}
      <Dialog open={isSnippetOpen} onOpenChange={(open) => !isSnippetSaving && setIsSnippetOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>保存为规则片段</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5 py-1">
            <div className="space-y-1.5">
              <label className="text-[13px] font-medium" htmlFor="create-snippet-name">片段名称</label>
              <Input
                id="create-snippet-name"
                placeholder="例如：国内直连 + 兜底代理"
                value={snippetName}
                disabled={isSnippetSaving}
                onChange={(e) => setSnippetName(e.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <label className="text-[13px] font-medium" htmlFor="create-snippet-desc">描述（可选）</label>
              <Input
                id="create-snippet-desc"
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

      {/* 保存配置对话框 */}
      <Dialog open={isSaveOpen} onOpenChange={(open) => !isSaving && setIsSaveOpen(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>保存配置</DialogTitle>
          </DialogHeader>
          <div className="space-y-1.5 py-1">
            <div className="space-y-1.5">
              <label className="text-[13px] font-medium" htmlFor="config-name">配置名称</label>
              <Input
                id="config-name"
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
              保存配置
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 添加分组对话框 */}
      <AddGroupDialog
        key={isAddGroupOpen ? "add-group-open" : "add-group-closed"}
        open={isAddGroupOpen}
        onOpenChange={setIsAddGroupOpen}
        existingGroupNames={Object.keys(nodeMapping)}
        subscriptions={subscriptions}
        onAdd={handleAddGroup}
      />

      {/* 编辑分组策略与筛选正则 */}
      <EditGroupMetaDialog
        key={editingMetaGroup ?? "__none__"}
        open={editingMetaGroup !== null}
        groupName={editingMetaGroup}
        initialMeta={editingMetaGroup ? groupMeta[editingMetaGroup] : undefined}
        onOpenChange={(open) => {
          if (!open) setEditingMetaGroup(null)
        }}
        onSave={(targetGroupName, meta) => {
          setGroupMeta((prev) => ({ ...prev, [targetGroupName]: meta }))
        }}
      />
    </DndContext>
  )
}
