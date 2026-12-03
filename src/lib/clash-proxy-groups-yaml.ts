import yaml from 'js-yaml'
import type {
  NodeGroupMount,
  NodeMappingValue,
  ProxyNode,
  Subscription,
  SubscriptionProviderMount,
} from './types'
import {
  DEFAULT_PROVIDER_INTERVAL,
  KNOWN_PROXY_GROUP_KEYS,
  PROXY_GROUP_TYPES,
  RESERVED_POLICY_NAMES,
  buildProxyProvidersMap,
  validateProxyGroupMeta,
  type ProxyGroupMeta,
  type ProxyGroupType,
  type SubscriptionProviderInput,
} from './clash-proxy-providers'
import type { RuleItem } from './clash-rules'
import {
  dumpYamlSection,
  formatYamlParseError,
  isYamlPlainObject,
  unwrapSingleSectionKey,
} from './clash-yaml-utils'

const PROXY_GROUP_TYPE_SET = new Set<string>(PROXY_GROUP_TYPES)

function isGroupRef(item: NodeMappingValue): item is { type: 'group'; name: string } {
  return typeof item === 'object' && item !== null && 'type' in item && item.type === 'group'
}

function isNodeGroupMount(item: NodeMappingValue): item is NodeGroupMount {
  return typeof item === 'object' && item !== null && 'type' in item && item.type === 'nodeGroup'
}

function isSubscriptionMount(item: NodeMappingValue): item is SubscriptionProviderMount {
  return (
    typeof item === 'object' && item !== null && 'type' in item && item.type === 'subscription'
  )
}

function toSubscriptionProviderInput(s: Subscription): SubscriptionProviderInput {
  return {
    id: s.id,
    name: s.name,
    url: s.url,
    enabled: s.enabled,
    providerToken: s.providerToken,
    relayUrl: s.relayUrl,
    proxyMode: s.proxyMode ?? 'direct',
    interval: s.interval ?? DEFAULT_PROVIDER_INTERVAL,
    namePrefix: s.namePrefix ?? '',
    filter: s.filter ?? '',
    excludeFilter: s.excludeFilter ?? '',
  }
}

function toSubscriptionMount(s: Subscription): SubscriptionProviderMount {
  return {
    type: 'subscription',
    id: s.id,
    name: s.name,
    proxyMode: s.proxyMode === 'relay' || !s.url?.trim() ? 'relay' : 'direct',
    enabled: s.enabled,
    namePrefix: s.namePrefix,
  }
}

/**
 * 按当前分组映射与订阅列表构造 proxy-groups 区块的 YAML 文本
 */
export function serializeProxyGroupsYaml(
  nodeMapping: Record<string, NodeMappingValue[]>,
  groupMeta: Record<string, ProxyGroupMeta>,
  subscriptions: Subscription[]
): string {
  const groupNames = Object.keys(nodeMapping)
  if (groupNames.length === 0) return ''

  const subById = new Map(subscriptions.map((s) => [s.id, s]))
  const referencedSubIds = Array.from(
    new Set(
      Object.values(nodeMapping)
        .flat()
        .filter(isSubscriptionMount)
        .map((item) => item.id)
    )
  )
  const referencedSubs = referencedSubIds
    .map((id) => subById.get(id))
    .filter((s): s is Subscription => Boolean(s))
    .map(toSubscriptionProviderInput)

  const { providerKeyBySubId } = buildProxyProvidersMap(referencedSubs)

  const groups = groupNames.map((groupName) => {
    const items = nodeMapping[groupName] || []
    const meta = groupMeta[groupName]
    const type: ProxyGroupType = meta?.type ?? 'select'

    const proxies: string[] = []
    const seenNodeIds = new Set<string>()
    const use: string[] = []
    const seenUse = new Set<string>()

    for (const item of items) {
      if (isGroupRef(item)) {
        proxies.push(item.name)
        continue
      }
      if (isSubscriptionMount(item)) {
        const key = providerKeyBySubId.get(item.id)
        if (key && !seenUse.has(key)) {
          seenUse.add(key)
          use.push(key)
        }
        continue
      }
      if (isNodeGroupMount(item)) {
        for (const node of item.nodes) {
          if (seenNodeIds.has(node.id)) continue
          seenNodeIds.add(node.id)
          proxies.push(node.name)
        }
        continue
      }
      if (!seenNodeIds.has(item.id)) {
        seenNodeIds.add(item.id)
        proxies.push(item.name)
      }
    }

    const entry: Record<string, unknown> = {
      name: groupName,
      type,
    }

    if (type !== 'select') {
      if (meta?.url?.trim()) entry.url = meta.url.trim()
      if (meta?.interval !== undefined && meta.interval > 0) entry.interval = meta.interval
      if (type === 'url-test' && meta?.tolerance !== undefined) entry.tolerance = meta.tolerance
      if (type === 'load-balance' && meta?.strategy?.trim()) {
        entry.strategy = meta.strategy.trim()
      }
    }

    if (meta?.filter?.trim()) entry.filter = meta.filter.trim()
    if (meta?.excludeFilter?.trim()) entry['exclude-filter'] = meta.excludeFilter.trim()

    if (meta?.extra) {
      for (const [k, v] of Object.entries(meta.extra)) {
        if (!KNOWN_PROXY_GROUP_KEYS.has(k) && v !== undefined) {
          entry[k] = v
        }
      }
    }

    if (use.length > 0) {
      entry.use = use
    }

    const hasIncludeAll =
      entry['include-all'] === true ||
      entry['include-all-proxies'] === true ||
      entry['include-all-providers'] === true

    if (proxies.length > 0) {
      entry.proxies = proxies
    } else if (use.length === 0 && !hasIncludeAll) {
      // 保留空分组的显式空数组，避免与含成员分组产生差异或误写入 DIRECT
      entry.proxies = []
    }

    return entry
  })

  return dumpYamlSection(groups)
}

interface ParsedGroupDraft {
  name: string
  meta: ProxyGroupMeta
  rawProxies: string[]
  rawUse: string[]
}

function detectYamlGroupCycle(
  nodeMapping: Record<string, NodeMappingValue[]>
): string[] | null {
  const groupNames = new Set(Object.keys(nodeMapping))
  const state = new Map<string, number>()

  const dfs = (group: string, path: string[]): string[] | null => {
    state.set(group, 1)
    const items = nodeMapping[group] ?? []
    for (const item of items) {
      if (isGroupRef(item)) {
        const target = item.name
        if (!groupNames.has(target)) continue
        const targetState = state.get(target) ?? 0
        if (targetState === 1) {
          return [...path, target]
        }
        if (targetState === 0) {
          const cycle = dfs(target, [...path, target])
          if (cycle) return cycle
        }
      }
    }
    state.set(group, 2)
    return null
  }

  for (const group of Object.keys(nodeMapping)) {
    if ((state.get(group) ?? 0) === 0) {
      const cycle = dfs(group, [group])
      if (cycle) return cycle
    }
  }
  return null
}

function parseStringOrNumberList(
  raw: unknown,
  groupName: string,
  fieldName: string
): { ok: true; values: string[] } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, values: [] }
  }
  if (!Array.isArray(raw)) {
    return { ok: false, error: `分组「${groupName}」的 ${fieldName} 必须是列表` }
  }
  const values: string[] = []
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i]
    if (typeof item !== 'string' && typeof item !== 'number') {
      return {
        ok: false,
        error: `分组「${groupName}」的 ${fieldName} 第 ${i + 1} 项必须是字符串`,
      }
    }
    const trimmed = String(item).trim()
    if (!trimmed) {
      return {
        ok: false,
        error: `分组「${groupName}」的 ${fieldName} 第 ${i + 1} 项不能为空`,
      }
    }
    values.push(trimmed)
  }
  return { ok: true, values }
}

function buildSubscriptionKeyLookup(
  subscriptions: Subscription[],
  prevNodeMapping: Record<string, NodeMappingValue[]>
): Map<string, Subscription> {
  const lookup = new Map<string, Subscription>()
  const subById = new Map(subscriptions.map((s) => [s.id, s]))

  // 1. 先按现有映射的挂载顺序复用 buildProxyProvidersMap 的键名（含同名消歧）
  const prevSubIds = Array.from(
    new Set(
      Object.values(prevNodeMapping)
        .flat()
        .filter(isSubscriptionMount)
        .map((item) => item.id)
    )
  )
  const prevSubs = prevSubIds
    .map((id) => subById.get(id))
    .filter((s): s is Subscription => Boolean(s && s.enabled))
    .map(toSubscriptionProviderInput)

  const { providerKeyBySubId } = buildProxyProvidersMap(prevSubs)
  providerKeyBySubId.forEach((key, subId) => {
    const sub = subById.get(subId)
    if (sub) lookup.set(key, sub)
  })

  // 2. 再补充全部已启用订阅的默认名称与短 ID 消歧别名
  for (const sub of subscriptions) {
    if (!sub.enabled) continue
    const baseKey = sub.name.trim() || `sub-${sub.id.slice(-4)}`
    if (!lookup.has(baseKey)) {
      lookup.set(baseKey, sub)
    }
    const disambigKey = `${baseKey}-${sub.id.slice(-4)}`
    if (!lookup.has(disambigKey)) {
      lookup.set(disambigKey, sub)
    }
  }

  return lookup
}

interface MountSliceCandidate {
  mount: NodeGroupMount
  sliceNames: string[]
}

function extractPrevMountSlices(
  prevItems: NodeMappingValue[] | undefined
): MountSliceCandidate[] {
  if (!prevItems || prevItems.length === 0) return []
  const candidates: MountSliceCandidate[] = []
  const seenIds = new Set<string>()

  for (const item of prevItems) {
    if (isGroupRef(item) || isSubscriptionMount(item)) continue
    if (isNodeGroupMount(item)) {
      const sliceNames: string[] = []
      for (const node of item.nodes) {
        if (seenIds.has(node.id)) continue
        seenIds.add(node.id)
        sliceNames.push(node.name)
      }
      if (sliceNames.length > 0) {
        candidates.push({ mount: item, sliceNames })
      }
      continue
    }
    seenIds.add(item.id)
  }

  return candidates
}

function sliceMatchesAt(
  rawProxies: string[],
  startIndex: number,
  sliceNames: string[]
): boolean {
  if (startIndex + sliceNames.length > rawProxies.length) return false
  for (let i = 0; i < sliceNames.length; i++) {
    if (rawProxies[startIndex + i] !== sliceNames[i]) return false
  }
  return true
}

export interface ParseProxyGroupsYamlContext {
  nodes: ProxyNode[]
  subscriptions: Subscription[]
  prevNodeMapping: Record<string, NodeMappingValue[]>
  prevGroupMeta: Record<string, ProxyGroupMeta>
  rules?: RuleItem[]
}

export type ParseProxyGroupsYamlResult =
  | {
      ok: true
      nodeMapping: Record<string, NodeMappingValue[]>
      groupMeta: Record<string, ProxyGroupMeta>
      warnings: string[]
    }
  | { ok: false; error: string }

/**
 * 解析并校验 proxy-groups YAML 文本，还原为 nodeMapping 与 groupMeta
 */
export function parseProxyGroupsYaml(
  text: string,
  context: ParseProxyGroupsYamlContext
): ParseProxyGroupsYamlResult {
  if (!text.trim()) {
    const warnings = collectRemovedGroupRuleWarnings(
      new Set(),
      context.rules,
      context.prevNodeMapping
    )
    return { ok: true, nodeMapping: {}, groupMeta: {}, warnings }
  }

  let doc: unknown
  try {
    doc = yaml.load(text)
  } catch (error) {
    return { ok: false, error: formatYamlParseError(error) }
  }

  if (doc === undefined || doc === null) {
    const warnings = collectRemovedGroupRuleWarnings(
      new Set(),
      context.rules,
      context.prevNodeMapping
    )
    return { ok: true, nodeMapping: {}, groupMeta: {}, warnings }
  }

  const { unwrapped, value: maybeGroups } = unwrapSingleSectionKey(doc, 'proxy-groups')
  if (unwrapped && (maybeGroups === undefined || maybeGroups === null)) {
    const warnings = collectRemovedGroupRuleWarnings(
      new Set(),
      context.rules,
      context.prevNodeMapping
    )
    return { ok: true, nodeMapping: {}, groupMeta: {}, warnings }
  }

  if (!Array.isArray(maybeGroups)) {
    return { ok: false, error: '分组配置 YAML 必须是数组（或 proxy-groups: 列表）' }
  }

  // 第一遍：结构、字段类型、重名与元数据校验
  const drafts: ParsedGroupDraft[] = []
  const groupNameSet = new Set<string>()
  const rawMetaMap: Record<string, unknown> = {}

  for (let i = 0; i < maybeGroups.length; i++) {
    const rawGroup = maybeGroups[i]
    if (!isYamlPlainObject(rawGroup)) {
      return { ok: false, error: `第 ${i + 1} 个分组配置必须是对象` }
    }

    const rawName = rawGroup.name
    const name =
      typeof rawName === 'string' || typeof rawName === 'number'
        ? String(rawName).trim()
        : ''
    if (!name) {
      return { ok: false, error: `第 ${i + 1} 个分组缺少有效的 name` }
    }
    if (RESERVED_POLICY_NAMES.has(name)) {
      return { ok: false, error: `分组名称不能使用内置策略名「${name}」` }
    }
    if (groupNameSet.has(name)) {
      return { ok: false, error: `存在重复的分组名称：「${name}」` }
    }
    groupNameSet.add(name)

    const rawType = typeof rawGroup.type === 'string' ? rawGroup.type.trim() : ''
    if (!PROXY_GROUP_TYPE_SET.has(rawType)) {
      return {
        ok: false,
        error: `分组「${name}」缺少有效的 type（可选 ${PROXY_GROUP_TYPES.join(' / ')}）`,
      }
    }

    // 在调用 validateProxyGroupMeta 前拦截 boolean 隐式转数字或对象字段
    for (const numKey of ['interval', 'tolerance'] as const) {
      if (numKey in rawGroup && rawGroup[numKey] !== undefined && rawGroup[numKey] !== null) {
        const val = rawGroup[numKey]
        if (typeof val !== 'number' && typeof val !== 'string') {
          return { ok: false, error: `分组「${name}」的 ${numKey} 必须是数字` }
        }
      }
    }
    for (const strKey of ['url', 'strategy', 'filter', 'exclude-filter'] as const) {
      if (strKey in rawGroup && rawGroup[strKey] !== undefined && rawGroup[strKey] !== null) {
        if (typeof rawGroup[strKey] !== 'string') {
          return { ok: false, error: `分组「${name}」的 ${strKey} 必须是字符串` }
        }
      }
    }

    const rawMeta: Record<string, unknown> = { type: rawType }
    if (rawGroup.url !== undefined && rawGroup.url !== null) rawMeta.url = rawGroup.url
    if (rawGroup.interval !== undefined && rawGroup.interval !== null) {
      rawMeta.interval = rawGroup.interval
    }
    if (rawGroup.tolerance !== undefined && rawGroup.tolerance !== null) {
      rawMeta.tolerance = rawGroup.tolerance
    }
    if (rawGroup.strategy !== undefined && rawGroup.strategy !== null) {
      rawMeta.strategy = rawGroup.strategy
    }
    if (rawGroup.filter !== undefined && rawGroup.filter !== null) {
      rawMeta.filter = rawGroup.filter
    }
    if (rawGroup['exclude-filter'] !== undefined && rawGroup['exclude-filter'] !== null) {
      rawMeta.excludeFilter = rawGroup['exclude-filter']
    }

    const extra: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(rawGroup)) {
      if (!KNOWN_PROXY_GROUP_KEYS.has(k) && v !== undefined) {
        extra[k] = v
      }
    }
    if (Object.keys(extra).length > 0) {
      rawMeta.extra = extra
    }

    rawMetaMap[name] = rawMeta

    const proxiesRes = parseStringOrNumberList(rawGroup.proxies, name, 'proxies')
    if (!proxiesRes.ok) return proxiesRes
    const useRes = parseStringOrNumberList(rawGroup.use, name, 'use')
    if (!useRes.ok) return useRes

    drafts.push({
      name,
      meta: { type: rawType as ProxyGroupType },
      rawProxies: proxiesRes.values,
      rawUse: useRes.values,
    })
  }

  const metaValidation = validateProxyGroupMeta(rawMetaMap)
  if (!metaValidation.ok) {
    return { ok: false, error: metaValidation.error }
  }
  const nextGroupMeta = metaValidation.value

  // 第二遍：解析 use 订阅引用与 proxies 成员引用
  const subByKey = buildSubscriptionKeyLookup(context.subscriptions, context.prevNodeMapping)
  const nodesByName = new Map<string, ProxyNode[]>()
  for (const node of context.nodes) {
    const list = nodesByName.get(node.name)
    if (list) list.push(node)
    else nodesByName.set(node.name, [node])
  }

  // 全局已选节点 ID 集合（用于同名节点消歧优先还原原 ID）
  const prevGlobalNodeIds = new Set<string>()
  for (const items of Object.values(context.prevNodeMapping)) {
    for (const item of items) {
      if (isNodeGroupMount(item)) {
        for (const n of item.nodes) prevGlobalNodeIds.add(n.id)
      } else if (!isGroupRef(item) && !isSubscriptionMount(item)) {
        prevGlobalNodeIds.add(item.id)
      }
    }
  }

  const nextNodeMapping: Record<string, NodeMappingValue[]> = {}
  const warnings: string[] = []
  const seenWarnings = new Set<string>()
  const pushWarning = (msg: string) => {
    if (!seenWarnings.has(msg)) {
      seenWarnings.add(msg)
      warnings.push(msg)
    }
  }

  for (const draft of drafts) {
    const groupName = draft.name
    const prevItems = context.prevNodeMapping[groupName]
    const prevGroupNodeIds = new Set<string>()
    if (prevItems) {
      for (const item of prevItems) {
        if (isNodeGroupMount(item)) {
          for (const n of item.nodes) prevGroupNodeIds.add(n.id)
        } else if (!isGroupRef(item) && !isSubscriptionMount(item)) {
          prevGroupNodeIds.add(item.id)
        }
      }
    }

    const resolvedItems: NodeMappingValue[] = []
    const seenSubIds = new Set<string>()
    const seenGroupRefs = new Set<string>()
    const seenNodeIds = new Set<string>()
    const seenMountIds = new Set<string>()

    // 1. 解析 use（远程订阅代理集）
    for (const key of draft.rawUse) {
      const sub = subByKey.get(key)
      if (!sub || !sub.enabled) {
        return {
          ok: false,
          error: `分组「${groupName}」的 use 引用了不存在或未启用的订阅代理集：「${key}」`,
        }
      }
      if (!seenSubIds.has(sub.id)) {
        seenSubIds.add(sub.id)
        resolvedItems.push(toSubscriptionMount(sub))
      }
    }

    // 2. 解析 proxies（智能保留整组引用 + 嵌套分组/内置策略/节点）
    const prevMountCandidates = extractPrevMountSlices(prevItems)
    let idx = 0
    while (idx < draft.rawProxies.length) {
      const matchedCandidate = prevMountCandidates.find(
        (candidate) =>
          !seenMountIds.has(candidate.mount.id) &&
          // 确保切片中的名称不会被新分组名/内置策略名抢占
          !candidate.sliceNames.some(
            (n) => groupNameSet.has(n) || RESERVED_POLICY_NAMES.has(n)
          ) &&
          sliceMatchesAt(draft.rawProxies, idx, candidate.sliceNames)
      )

      if (matchedCandidate) {
        seenMountIds.add(matchedCandidate.mount.id)
        for (const node of matchedCandidate.mount.nodes) {
          seenNodeIds.add(node.id)
        }
        resolvedItems.push(matchedCandidate.mount)
        idx += matchedCandidate.sliceNames.length
        continue
      }

      const proxyName = draft.rawProxies[idx]
      idx += 1

      if (groupNameSet.has(proxyName) || RESERVED_POLICY_NAMES.has(proxyName)) {
        if (!seenGroupRefs.has(proxyName)) {
          seenGroupRefs.add(proxyName)
          resolvedItems.push({ type: 'group', name: proxyName })
        }
        continue
      }

      const candidates = nodesByName.get(proxyName)
      if (!candidates || candidates.length === 0) {
        return {
          ok: false,
          error: `分组「${groupName}」的 proxies 引用了不存在的节点或分组：「${proxyName}」`,
        }
      }

      let chosen: ProxyNode
      if (candidates.length === 1) {
        chosen = candidates[0]
      } else {
        chosen =
          candidates.find((n) => prevGroupNodeIds.has(n.id)) ??
          candidates.find((n) => prevGlobalNodeIds.has(n.id)) ??
          candidates[0]
        pushWarning(
          `分组「${groupName}」中的「${proxyName}」存在 ${candidates.length} 个同名节点，已保留其一`
        )
      }

      if (!seenNodeIds.has(chosen.id)) {
        seenNodeIds.add(chosen.id)
        resolvedItems.push(chosen)
      }
    }

    nextNodeMapping[groupName] = resolvedItems
  }

  const cycle = detectYamlGroupCycle(nextNodeMapping)
  if (cycle) {
    return { ok: false, error: `分组引用存在循环：${cycle.join(' -> ')}` }
  }

  for (const w of collectRemovedGroupRuleWarnings(
    groupNameSet,
    context.rules,
    context.prevNodeMapping
  )) {
    pushWarning(w)
  }

  return {
    ok: true,
    nodeMapping: nextNodeMapping,
    groupMeta: nextGroupMeta,
    warnings,
  }
}

function collectRemovedGroupRuleWarnings(
  nextGroupNames: Set<string>,
  rules: RuleItem[] | undefined,
  prevNodeMapping: Record<string, NodeMappingValue[]>
): string[] {
  if (!rules || rules.length === 0) return []
  const prevGroupNames = new Set(Object.keys(prevNodeMapping))
  const removedTargets = new Map<string, number>()

  for (const rule of rules) {
    const target = (rule.target ?? '').trim()
    if (!target || RESERVED_POLICY_NAMES.has(target)) continue
    if (!nextGroupNames.has(target) && prevGroupNames.has(target)) {
      removedTargets.set(target, (removedTargets.get(target) ?? 0) + 1)
    }
  }

  const warnings: string[] = []
  removedTargets.forEach((count, name) => {
    warnings.push(`规则中仍有 ${count} 条引用了已移除的分组「${name}」，保存前请同步修改规则`)
  })
  return warnings
}
