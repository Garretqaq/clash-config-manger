import yaml from "js-yaml"
import type { DragEndEvent } from "@dnd-kit/core"
import { arrayMove } from "@dnd-kit/sortable"
import type {
  ProxyNode,
  NodeMappingValue,
  NodeMappingItem,
  NodeGroupMount,
  SubscriptionProviderMount,
} from "@/lib/types"
import type { RuleItem } from "@/lib/clash-rules"
import { showToast } from "@/components/ui/toast"

export const RESERVED_GROUP_NAMES = new Set(["DIRECT", "REJECT", "REJECT-DROP", "PASS"])

// ============== 提取分组名称 ==============
export function extractGroupNames(content: string): string[] {
  try {
    const parsed = yaml.load(content)
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return []
    }
    const rawGroups = (parsed as Record<string, unknown>)["proxy-groups"]
    if (!Array.isArray(rawGroups)) {
      return []
    }
    const seen = new Set<string>()
    const groups: string[] = []
    for (const group of rawGroups) {
      if (group && typeof group === "object" && !Array.isArray(group)) {
        const rawName = (group as Record<string, unknown>).name
        if (typeof rawName === "string" || typeof rawName === "number") {
          const name = String(rawName).trim()
          if (name && !seen.has(name)) {
            seen.add(name)
            groups.push(name)
          }
        }
      }
    }
    return groups
  } catch {
    return []
  }
}

// ============== 分组级条目（嵌套分组 / 节点池分组整组引用 / 远程订阅代理集） ==============
export function isGroupLevelItem(
  item: NodeMappingValue
): item is { type: "group"; name: string } | NodeGroupMount | SubscriptionProviderMount {
  return (
    typeof item === "object" &&
    item !== null &&
    "type" in item &&
    (item.type === "group" || item.type === "nodeGroup" || item.type === "subscription")
  )
}

// ============== 节点池分组的整组引用 ==============
export function isNodeGroupMount(item: NodeMappingValue): item is NodeGroupMount {
  return (
    typeof item === "object" && item !== null && "type" in item && item.type === "nodeGroup"
  )
}

// ============== 远程订阅代理集挂载 ==============
export function isSubscriptionProviderMount(
  item: NodeMappingValue
): item is SubscriptionProviderMount {
  return (
    typeof item === "object" && item !== null && "type" in item && item.type === "subscription"
  )
}

/** 从分组条目列表安全移除单个普通节点（保留所有分组级条目） */
export function removeNodeFromMappingItems(
  items: NodeMappingValue[] | undefined,
  nodeId: string
): NodeMappingValue[] {
  if (!items || items.length === 0) return []
  return items.filter((item) => isGroupLevelItem(item) || item.id !== nodeId)
}

// ============== 预览节点按 node.id 去重 ==============
export function buildPreviewNodes(
  nodeMapping: Record<string, NodeMappingValue[]>
): ProxyNode[] {
  const uniqueById = new Map<string, ProxyNode>()
  for (const items of Object.values(nodeMapping)) {
    for (const item of items) {
      if (isGroupLevelItem(item)) {
        if (item.type === "nodeGroup") {
          for (const node of item.nodes) {
            if (!uniqueById.has(node.id)) uniqueById.set(node.id, node)
          }
        }
        continue
      }
      if (!uniqueById.has(item.id)) uniqueById.set(item.id, item)
    }
  }
  return Array.from(uniqueById.values())
}

// ============== DFS 环路检测：检查从 startGroup 出发是否可达 targetGroup ==============
export function isGroupReachable(
  startGroup: string,
  targetGroup: string,
  nodeMapping: Record<string, NodeMappingValue[]>
): boolean {
  const visited = new Set<string>()
  const stack: string[] = [startGroup]

  while (stack.length > 0) {
    const current = stack.pop()!
    if (current === targetGroup) {
      return true
    }
    if (visited.has(current)) {
      continue
    }
    visited.add(current)

    const items = nodeMapping[current] || []
    for (const item of items) {
      if (
        typeof item === "object" &&
        item !== null &&
        "type" in item &&
        item.type === "group" &&
        typeof item.name === "string" &&
        !visited.has(item.name)
      ) {
        stack.push(item.name)
      }
    }
  }

  return false
}

// ============== 检查分组引用关系 ==============
export function checkGroupReferences(
  groupName: string,
  nodeMapping: Record<string, NodeMappingValue[]>
): string[] {
  const referencedBy: string[] = []

  for (const [parentGroup, items] of Object.entries(nodeMapping)) {
    const hasReference = items.some(
      (item) =>
        typeof item === "object" &&
        item !== null &&
        "type" in item &&
        item.type === "group" &&
        item.name === groupName
    )
    if (hasReference) {
      referencedBy.push(parentGroup)
    }
  }

  return referencedBy
}

// ============== 检查 rules 中对该分组的引用（返回 1-based 规则行号） ==============
export function checkGroupRuleReferences(
  groupName: string,
  rules: Array<{ target?: string }>
): number[] {
  const indices: number[] = []
  rules.forEach((r, index) => {
    if (r.target === groupName) {
      indices.push(index + 1)
    }
  })
  return indices
}

// ============== 拖拽结束处理器 ==============
export function createHandleDragEnd(
  nodeMapping: Record<string, NodeMappingValue[]>,
  setNodeMapping: React.Dispatch<React.SetStateAction<Record<string, NodeMappingValue[]>>>
) {
  return (event: DragEndEvent) => {
    const { active, over } = event

    if (!over) return

    const activeData = active.data.current as {
      node?: ProxyNode
      groupName?: string
      fromGroup?: boolean
      isGroupCard?: boolean
      nodeGroup?: NodeGroupMount
      subscriptionProvider?: SubscriptionProviderMount
    }
    const overData = over.data.current as {
      node?: ProxyNode
      groupName?: string
      isPool?: boolean
    }

    // 场景0: 将节点池分组整体拖入配置分组
    if (activeData?.nodeGroup && overData?.groupName) {
      const mounted = activeData.nodeGroup
      const targetGroup = overData.groupName
      const targetItems = nodeMapping[targetGroup] || []

      if (targetItems.some((item) => isNodeGroupMount(item) && item.id === mounted.id)) {
        showToast({
          title: "无法操作",
          description: `分组「${mounted.name}」已经在 ${targetGroup} 中`,
          variant: "destructive",
        })
        return
      }

      setNodeMapping((prev) => {
        const currentItems = prev[targetGroup] || []
        const groupLevel = currentItems.filter(isGroupLevelItem)
        const nodes = currentItems.filter(
          (item): item is ProxyNode => !isGroupLevelItem(item)
        )

        return {
          ...prev,
          [targetGroup]: [...groupLevel, mounted, ...nodes],
        }
      })

      showToast({
        title: "添加成功",
        description: `已将分组「${mounted.name}」（${mounted.nodes.length} 个节点）整体加入 ${targetGroup}`,
        variant: "success",
      })
      return
    }

    // 场景0b: 将远程订阅代理集拖入配置分组
    if (activeData?.subscriptionProvider && overData?.groupName) {
      const provider = activeData.subscriptionProvider
      const targetGroup = overData.groupName
      const targetItems = nodeMapping[targetGroup] || []

      if (
        targetItems.some(
          (item) => isSubscriptionProviderMount(item) && item.id === provider.id
        )
      ) {
        showToast({
          title: "无法操作",
          description: `远程订阅「${provider.name}」已经在 ${targetGroup} 中`,
          variant: "destructive",
        })
        return
      }

      setNodeMapping((prev) => {
        const currentItems = prev[targetGroup] || []
        const groupLevel = currentItems.filter(isGroupLevelItem)
        const nodes = currentItems.filter(
          (item): item is ProxyNode => !isGroupLevelItem(item)
        )

        return {
          ...prev,
          [targetGroup]: [...groupLevel, provider, ...nodes],
        }
      })

      showToast({
        title: "添加成功",
        description: `已将远程订阅「${provider.name}」加入 ${targetGroup}`,
        variant: "success",
      })
      return
    }

    // 场景1: 拖拽分组卡片到另一个分组
    if (activeData?.isGroupCard && activeData.groupName && overData?.groupName) {
      const draggedGroup = activeData.groupName
      const targetGroup = overData.groupName

      // 约束检查: 不能拖入自身
      if (draggedGroup === targetGroup) {
        showToast({ title: "无法操作", description: "分组不能嵌套自己", variant: "destructive" })
        return
      }

      // 检查目标分组是否已经包含该分组
      const targetMapping = nodeMapping[targetGroup] || []
      const hasNestedDraggedGroup = targetMapping.some(
        (item) =>
          typeof item === "object" &&
          item !== null &&
          "type" in item &&
          item.type === "group" &&
          item.name === draggedGroup
      )
      if (hasNestedDraggedGroup) {
        showToast({ title: "无法操作", description: "该分组已经在目标分组中", variant: "destructive" })
        return
      }

      // 完整 DFS 环路检测：防止直接或间接循环嵌套（如 A->B->C->A）
      if (isGroupReachable(draggedGroup, targetGroup, nodeMapping)) {
        showToast({
          title: "无法操作",
          description: `将 ${draggedGroup} 嵌套到 ${targetGroup} 会形成循环引用`,
          variant: "destructive",
        })
        return
      }

      // 添加分组引用(排在嵌套分组末尾,节点之前)
      setNodeMapping((prev) => {
        const currentItems = prev[targetGroup] || []
        const groupLevel = currentItems.filter(isGroupLevelItem)
        const nodes = currentItems.filter(
          (item): item is ProxyNode => !isGroupLevelItem(item)
        )

        return {
          ...prev,
          [targetGroup]: [...groupLevel, { type: "group" as const, name: draggedGroup }, ...nodes],
        }
      })

      showToast({
        title: "添加成功",
        description: `已将 ${draggedGroup} 嵌套到 ${targetGroup}`,
        variant: "success",
      })
      return
    }

    // 场景2: 从分组拖回节点池（保留所有分组级条目）
    if (activeData?.fromGroup && activeData?.node && activeData?.groupName && overData?.isPool) {
      const node = activeData.node
      const fromGroup = activeData.groupName

      setNodeMapping((prev) => ({
        ...prev,
        [fromGroup]: removeNodeFromMappingItems(prev[fromGroup], node.id),
      }))

      showToast({
        title: "移除成功",
        description: `已将节点 "${node.name}" 移回节点池`,
        variant: "success",
      })
      return
    }

    // 场景3: 分组内排序
    if (activeData?.node && activeData?.groupName && overData?.groupName) {
      const activeGroup = activeData.groupName
      const overGroup = overData.groupName

      if (activeGroup === overGroup) {
        const items = [...(nodeMapping[activeGroup] || [])]
        const nodes = items.filter((item): item is ProxyNode => !isGroupLevelItem(item))
        const oldIndex = nodes.findIndex((n) => n.id === activeData.node?.id)
        const overNode = overData.node

        if (overNode) {
          const newIndex = nodes.findIndex((n) => n.id === overNode.id)
          if (oldIndex !== -1 && newIndex !== -1) {
            const newNodes = arrayMove(nodes, oldIndex, newIndex)
            const groupLevel = items.filter(isGroupLevelItem)
            setNodeMapping((prev) => ({
              ...prev,
              [activeGroup]: [...groupLevel, ...newNodes],
            }))
          }
        }
        return
      }
    }

    // 场景4: 从节点池拖入分组
    if (activeData?.node && overData?.groupName && !activeData?.fromGroup) {
      const node = activeData.node
      const groupName = overData.groupName

      if (
        nodeMapping[groupName]?.some((item) => !isGroupLevelItem(item) && item.id === node.id)
      ) {
        return
      }

      setNodeMapping((prev) => ({
        ...prev,
        [groupName]: [...(prev[groupName] || []), node],
      }))
    }
  }
}

// ============== 移除节点（保留所有分组级条目） ==============
export function createHandleRemoveNode(
  setNodeMapping: React.Dispatch<React.SetStateAction<Record<string, NodeMappingValue[]>>>
) {
  return (groupName: string, nodeId: string) => {
    setNodeMapping((prev) => ({
      ...prev,
      [groupName]: removeNodeFromMappingItems(prev[groupName], nodeId),
    }))
  }
}

// ============== 调整分组顺序 ==============
export function reorderNodeMapping<T>(
  nodeMapping: Record<string, T>,
  fromIndex: number,
  toIndex: number
): Record<string, T> {
  const keys = Object.keys(nodeMapping)
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex === toIndex ||
    fromIndex < 0 ||
    toIndex < 0 ||
    fromIndex >= keys.length ||
    toIndex >= keys.length
  ) {
    return nodeMapping
  }

  const reorderedKeys = arrayMove(keys, fromIndex, toIndex)
  const next: Record<string, T> = {}
  for (const key of reorderedKeys) {
    next[key] = nodeMapping[key]
  }
  return next
}

export function createHandleReorderGroups(
  setNodeMapping: React.Dispatch<React.SetStateAction<Record<string, NodeMappingValue[]>>>
) {
  return (fromIndex: number, toIndex: number) => {
    setNodeMapping((prev) => reorderNodeMapping(prev, fromIndex, toIndex))
  }
}

// ============== 移除分组 ==============
export function createHandleRemoveGroup(
  nodeMapping: Record<string, NodeMappingValue[]>,
  setNodeMapping: React.Dispatch<React.SetStateAction<Record<string, NodeMappingValue[]>>>,
  rules?: RuleItem[],
  onRemoved?: (groupName: string) => void
) {
  return (groupName: string) => {
    // 1. 检查是否被其他分组嵌套引用
    const references = checkGroupReferences(groupName, nodeMapping)
    if (references.length > 0) {
      showToast({
        title: "无法删除",
        description: `该分组被以下分组引用: ${references.join(", ")}。请先移除引用关系。`,
        variant: "destructive",
      })
      return
    }

    // 2. 检查是否被 rules 中的规则引用
    if (rules && rules.length > 0) {
      const ruleIndices = checkGroupRuleReferences(groupName, rules)
      if (ruleIndices.length > 0) {
        const preview = ruleIndices.slice(0, 5).join("、")
        const suffix = ruleIndices.length > 5 ? ` 等共 ${ruleIndices.length} 条` : ""
        showToast({
          title: "无法删除",
          description: `该分组仍被第 ${preview} 条${suffix}规则引用，请先修改相关规则的目标。`,
          variant: "destructive",
        })
        return
      }
    }

    setNodeMapping((prev) => {
      const newMapping = { ...prev }
      delete newMapping[groupName]
      return newMapping
    })
    onRemoved?.(groupName)

    showToast({ title: "删除成功", description: `分组 ${groupName} 已删除`, variant: "success" })
  }
}

// ============== 移除嵌套分组引用 ==============
export function createHandleRemoveNestedGroup(
  setNodeMapping: React.Dispatch<React.SetStateAction<Record<string, NodeMappingValue[]>>>
) {
  return (parentGroup: string, nestedGroupName: string) => {
    setNodeMapping((prev) => ({
      ...prev,
      [parentGroup]: (prev[parentGroup] || []).filter(
        (item) =>
          !(
            typeof item === "object" &&
            item !== null &&
            "type" in item &&
            item.type === "group" &&
            item.name === nestedGroupName
          )
      ),
    }))

    showToast({
      title: "移除成功",
      description: `已从 ${parentGroup} 中移除 ${nestedGroupName}`,
      variant: "success",
    })
  }
}

// ============== 移除远程订阅代理集 ==============
export function createHandleRemoveSubscriptionProvider(
  setNodeMapping: React.Dispatch<React.SetStateAction<Record<string, NodeMappingValue[]>>>
) {
  return (parentGroup: string, subscriptionId: string, subscriptionName: string) => {
    setNodeMapping((prev) => ({
      ...prev,
      [parentGroup]: (prev[parentGroup] || []).filter(
        (item) => !(isSubscriptionProviderMount(item) && item.id === subscriptionId)
      ),
    }))

    showToast({
      title: "移除成功",
      description: `已从 ${parentGroup} 中移除订阅「${subscriptionName}」`,
      variant: "success",
    })
  }
}

// ============== 分离嵌套分组、订阅代理集、整组挂载和普通节点 ==============
export function separateNestedGroupsAndNodes(
  items: NodeMappingValue[],
  allNodeMapping: Record<string, NodeMappingValue[]>
): {
  nestedGroups: Array<{ name: string; nodes: ProxyNode[]; providerNames: string[] }>
  subscriptionProviders: SubscriptionProviderMount[]
  mountedGroups: NodeGroupMount[]
  nodes: ProxyNode[]
} {
  const nestedGroups = items
    .filter(
      (item): item is { type: "group"; name: string } =>
        typeof item === "object" && item !== null && "type" in item && item.type === "group"
    )
    .map((groupRef) => {
      const childItems = allNodeMapping[groupRef.name] || []
      // 汇总子分组里的普通单节点与整组引用展开后的节点（按 id 去重）
      const uniqueNodes = new Map<string, ProxyNode>()
      const providerNames: string[] = []
      const seenProviders = new Set<string>()

      for (const child of childItems) {
        if (isSubscriptionProviderMount(child)) {
          if (!seenProviders.has(child.id)) {
            seenProviders.add(child.id)
            providerNames.push(child.name)
          }
          continue
        }
        if (isNodeGroupMount(child)) {
          for (const node of child.nodes) {
            if (!uniqueNodes.has(node.id)) uniqueNodes.set(node.id, node)
          }
          continue
        }
        if (!isGroupLevelItem(child) && !uniqueNodes.has(child.id)) {
          uniqueNodes.set(child.id, child)
        }
      }

      return {
        name: groupRef.name,
        nodes: Array.from(uniqueNodes.values()),
        providerNames,
      }
    })

  const subscriptionProviders = items.filter(
    (item): item is SubscriptionProviderMount => isSubscriptionProviderMount(item)
  )

  const mountedGroups = items.filter((item): item is NodeGroupMount => isNodeGroupMount(item))

  const nodes = items.filter((item): item is ProxyNode => !isGroupLevelItem(item))

  return { nestedGroups, subscriptionProviders, mountedGroups, nodes }
}

// ============== 移除整组挂载 ==============
export function createHandleRemoveMountedGroup(
  setNodeMapping: React.Dispatch<React.SetStateAction<Record<string, NodeMappingValue[]>>>
) {
  return (parentGroup: string, nodeGroupId: string, nodeGroupName: string) => {
    setNodeMapping((prev) => ({
      ...prev,
      [parentGroup]: (prev[parentGroup] || []).filter(
        (item) => !(isNodeGroupMount(item) && item.id === nodeGroupId)
      ),
    }))

    showToast({
      title: "移除成功",
      description: `已从 ${parentGroup} 中移除分组「${nodeGroupName}」`,
      variant: "success",
    })
  }
}

// ============== 转换为保存格式 ==============
export function convertToSaveFormat(
  nodeMapping: Record<string, NodeMappingValue[]>
): Record<string, NodeMappingItem[]> {
  const nodeMappingIds: Record<string, NodeMappingItem[]> = {}

  for (const [groupName, items] of Object.entries(nodeMapping)) {
    nodeMappingIds[groupName] = items
      .map((item): NodeMappingItem | "" => {
        if (isGroupLevelItem(item)) {
          if (item.type === "group") return { type: "group", name: item.name }
          if (item.type === "subscription") return { type: "subscription", id: item.id }
          return { type: "nodeGroup", id: item.id }
        }
        return item.id
      })
      .filter((item): item is NodeMappingItem => Boolean(item))
  }

  return nodeMappingIds
}

// ============== 生成分组 use 映射（供预览和 YAML 生成） ==============
export function generateUseMapping(
  nodeMapping: Record<string, NodeMappingValue[]>,
  providerKeyBySubId: Map<string, string>
): Record<string, string[]> {
  const result: Record<string, string[]> = {}

  for (const [groupName, items] of Object.entries(nodeMapping)) {
    const keys: string[] = []
    const seen = new Set<string>()
    for (const item of items) {
      if (!isSubscriptionProviderMount(item)) continue
      const key = providerKeyBySubId.get(item.id)
      if (!key || seen.has(key)) continue
      seen.add(key)
      keys.push(key)
    }
    result[groupName] = keys
  }

  return result
}

// ============== 生成节点名称映射(用于预览和YAML生成) ==============
export function generateNodeMappingNames(
  nodeMapping: Record<string, NodeMappingValue[]>
): Record<string, string[]> {
  const nodeMappingNames: Record<string, string[]> = {}

  for (const [groupName, items] of Object.entries(nodeMapping)) {
    const names: string[] = []
    const seen = new Set<string>()

    for (const item of items) {
      if (isGroupLevelItem(item)) {
        if (item.type === "group") {
          names.push(item.name)
          continue
        }
        if (item.type === "subscription") {
          // 远程订阅代理集通过 use 字段引用，不进 proxies 列表
          continue
        }
        // 整组引用：展开为该分组当前的全部节点（按节点 id 去重）
        for (const node of item.nodes) {
          if (seen.has(node.id)) continue
          seen.add(node.id)
          names.push(node.name)
        }
        continue
      }

      if (seen.has(item.id)) continue
      seen.add(item.id)
      names.push(item.name)
    }

    nodeMappingNames[groupName] = names
  }

  return nodeMappingNames
}
