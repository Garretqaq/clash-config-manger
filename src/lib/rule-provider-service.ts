import { nanoid } from 'nanoid'
import { prisma } from './db'
import {
  parseRuleProviders,
  ruleProviderRecordToItem,
  type RuleProviderItem,
} from './clash-rule-providers'
import { parseRules } from './clash-rules'
import { PRESET_RULE_PROVIDERS } from './rule-provider-presets'
import { regenerateConfigContent } from './config-build'

/** 规则集库记录的结构化类型（与 Prisma 生成类型解耦，兼容 sqlite/mysql 两套 schema） */
export interface RuleProviderRow {
  id: string
  name: string
  type: string
  behavior: string
  format: string
  url: string
  path: string
  interval: number
  proxyMode: string
  relayToken: string | null
  fetchProxy: string | null
  isPreset: boolean
  presetTag: string | null
  extra: string
  createdAt: Date
  updatedAt: Date
}

export interface RuleProviderPayload {
  name: string
  type: string
  behavior: string
  format: string
  url: string
  path: string
  interval: number
}

export function parseProviderIds(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
  }
  if (typeof raw !== 'string' || !raw.trim()) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed)
      ? parsed.filter((item): item is string => typeof item === 'string' && item.trim() !== '')
      : []
  } catch {
    return []
  }
}

/** 解析库记录中持久化的透传键（JSON 字符串） */
export function parseProviderExtra(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

export function toRuleProviderItem(row: RuleProviderRow): RuleProviderItem {
  return ruleProviderRecordToItem({
    ...row,
    proxyMode: row.proxyMode === 'relay' ? 'relay' : 'direct',
    relayToken: row.relayToken,
    extra: parseProviderExtra(row.extra),
  })
}

/**
 * 为启用中转但尚无 relayToken 的规则集懒生成令牌并落库（条件更新防并发覆盖）
 */
export async function ensureRuleProviderRelayTokens(
  rows: RuleProviderRow[]
): Promise<RuleProviderRow[]> {
  return Promise.all(
    rows.map(async (row) => {
      if (row.type === 'http' && row.proxyMode === 'relay' && !row.relayToken?.trim()) {
        const nextToken = nanoid(32)
        const result = await prisma.ruleProvider.updateMany({
          where: { id: row.id, relayToken: null },
          data: { relayToken: nextToken },
        })
        if (result.count > 0) {
          return { ...row, relayToken: nextToken }
        }
        const latest = await prisma.ruleProvider.findUnique({
          where: { id: row.id },
          select: { relayToken: true },
        })
        return { ...row, relayToken: latest?.relayToken ?? row.relayToken }
      }
      return row
    })
  )
}

/**
 * 去重保序的 ID 数组解析（不查库），供各路由复用
 */
export function parseUniqueProviderIds(
  raw: unknown
): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || !raw.every((item) => typeof item === 'string')) {
    return { ok: false, error: '必须是字符串数组' }
  }
  const seen = new Set<string>()
  const ids: string[] = []
  for (const item of raw as string[]) {
    const id = item.trim()
    if (!id || seen.has(id)) continue
    seen.add(id)
    ids.push(id)
  }
  return { ok: true, ids }
}

/**
 * 首次访问规则集库时写入内置预设（仅当库中不存在任何预设时）
 */
export async function ensurePresetRuleProviders(): Promise<void> {
  const presetCount = await prisma.ruleProvider.count({ where: { isPreset: true } })
  if (presetCount > 0) return
  await prisma.ruleProvider.createMany({ data: PRESET_RULE_PROVIDERS })
}

/**
 * 为编辑器条目归一化为库记录字段，用于收养时的定义匹配
 */
function normalizeDefinition(
  item: RuleProviderItem
): RuleProviderPayload & { extra: string } {
  const interval = Number(String(item.interval).trim())
  return {
    name: item.name.trim(),
    type: (item.type || 'http').trim(),
    behavior: (item.behavior || 'domain').trim(),
    format: (item.format || 'yaml').trim(),
    url: (item.url || '').trim(),
    path: (item.path || '').trim(),
    interval: Number.isFinite(interval) && interval > 0 ? interval : 86400,
    extra:
      item.extra && Object.keys(item.extra).length > 0 ? JSON.stringify(item.extra) : '{}',
  }
}

/**
 * 把一段 YAML 中的内联 `rule-providers` 收养进规则集库，返回有序的库条目。
 * 定义完全一致的记录会复用；否则新建（允许重名，生成时以选中条目为准）。
 */
export async function adoptInlineRuleProviders(content: string): Promise<{
  ids: string[]
  providers: RuleProviderItem[]
}> {
  return adoptRuleProviderItems(parseRuleProviders(content))
}

/**
 * 把一组规则集条目收养进规则集库（定义一致则复用），返回有序的库条目。
 * 旧客户端通过 `ruleProviders` 内联提交时也走这里，确保透传键不丢。
 */
export async function adoptRuleProviderItems(items: RuleProviderItem[]): Promise<{
  ids: string[]
  providers: RuleProviderItem[]
}> {
  if (items.length === 0) return { ids: [], providers: [] }

  const ids: string[] = []
  const providers: RuleProviderItem[] = []

  for (const item of items) {
    const definition = normalizeDefinition(item)
    if (!definition.name) continue

    let row = (await prisma.ruleProvider.findFirst({
      where: {
        name: definition.name,
        type: definition.type,
        behavior: definition.behavior,
        format: definition.format,
        url: definition.url,
        path: definition.path,
        interval: definition.interval,
        extra: definition.extra,
      },
    })) as RuleProviderRow | null

    if (!row) {
      row = (await prisma.ruleProvider.create({
        data: { ...definition, isPreset: false },
      })) as RuleProviderRow
    }

    ids.push(row.id)
    providers.push(toRuleProviderItem(row))
  }

  return { ids, providers }
}

/**
 * 按 ID 顺序解析规则集库记录，自动跳过已删除的 ID
 */
export async function resolveRuleProviders(ids: string[]): Promise<RuleProviderRow[]> {
  if (ids.length === 0) return []
  const rows = (await prisma.ruleProvider.findMany({
    where: { id: { in: ids } },
  })) as RuleProviderRow[]
  const hydrated = await ensureRuleProviderRelayTokens(rows)
  const byId = new Map(hydrated.map((row) => [row.id, row]))
  return ids.map((id) => byId.get(id)).filter((row): row is RuleProviderRow => Boolean(row))
}

/**
 * 配置当前生效的规则集：有引用 ID 用库记录，否则回退到 content 中的内联定义（只读）
 */
export async function getConfigRuleProviders(config: {
  ruleProviderIds?: unknown
  content: string
}): Promise<{ ids: string[]; providers: RuleProviderItem[] }> {
  const ids = parseProviderIds(config.ruleProviderIds)
  if (ids.length === 0) {
    return { ids: [], providers: parseRuleProviders(config.content) }
  }
  const rows = await resolveRuleProviders(ids)
  if (rows.length === 0) {
    // 引用的规则集全部被删除：回退到 content 中的内联定义（只读）
    return { ids: [], providers: parseRuleProviders(config.content) }
  }
  return { ids: rows.map((row) => row.id), providers: rows.map(toRuleProviderItem) }
}

/**
 * 读取单份配置时按需收养内联规则集，并把引用 ID 持久化（懒迁移，幂等）
 */
export async function adoptConfigRuleProviders(config: {
  id: string
  ruleProviderIds?: unknown
  content: string
}): Promise<{ ids: string[]; providers: RuleProviderItem[] }> {
  const existingIds = parseProviderIds(config.ruleProviderIds)
  if (existingIds.length > 0) {
    const rows = await resolveRuleProviders(existingIds)
    if (rows.length > 0) {
      return { ids: rows.map((row) => row.id), providers: rows.map(toRuleProviderItem) }
    }
    // 引用的规则集全部被删除：走一次收养，恢复可编辑状态
  }

  const adopted = await adoptInlineRuleProviders(config.content)
  if (adopted.ids.length === 0) return adopted

  await prisma.config.update({
    where: { id: config.id },
    data: { ruleProviderIds: JSON.stringify(adopted.ids) },
  })
  return adopted
}

export interface ProviderSyncResult {
  affected: number
  failures: string[]
}

/**
 * 规则集定义变更后，重算所有引用它的配置 content（改名时同时重写 RULE-SET 引用）
 */
export async function syncConfigsForProvider(
  provider: RuleProviderRow,
  options: { renamedFrom?: string; baseUrl?: string } = {}
): Promise<ProviderSyncResult> {
  const configs = await prisma.config.findMany({
    where: { ruleProviderIds: { contains: provider.id } },
  })

  let affected = 0
  const failures: string[] = []

  for (const config of configs) {
    try {
      const ids = parseProviderIds(config.ruleProviderIds)
      const rows = await resolveRuleProviders(ids)
      const providers = rows.map(toRuleProviderItem)

      let rules
      if (options.renamedFrom && options.renamedFrom !== provider.name) {
        const oldName = options.renamedFrom
        rules = parseRules(config.content).map((rule) =>
          rule.type === 'RULE-SET' && rule.value.trim() === oldName
            ? { ...rule, value: provider.name }
            : rule
        )
      }

      const content = await regenerateConfigContent({
        config,
        providers,
        rules,
        baseUrl: options.baseUrl,
      })
      await prisma.config.update({
        where: { id: config.id },
        data: {
          content,
          ruleProviderIds: JSON.stringify(rows.map((row) => row.id)),
        },
      })
      affected += 1
    } catch (error) {
      console.error(`重生成配置「${config.name}」失败:`, error)
      failures.push(config.name)
    }
  }

  return { affected, failures }
}

/**
 * 多个规则集定义变更后，合并重算所有受影响的配置（每份配置只重生成一次）
 */
export async function syncConfigsForProviders(
  providerIds: string[],
  options: { baseUrl?: string } = {}
): Promise<ProviderSyncResult> {
  const uniqueIds = Array.from(new Set(providerIds.filter(Boolean)))
  if (uniqueIds.length === 0) return { affected: 0, failures: [] }

  const configs = await prisma.config.findMany({
    where: {
      OR: uniqueIds.map((id) => ({ ruleProviderIds: { contains: id } })),
    },
  })
  const idSet = new Set(uniqueIds)
  const matchedConfigs = configs.filter((config) =>
    parseProviderIds(config.ruleProviderIds).some((id) => idSet.has(id))
  )

  let affected = 0
  const failures: string[] = []

  for (const config of matchedConfigs) {
    try {
      const ids = parseProviderIds(config.ruleProviderIds)
      const rows = await resolveRuleProviders(ids)
      const providers = rows.map(toRuleProviderItem)

      const content = await regenerateConfigContent({
        config,
        providers,
        baseUrl: options.baseUrl,
      })
      await prisma.config.update({
        where: { id: config.id },
        data: {
          content,
          ruleProviderIds: JSON.stringify(rows.map((row) => row.id)),
        },
      })
      affected += 1
    } catch (error) {
      console.error(`批量重生成配置「${config.name}」失败:`, error)
      failures.push(config.name)
    }
  }

  return { affected, failures }
}

/**
 * 强制批量删除规则集时清除引用（每份受影响配置仅重生成一次）
 */
export async function removeMultipleProviderReferences(
  removedProviders: RuleProviderRow[],
  options: { baseUrl?: string } = {}
): Promise<ProviderSyncResult> {
  if (removedProviders.length === 0) return { affected: 0, failures: [] }

  const removedIdSet = new Set(removedProviders.map((p) => p.id))
  const removedNameSet = new Set(removedProviders.map((p) => p.name.trim()))

  const configs = await prisma.config.findMany({
    where: {
      OR: Array.from(removedIdSet).map((id) => ({ ruleProviderIds: { contains: id } })),
    },
  })
  const matchedConfigs = configs.filter((config) =>
    parseProviderIds(config.ruleProviderIds).some((id) => removedIdSet.has(id))
  )

  let affected = 0
  const failures: string[] = []

  for (const config of matchedConfigs) {
    try {
      const remainingIds = parseProviderIds(config.ruleProviderIds).filter(
        (id) => !removedIdSet.has(id)
      )
      const rows = await resolveRuleProviders(remainingIds)
      const providers = rows.map(toRuleProviderItem)
      const survivingNames = new Set(providers.map((p) => p.name.trim()))

      const rules = parseRules(config.content).filter((rule) => {
        if (rule.type !== 'RULE-SET') return true
        const refName = rule.value.trim()
        if (!removedNameSet.has(refName)) return true
        return survivingNames.has(refName)
      })

      const content = await regenerateConfigContent({
        config,
        providers,
        rules,
        baseUrl: options.baseUrl,
      })
      await prisma.config.update({
        where: { id: config.id },
        data: { content, ruleProviderIds: JSON.stringify(remainingIds) },
      })
      affected += 1
    } catch (error) {
      console.error(`批量清除配置「${config.name}」的规则集引用失败:`, error)
      failures.push(config.name)
    }
  }

  return { affected, failures }
}

/**
 * 列出引用指定多个规则集中的任意一个的配置（去重，用于批量删除冲突提示）
 */
export async function findConfigsUsingProviders(
  providerIds: string[]
): Promise<Array<{ id: string; name: string }>> {
  const uniqueIds = Array.from(new Set(providerIds.filter(Boolean)))
  if (uniqueIds.length === 0) return []
  const idSet = new Set(uniqueIds)
  const configs = await prisma.config.findMany({
    where: {
      OR: uniqueIds.map((id) => ({ ruleProviderIds: { contains: id } })),
    },
    select: { id: true, name: true, ruleProviderIds: true },
  })
  return configs
    .filter((config) => parseProviderIds(config.ruleProviderIds).some((id) => idSet.has(id)))
    .map(({ id, name }) => ({ id, name }))
}

/**
 * 强制删除规则集时清除引用：移除 ID、删除引用该名的 RULE-SET 规则并重生成配置
 */
export async function removeProviderReferences(
  provider: RuleProviderRow,
  options: { baseUrl?: string } = {}
): Promise<ProviderSyncResult> {
  const configs = await prisma.config.findMany({
    where: { ruleProviderIds: { contains: provider.id } },
  })

  let affected = 0
  const failures: string[] = []

  for (const config of configs) {
    try {
      const remainingIds = parseProviderIds(config.ruleProviderIds).filter(
        (id) => id !== provider.id
      )
      const rows = await resolveRuleProviders(remainingIds)
      const providers = rows.map(toRuleProviderItem)
      // 若仍有同名规则集，则保留 RULE-SET 规则
      const keepRuleSetRef = providers.some((p) => p.name.trim() === provider.name.trim())
      const rules = keepRuleSetRef
        ? undefined
        : parseRules(config.content).filter(
            (rule) => !(rule.type === 'RULE-SET' && rule.value.trim() === provider.name.trim())
          )

      const content = await regenerateConfigContent({
        config,
        providers,
        rules,
        baseUrl: options.baseUrl,
      })
      await prisma.config.update({
        where: { id: config.id },
        data: { content, ruleProviderIds: JSON.stringify(remainingIds) },
      })
      affected += 1
    } catch (error) {
      console.error(`清除配置「${config.name}」的规则集引用失败:`, error)
      failures.push(config.name)
    }
  }

  return { affected, failures }
}

/**
 * 统计每个规则集被多少份配置引用（用于库列表展示）
 */
export async function countProviderUsage(): Promise<Map<string, number>> {
  const configs = await prisma.config.findMany({ select: { ruleProviderIds: true } })
  const usage = new Map<string, number>()
  for (const config of configs) {
    for (const id of parseProviderIds(config.ruleProviderIds)) {
      usage.set(id, (usage.get(id) ?? 0) + 1)
    }
  }
  return usage
}

/**
 * 列出引用指定规则集的配置（删除前冲突提示用）
 */
export async function findConfigsUsingProvider(
  providerId: string
): Promise<Array<{ id: string; name: string }>> {
  const configs = await prisma.config.findMany({
    where: { ruleProviderIds: { contains: providerId } },
    select: { id: true, name: true, ruleProviderIds: true },
  })
  return configs
    .filter((config) => parseProviderIds(config.ruleProviderIds).includes(providerId))
    .map(({ id, name }) => ({ id, name }))
}
