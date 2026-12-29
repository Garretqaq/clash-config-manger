import { nanoid } from 'nanoid'
import { prisma } from './db'
import { ClashGenerator } from './clash-generator'
import {
  parseRules,
  parseRulesList,
  serializeRules,
  validateRules,
  type RuleItem,
} from './clash-rules'
import {
  parseRuleProviders,
  parseRuleProvidersMap,
  serializeRuleProviders,
  validateRuleProviders,
  type RuleProviderItem,
} from './clash-rule-providers'
import {
  buildProxyProvidersMap,
  extractRelayBaseUrlFromContent,
  findConflictingProxyNames,
  findDuplicateProxyNames,
  validateProxyGroupMeta,
  type ProxyGroupMeta,
} from './clash-proxy-providers'
import { validateDns, type DnsConfig } from './clash-dns'
import { serializeGeneral, validateGeneral, type GeneralConfig } from './clash-general'
import { parsePermissions, shouldMaskSubscriptionUrls } from './permissions'
import { hasSubscriptionUrls } from './subscription-urls'
import type { NodeMappingItem } from './types'

export { findConflictingProxyNames, findDuplicateProxyNames }

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

export function safeParseJsonObject(
  raw: unknown,
  fallback: Record<string, unknown> = {}
): Record<string, unknown> {
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  try {
    const parsed = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : fallback
  } catch {
    return fallback
  }
}

export function validateNodeMapping(
  raw: unknown
): Record<string, NodeMappingItem[]> | null {
  if (!isPlainObject(raw)) return null
  const result: Record<string, NodeMappingItem[]> = {}

  for (const [groupName, items] of Object.entries(raw)) {
    if (!groupName.trim() || !Array.isArray(items)) return null
    const cleanItems: NodeMappingItem[] = []
    for (const item of items) {
      if (typeof item === 'string') {
        if (!item.trim()) return null
        cleanItems.push(item)
      } else if (
        isPlainObject(item) &&
        item.type === 'group' &&
        typeof item.name === 'string' &&
        item.name.trim() !== ''
      ) {
        cleanItems.push({ type: 'group', name: item.name })
      } else if (
        isPlainObject(item) &&
        item.type === 'nodeGroup' &&
        typeof item.id === 'string' &&
        item.id.trim() !== ''
      ) {
        cleanItems.push({ type: 'nodeGroup', id: item.id })
      } else if (
        isPlainObject(item) &&
        item.type === 'subscription' &&
        typeof item.id === 'string' &&
        item.id.trim() !== ''
      ) {
        cleanItems.push({ type: 'subscription', id: item.id })
      } else {
        return null
      }
    }
    result[groupName] = cleanItems
  }

  return result
}

/** 节点池分组的整组引用（展开后是该分组的全部节点） */
export function isNodeGroupRef(
  item: NodeMappingItem
): item is { type: 'nodeGroup'; id: string } {
  return typeof item === 'object' && item !== null && item.type === 'nodeGroup'
}

/** 远程订阅引用（展开为 Mihomo proxy-provider 键名写入分组的 use） */
export function isSubscriptionRef(
  item: NodeMappingItem
): item is { type: 'subscription'; id: string } {
  return typeof item === 'object' && item !== null && item.type === 'subscription'
}

export interface NodeGroupSnapshot {
  id: string
  name: string
  nodes: Array<{ id: string; name: string }>
}

/**
 * DFS 检测分组引用是否存在环路（DAG 校验）
 */
export function detectGroupCycle(
  nodeMapping: Record<string, NodeMappingItem[]>
): string[] | null {
  const groupNames = new Set(Object.keys(nodeMapping))
  // 0 = 未访问, 1 = 访问中, 2 = 已完成
  const state = new Map<string, number>()

  const dfs = (group: string, path: string[]): string[] | null => {
    state.set(group, 1)
    const items = nodeMapping[group] ?? []
    for (const item of items) {
      if (typeof item === 'object' && item.type === 'group') {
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

export interface ResolvedProxies {
  proxies: ReturnType<typeof ClashGenerator.generateProxies>
  nodeNameMapping: Record<string, string[]>
  useMapping: Record<string, string[]>
  proxyProviders: Record<string, object>
  /** 不同节点使用了相同 name 的情况（生成出的 YAML 会非法） */
  duplicateProxyNames: DuplicateProxyName[]
}

/**
 * 按 nodeMapping 计算每个 proxy-group 的成员名列表。
 * `{type:'nodeGroup'}` 在此展开为该分组的全部节点（按分组内顺序）；
 * `{type:'subscription'}` 归属 use 段，此处跳过；
 * 同一节点既被单独选中、又被整体分组带入时按节点 id 去重，保留首次出现的位置。
 */
export function buildNodeNameMapping(
  nodeMapping: Record<string, NodeMappingItem[]>,
  nodeNames: Map<string, string>,
  nodeGroups: Map<string, NodeGroupSnapshot>
): Record<string, string[]> {
  const result: Record<string, string[]> = {}

  for (const [groupName, items] of Object.entries(nodeMapping)) {
    const names: string[] = []
    const seen = new Set<string>()

    for (const item of items) {
      if (typeof item === 'string') {
        const name = nodeNames.get(item)
        if (!name || seen.has(item)) continue
        seen.add(item)
        names.push(name)
        continue
      }

      if (item.type === 'group') {
        names.push(item.name)
        continue
      }

      if (item.type === 'subscription') {
        continue
      }

      const snapshot = nodeGroups.get(item.id)
      if (!snapshot) continue
      for (const node of snapshot.nodes) {
        const name = nodeNames.get(node.id)
        if (!name || seen.has(node.id)) continue
        seen.add(node.id)
        names.push(name)
      }
    }

    result[groupName] = names
  }

  return result
}

/**
 * 按 nodeMapping 与 providerKeysBySubId 计算每个 proxy-group 的 use 列表（保序去重）
 */
export function buildUseMapping(
  nodeMapping: Record<string, NodeMappingItem[]>,
  providerKeysBySubId: Map<string, string | string[]>
): Record<string, string[]> {
  const result: Record<string, string[]> = {}

  for (const [groupName, items] of Object.entries(nodeMapping)) {
    const keys: string[] = []
    const seen = new Set<string>()

    for (const item of items) {
      if (!isSubscriptionRef(item)) continue
      const entry = providerKeysBySubId.get(item.id)
      if (!entry) continue
      const list = Array.isArray(entry) ? entry : [entry]
      for (const key of list) {
        if (!key || seen.has(key)) continue
        seen.add(key)
        keys.push(key)
      }
    }

    result[groupName] = keys
  }

  return result
}

export interface DuplicateProxyName {
  name: string
  /** 重名节点各自来自的节点池分组名（无归属时为「未分组」） */
  sources: string[]
}

/** 将重名列表格式化为可展示的错提示（带来源分组，便于定位改名） */
export function formatDuplicateNamesMessage(duplicates: DuplicateProxyName[]): string {
  const preview = duplicates
    .slice(0, 5)
    .map(({ name, sources }) =>
      sources.length > 0 ? `「${name}」（${sources.join('、')}）` : `「${name}」`
    )
    .join('、')
  const suffix = duplicates.length > 5 ? ` 等 ${duplicates.length} 个` : ''
  return `节点名重复：${preview}${suffix}，请先在节点页改名后再保存`
}

export function resolveEffectiveBaseUrl(baseUrl?: string, existingContent?: string): string {
  if (baseUrl && baseUrl.trim()) {
    return baseUrl.trim().replace(/\/+$/, '')
  }

  const configured = (process.env.APP_URL || process.env.NEXTAUTH_URL || '').trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin
      }
    } catch {
      // 忽略格式无效的环境变量 URL
    }
  }

  const fromContent = extractRelayBaseUrlFromContent(existingContent)
  if (fromContent) {
    return fromContent
  }

  return `http://localhost:${process.env.PORT || '3000'}`
}

/**
 * 按 nodeMapping（分组名 → 节点 ID / 子分组 / 节点池分组整组引用 / 远程订阅）从数据库加载节点与订阅并展开为生成器输入
 */
export async function resolveProxies(
  nodeMapping: Record<string, NodeMappingItem[]>,
  options: { baseUrl?: string; existingContent?: string; forceRelay?: boolean } = {}
): Promise<ResolvedProxies> {
  const items = Object.values(nodeMapping).flat()

  const explicitNodeIds = Array.from(
    new Set(items.filter((item): item is string => typeof item === 'string'))
  )
  const nodeGroupIds = Array.from(
    new Set(
      items.filter(isNodeGroupRef).map((item) => item.id)
    )
  )
  const subscriptionIds = Array.from(
    new Set(
      items.filter(isSubscriptionRef).map((item) => item.id)
    )
  )

  const [nodeGroups, subscriptionsRaw] = await Promise.all([
    nodeGroupIds.length > 0
      ? prisma.group.findMany({
          where: { id: { in: nodeGroupIds } },
          select: {
            id: true,
            name: true,
            nodes: {
              select: { id: true, name: true },
              // 与节点池（/api/nodes 的 createdAt desc）保持一致，保证预览与生成结果同序
              orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            },
          },
        })
      : Promise.resolve([]),
    subscriptionIds.length > 0
      ? prisma.subscription.findMany({
          where: { id: { in: subscriptionIds } },
          select: {
            id: true,
            name: true,
            url: true,
            enabled: true,
            providerToken: true,
            proxyMode: true,
            interval: true,
            namePrefix: true,
            filter: true,
            excludeFilter: true,
          },
        })
      : Promise.resolve([]),
  ])

  // 为处于中转模式、强制脱敏中转（或无 URL）且缺少 providerToken 的订阅懒生成令牌并落库
  const subscriptions = await Promise.all(
    subscriptionsRaw.map(async (sub) => {
      const needsRelay =
        Boolean(options.forceRelay) || sub.proxyMode === 'relay' || !hasSubscriptionUrls(sub.url)
      if (needsRelay && !sub.providerToken) {
        const nextToken = nanoid(32)
        await prisma.subscription.update({
          where: { id: sub.id },
          data: { providerToken: nextToken },
        })
        return { ...sub, providerToken: nextToken }
      }
      return sub
    })
  )

  // 按 nodeMapping 中出现的顺序排列订阅，保证 proxy-providers 输出键顺序稳定
  const subById = new Map(subscriptions.map((sub) => [sub.id, sub]))
  const orderedSubscriptions = subscriptionIds
    .map((id) => subById.get(id))
    .filter((sub): sub is (typeof subscriptions)[number] => Boolean(sub))

  const effectiveBaseUrl =
    orderedSubscriptions.length > 0
      ? resolveEffectiveBaseUrl(options.baseUrl, options.existingContent)
      : ''

  const { proxyProviders, providerKeysBySubId } = buildProxyProvidersMap(
    orderedSubscriptions,
    {
      baseUrl: effectiveBaseUrl,
      userAgent: process.env.SUBSCRIPTION_USER_AGENT?.trim(),
      forceRelay: options.forceRelay,
    }
  )

  const nodeGroupSnapshots = new Map<string, NodeGroupSnapshot>(
    nodeGroups.map((group) => [
      group.id,
      { id: group.id, name: group.name, nodes: group.nodes },
    ])
  )

  // 去重所有被选中的节点 ID（含整组引用分组展开出的节点）
  const allNodeIds = Array.from(
    new Set([
      ...explicitNodeIds,
      ...nodeGroups.flatMap((group) => group.nodes.map((node) => node.id)),
    ])
  )

  const nodes =
    allNodeIds.length > 0
      ? await prisma.proxyNode.findMany({
          where: { id: { in: allNodeIds } },
        })
      : []

  const proxies = ClashGenerator.generateProxies(
    nodes.map((node) => ({
      name: node.name,
      type: node.type,
      server: node.server,
      port: node.port,
      config: safeParseJsonObject(node.config, {}),
    }))
  )

  const nodeNames = new Map(nodes.map((node) => [node.id, node.name]))
  const nodeNameMapping = buildNodeNameMapping(nodeMapping, nodeNames, nodeGroupSnapshots)
  const useMapping = buildUseMapping(nodeMapping, providerKeysBySubId)
  const duplicateProxyNames = await describeDuplicateProxyNames(nodes, proxies, nodeGroupSnapshots)

  return { proxies, nodeNameMapping, useMapping, proxyProviders, duplicateProxyNames }
}

/**
 * 重名只会在生成失败路径上用到，所以来源分组的补查也放在这里，不拖慢正常生成
 */
async function describeDuplicateProxyNames(
  nodes: Array<{ name: string; groupId: string | null }>,
  proxies: Array<{ name: string }>,
  nodeGroupSnapshots: Map<string, NodeGroupSnapshot>
): Promise<DuplicateProxyName[]> {
  const duplicateNames = findDuplicateProxyNames(proxies)
  if (duplicateNames.length === 0) return []

  const duplicateSet = new Set(duplicateNames)
  const involvedNodes = nodes.filter((node) => duplicateSet.has(node.name))

  const groupNames = new Map<string, string>(
    Array.from(nodeGroupSnapshots.values()).map((group) => [group.id, group.name])
  )
  const unresolvedGroupIds = Array.from(
    new Set(
      involvedNodes
        .map((node) => node.groupId)
        .filter((id): id is string => Boolean(id) && !groupNames.has(id as string))
    )
  )
  if (unresolvedGroupIds.length > 0) {
    const rows = await prisma.group.findMany({
      where: { id: { in: unresolvedGroupIds } },
      select: { id: true, name: true },
    })
    for (const row of rows) groupNames.set(row.id, row.name)
  }

  const sourcesByName = new Map<string, Set<string>>()
  for (const node of involvedNodes) {
    const source = node.groupId ? (groupNames.get(node.groupId) ?? '已删除分组') : '未分组'
    const set = sourcesByName.get(node.name)
    if (set) set.add(source)
    else sourcesByName.set(node.name, new Set([source]))
  }

  return duplicateNames.map((name) => ({
    name,
    sources: Array.from(sourcesByName.get(name) ?? []),
  }))
}

export interface BuildConfigParams {
  skeletonContent: string
  nodeMapping: Record<string, NodeMappingItem[]>
  groupMeta?: unknown
  baseUrl?: string
  forceRelay?: boolean
  rules?: unknown
  ruleProviders?: unknown
  dns?: unknown
  general?: unknown
}

export type BuildConfigResult =
  | { ok: true; content: string }
  | { ok: false; status: number; error: string }

/**
 * 服务端配置生成唯一入口：校验分组/规则/规则集/DNS/基础配置后合并为成品 YAML。
 * `/api/configs`、动态分享与规则集联动重生成共用。
 */
export async function buildConfigContent(params: BuildConfigParams): Promise<BuildConfigResult> {
  const {
    skeletonContent,
    nodeMapping,
    groupMeta,
    baseUrl,
    forceRelay,
    rules,
    ruleProviders,
    dns,
    general,
  } = params

  const cycle = detectGroupCycle(nodeMapping)
  if (cycle) {
    return {
      ok: false,
      status: 400,
      error: `分组引用存在循环: ${cycle.join(' -> ')}`,
    }
  }

  let validatedGroupMeta: Record<string, ProxyGroupMeta> | undefined
  if (groupMeta !== undefined) {
    const metaResult = validateProxyGroupMeta(groupMeta)
    if (!metaResult.ok) {
      return { ok: false, status: 400, error: metaResult.error }
    }
    validatedGroupMeta = metaResult.value
  }

  let validatedRules: string[] | undefined
  if (rules !== undefined) {
    if (!Array.isArray(rules) || !rules.every((r) => typeof r === 'string')) {
      return { ok: false, status: 400, error: 'rules 必须是字符串数组' }
    }
    validatedRules = rules
  }

  let validatedRuleProviders: Record<string, object> | undefined
  if (ruleProviders !== undefined) {
    if (!isPlainObject(ruleProviders)) {
      return { ok: false, status: 400, error: 'ruleProviders 必须是对象' }
    }
    for (const value of Object.values(ruleProviders)) {
      if (!isPlainObject(value)) {
        return { ok: false, status: 400, error: 'ruleProviders 每一项必须是对象' }
      }
    }
    validatedRuleProviders = ruleProviders as Record<string, object>
  }

  let validatedDns: Record<string, unknown> | undefined
  if (dns !== undefined) {
    if (!isPlainObject(dns)) {
      return { ok: false, status: 400, error: 'dns 必须是对象' }
    }
    const dnsResult = validateDns(dns as DnsConfig)
    if (!dnsResult.ok) {
      return { ok: false, status: 400, error: dnsResult.errors[0] }
    }
    validatedDns = dns
  }

  let validatedGeneral: Record<string, unknown> | undefined
  if (general !== undefined) {
    if (!isPlainObject(general)) {
      return { ok: false, status: 400, error: 'general 必须是对象' }
    }
    const generalResult = validateGeneral(general as GeneralConfig)
    if (!generalResult.ok) {
      return { ok: false, status: 400, error: generalResult.errors[0] }
    }
    validatedGeneral = serializeGeneral(general as GeneralConfig)
  }

  // 当传入了 rules 或 ruleProviders 时，联合校验规则完整性、provider 合法性及 RULE-SET 引用一致性
  if (validatedRules !== undefined || validatedRuleProviders !== undefined) {
    const effectiveRuleItems: RuleItem[] =
      validatedRules !== undefined
        ? parseRulesList(validatedRules)
        : parseRules(skeletonContent)

    const effectiveProviders =
      validatedRuleProviders !== undefined
        ? parseRuleProvidersMap(validatedRuleProviders)
        : parseRuleProviders(skeletonContent)

    if (validatedRules !== undefined) {
      // 仅在调用方显式提交规则时做严格的语义校验，避免历史配置在无关保存时被拦截
      const ruleResult = validateRules(effectiveRuleItems, {
        targets: ['DIRECT', 'REJECT', 'REJECT-DROP', 'PASS', ...Object.keys(nodeMapping)],
        providerNames: effectiveProviders.map((p) => p.name),
      })
      if (!ruleResult.ok) {
        return { ok: false, status: 400, error: ruleResult.errors[0] }
      }
    }

    const rpResult = validateRuleProviders(effectiveRuleItems, effectiveProviders)
    if (!rpResult.ok) {
      return { ok: false, status: 400, error: rpResult.errors[0] }
    }
  }

  const { proxies, nodeNameMapping, useMapping, proxyProviders, duplicateProxyNames } =
    await resolveProxies(nodeMapping, {
      baseUrl,
      existingContent: skeletonContent,
      forceRelay,
    })

  if (duplicateProxyNames.length > 0) {
    return {
      ok: false,
      status: 400,
      error: formatDuplicateNamesMessage(duplicateProxyNames),
    }
  }

  const conflicts = findConflictingProxyNames(proxies, Object.keys(nodeMapping))
  if (conflicts.length > 0) {
    const preview = conflicts.slice(0, 5).map((name) => `「${name}」`).join('、')
    const suffix = conflicts.length > 5 ? ` 等 ${conflicts.length} 个` : ''
    return {
      ok: false,
      status: 400,
      error: `节点名与策略组或内置策略名冲突：${preview}${suffix}，请先在节点页改名后再保存`,
    }
  }

  try {
    const content = ClashGenerator.generate({
      template: skeletonContent,
      proxies,
      nodeMapping: nodeNameMapping,
      useMapping,
      proxyProviders,
      groupMeta: validatedGroupMeta,
      removeUnusedGroups: true,
      rules: validatedRules,
      ruleProviders: validatedRuleProviders,
      dns: validatedDns,
      general: validatedGeneral,
    })
    return { ok: true, content }
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : '生成配置失败',
    }
  }
}

export interface RegenerateConfigParams {
  config: { content: string; nodeMapping: unknown; ownerId?: string | null }
  providers: RuleProviderItem[]
  /** 覆盖规则（如规则集改名后的引用重写）；缺省沿用 content 内的规则 */
  rules?: RuleItem[]
  baseUrl?: string
  forceRelay?: boolean
}

/**
 * 用最新的规则集定义/规则重算一份已保存配置的 content（规则集库或上游节点/订阅变更时联动调用）
 */
export async function regenerateConfigContent(params: RegenerateConfigParams): Promise<string> {
  const { config, providers, rules, baseUrl } = params

  let effectiveForceRelay = params.forceRelay
  if (effectiveForceRelay === undefined && config.ownerId) {
    const owner = await prisma.user.findUnique({
      where: { id: config.ownerId },
      select: { role: true, maskSubscriptionUrl: true, permissions: true },
    })
    if (owner) {
      effectiveForceRelay = shouldMaskSubscriptionUrls({
        role: owner.role === 'admin' ? 'admin' : 'user',
        maskSubscriptionUrl: owner.maskSubscriptionUrl,
        permissions: parsePermissions(owner.permissions),
      })
    }
  }

  const nodeMapping = validateNodeMapping(safeParseJsonObject(config.nodeMapping, {})) ?? {}
  const { proxies, nodeNameMapping, useMapping, proxyProviders, duplicateProxyNames } =
    await resolveProxies(nodeMapping, {
      baseUrl,
      existingContent: config.content,
      forceRelay: effectiveForceRelay,
    })

  if (duplicateProxyNames.length > 0) {
    throw new Error(formatDuplicateNamesMessage(duplicateProxyNames))
  }

  const conflicts = findConflictingProxyNames(proxies, Object.keys(nodeMapping))
  if (conflicts.length > 0) {
    const preview = conflicts.slice(0, 5).map((name) => `「${name}」`).join('、')
    throw new Error(`节点名与策略组或内置策略名冲突：${preview}`)
  }

  const effectiveBaseUrl = resolveEffectiveBaseUrl(baseUrl, config.content)

  return ClashGenerator.generate({
    template: config.content,
    proxies,
    nodeMapping: nodeNameMapping,
    useMapping,
    proxyProviders,
    removeUnusedGroups: true,
    rules: rules ? serializeRules(rules) : undefined,
    ruleProviders: serializeRuleProviders(providers, { baseUrl: effectiveBaseUrl }),
  })
}
