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
import { validateDns, type DnsConfig } from './clash-dns'
import type { NodeMappingItem } from './types'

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
      } else {
        return null
      }
    }
    result[groupName] = cleanItems
  }

  return result
}

/** 节点池分组的整体引用（展开后是该分组的全部节点） */
export function isNodeGroupRef(
  item: NodeMappingItem
): item is { type: 'nodeGroup'; id: string } {
  return typeof item === 'object' && item !== null && item.type === 'nodeGroup'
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
  /** 不同节点使用了相同 name 的情况（生成出的 YAML 会非法） */
  duplicateNames: string[]
}

/**
 * 按 nodeMapping 计算每个 proxy-group 的成员名列表。
 * `{type:'nodeGroup'}` 在此展开为该分组的全部节点（按分组内顺序）；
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

/** 找出被不同节点重复使用的 name */
export function findDuplicateProxyNames(proxies: Array<{ name: string }>): string[] {
  const counts = new Map<string, number>()
  for (const proxy of proxies) {
    counts.set(proxy.name, (counts.get(proxy.name) ?? 0) + 1)
  }
  return Array.from(counts.entries())
    .filter(([, count]) => count > 1)
    .map(([name]) => name)
}

/** 将重名列表格式化为可展示的错提示 */
export function formatDuplicateNamesMessage(names: string[]): string {
  const preview = names
    .slice(0, 5)
    .map((name) => `「${name}」`)
    .join('、')
  const suffix = names.length > 5 ? ` 等 ${names.length} 个` : ''
  return `节点名重复：${preview}${suffix}，请先在节点页改名后再保存`
}

/**
 * 按 nodeMapping（分组名 → 节点 ID / 子分组 / 节点池分组整体引用）从数据库加载节点并展开为生成器输入
 */
export async function resolveProxies(
  nodeMapping: Record<string, NodeMappingItem[]>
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

  const nodeGroups =
    nodeGroupIds.length > 0
      ? await prisma.group.findMany({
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
      : []

  const nodeGroupSnapshots = new Map<string, NodeGroupSnapshot>(
    nodeGroups.map((group) => [
      group.id,
      { id: group.id, name: group.name, nodes: group.nodes },
    ])
  )

  // 去重所有被选中的节点 ID（含整体引用分组展开出的节点）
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
  const duplicateNames = findDuplicateProxyNames(proxies)

  return { proxies, nodeNameMapping, duplicateNames }
}

export interface BuildConfigParams {
  skeletonContent: string
  nodeMapping: Record<string, NodeMappingItem[]>
  rules?: unknown
  ruleProviders?: unknown
  dns?: unknown
}

export type BuildConfigResult =
  | { ok: true; content: string }
  | { ok: false; status: number; error: string }

/**
 * 服务端配置生成唯一入口：校验分组/规则/规则集/DNS 后合并为成品 YAML。
 * `/api/configs`、动态分享与规则集联动重生成共用。
 */
export async function buildConfigContent(params: BuildConfigParams): Promise<BuildConfigResult> {
  const { skeletonContent, nodeMapping, rules, ruleProviders, dns } = params

  const cycle = detectGroupCycle(nodeMapping)
  if (cycle) {
    return {
      ok: false,
      status: 400,
      error: `分组引用存在循环: ${cycle.join(' -> ')}`,
    }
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

  const { proxies, nodeNameMapping, duplicateNames } = await resolveProxies(nodeMapping)

  if (duplicateNames.length > 0) {
    return {
      ok: false,
      status: 400,
      error: formatDuplicateNamesMessage(duplicateNames),
    }
  }

  try {
    const content = ClashGenerator.generate({
      template: skeletonContent,
      proxies,
      nodeMapping: nodeNameMapping,
      removeUnusedGroups: true,
      rules: validatedRules,
      ruleProviders: validatedRuleProviders,
      dns: validatedDns,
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
  config: { content: string; nodeMapping: unknown }
  providers: RuleProviderItem[]
  /** 覆盖规则（如规则集改名后的引用重写）；缺省沿用 content 内的规则 */
  rules?: RuleItem[]
}

/**
 * 用最新的规则集定义/规则重算一份已保存配置的 content（规则集库变更时联动调用）
 */
export async function regenerateConfigContent(params: RegenerateConfigParams): Promise<string> {
  const { config, providers, rules } = params

  const nodeMapping = validateNodeMapping(safeParseJsonObject(config.nodeMapping, {})) ?? {}
  const { proxies, nodeNameMapping, duplicateNames } = await resolveProxies(nodeMapping)

  if (duplicateNames.length > 0) {
    throw new Error(formatDuplicateNamesMessage(duplicateNames))
  }

  return ClashGenerator.generate({
    template: config.content,
    proxies,
    nodeMapping: nodeNameMapping,
    removeUnusedGroups: true,
    rules: rules ? serializeRules(rules) : undefined,
    ruleProviders: serializeRuleProviders(providers),
  })
}
