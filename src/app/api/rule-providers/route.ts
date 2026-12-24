import { NextRequest, NextResponse } from 'next/server'
import { nanoid } from 'nanoid'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'
import { buildRuleProviderRelayUrl } from '@/lib/clash-rule-providers'
import {
  deleteRuleProviderCache,
  getRuleProviderCacheSummary,
  type RuleProviderCacheSummary,
} from '@/lib/rule-provider-cache'
import {
  assertFetchProxyChannelUsable,
  assertFetchProxyNodeUsable,
  parseFetchProxy,
  serializeFetchProxy,
  toFetchProxyPayload,
  validateFetchProxyInput,
  type SubscriptionFetchProxyConfig,
} from '@/lib/subscription-fetch-proxy'
import {
  countProviderUsage,
  ensurePresetRuleProviders,
  findConfigsUsingProvider,
  parseProviderExtra,
  removeProviderReferences,
  syncConfigsForProvider,
  type RuleProviderPayload,
  type RuleProviderRow,
} from '@/lib/rule-provider-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

async function parseJsonBody(
  request: NextRequest
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false }> {
  try {
    const data = await request.json()
    if (!isPlainObject(data)) return { ok: false }
    return { ok: true, data }
  } catch {
    return { ok: false }
  }
}

const TYPES = new Set(['http', 'file'])
const BEHAVIORS = new Set(['domain', 'ipcidr', 'classical'])
const FORMATS = new Set(['yaml', 'text', 'mrs'])
const PROXY_MODES = new Set(['direct', 'relay'])
const KNOWN_KEYS = new Set([
  'name',
  'type',
  'behavior',
  'format',
  'url',
  'path',
  'interval',
  'proxyMode',
  'relayToken',
  'fetchProxy',
])

function defaultPath(name: string, format: string): string {
  const ext = format === 'text' ? 'txt' : format === 'mrs' ? 'mrs' : 'yaml'
  const safe = name.replace(/[\\/:*?"<>|\s]+/g, '_')
  return `./ruleset/${safe}.${ext}`
}

/** 规则集入库字段；extra 为透传键的 JSON 字符串 */
type ParsedProvider = RuleProviderPayload & {
  extra: string
  proxyMode: 'direct' | 'relay'
  fetchProxy: string | null
}

const EXTRA_MAX_LENGTH = 2048

function mergeManualPasswordIfUnchanged(
  nextConfig: SubscriptionFetchProxyConfig,
  existingRaw: string | null
): SubscriptionFetchProxyConfig {
  if (nextConfig.mode !== 'manual' || nextConfig.password) {
    return nextConfig
  }
  const existing = parseFetchProxy(existingRaw)
  if (
    existing.mode === 'manual' &&
    existing.password &&
    existing.type === nextConfig.type &&
    existing.host === nextConfig.host &&
    existing.port === nextConfig.port &&
    (existing.username ?? '') === (nextConfig.username ?? '')
  ) {
    return { ...nextConfig, password: existing.password }
  }
  return nextConfig
}

async function validateAndNormalizeFetchProxy(
  rawInput: unknown,
  existingRaw: string | null
): Promise<{ ok: true; serialized: string } | { ok: false; error: string }> {
  const validated = validateFetchProxyInput(rawInput)
  if (!validated.ok) return validated

  if (validated.value.mode === 'node') {
    const usable = await assertFetchProxyNodeUsable(validated.value.nodeId!)
    if (!usable.ok) return usable
  }
  if (validated.value.mode === 'channel') {
    const usable = await assertFetchProxyChannelUsable(validated.value.channelId!)
    if (!usable.ok) return usable
  }

  const merged = mergeManualPasswordIfUnchanged(validated.value, existingRaw)
  return { ok: true, serialized: serializeFetchProxy(merged) }
}

function parseProviderPayload(
  data: Record<string, unknown>,
  options: { partial?: boolean } = {}
): { ok: true; value: Partial<ParsedProvider> } | { ok: false; error: string } {
  const partial = options.partial === true
  const result: Partial<ParsedProvider> = {}

  if (data.name !== undefined || !partial) {
    if (typeof data.name !== 'string' || !data.name.trim()) {
      return { ok: false, error: '规则集名称不能为空' }
    }
    if (data.name.trim().length > 100) {
      return { ok: false, error: '规则集名称不能超过 100 个字符' }
    }
    result.name = data.name.trim()
  }

  if (data.type !== undefined || !partial) {
    const type = typeof data.type === 'string' ? data.type.trim() : 'http'
    if (!TYPES.has(type)) {
      return { ok: false, error: 'type 必须为 http 或 file' }
    }
    result.type = type
  }

  if (data.behavior !== undefined || !partial) {
    const behavior = typeof data.behavior === 'string' ? data.behavior.trim() : 'domain'
    if (!BEHAVIORS.has(behavior)) {
      return { ok: false, error: 'behavior 必须为 domain、ipcidr 或 classical' }
    }
    result.behavior = behavior
  }

  if (data.format !== undefined || !partial) {
    const format = typeof data.format === 'string' && data.format.trim() ? data.format.trim() : 'yaml'
    if (!FORMATS.has(format)) {
      return { ok: false, error: 'format 必须为 yaml、text 或 mrs' }
    }
    result.format = format
  }

  if (data.interval !== undefined || !partial) {
    const raw = data.interval
    const interval =
      typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : 86400
    if (!Number.isFinite(interval) || interval <= 0 || !Number.isInteger(interval)) {
      return { ok: false, error: 'interval 必须为正整数（秒）' }
    }
    result.interval = interval
  }

  if (data.url !== undefined || !partial) {
    const url = typeof data.url === 'string' ? data.url.trim() : ''
    const type = result.type ?? (typeof data.type === 'string' ? data.type.trim() : 'http')
    if (type === 'http') {
      if (!url) return { ok: false, error: 'http 类型必须填写 url' }
      try {
        const parsed = new URL(url)
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
          return { ok: false, error: 'url 协议必须为 http 或 https' }
        }
      } catch {
        return { ok: false, error: 'url 格式无效' }
      }
    }
    result.url = url
  }

  if (data.path !== undefined || !partial) {
    const path = typeof data.path === 'string' ? data.path.trim() : ''
    const type = result.type ?? (typeof data.type === 'string' ? data.type.trim() : 'http')
    if (type === 'file' && !path) {
      return { ok: false, error: 'file 类型必须填写 path' }
    }
    result.path = path
  }

  if (data.proxyMode !== undefined) {
    if (typeof data.proxyMode !== 'string' || !PROXY_MODES.has(data.proxyMode.trim())) {
      return { ok: false, error: 'proxyMode 必须为 direct 或 relay' }
    }
    result.proxyMode = data.proxyMode.trim() as 'direct' | 'relay'
  } else if (!partial) {
    result.proxyMode = 'direct'
  }

  if (data.extra !== undefined) {
    if (data.extra !== null && !isPlainObject(data.extra)) {
      return { ok: false, error: 'extra 必须是对象' }
    }
    const extra: Record<string, unknown> = {}
    for (const [key, value] of Object.entries(isPlainObject(data.extra) ? data.extra : {})) {
      if (!KNOWN_KEYS.has(key) && value !== undefined) {
        extra[key] = value
      }
    }
    const serialized = JSON.stringify(extra)
    if (serialized.length > EXTRA_MAX_LENGTH) {
      return { ok: false, error: `透传字段过长（最多 ${EXTRA_MAX_LENGTH} 字符）` }
    }
    result.extra = serialized
  } else if (!partial) {
    result.extra = '{}'
  }

  return { ok: true, value: result }
}

interface LookupMaps {
  nodesById: Map<string, { name: string; type: string; server: string; port: number }>
  channelsById: Map<string, { name: string }>
}

async function loadFetchProxyLookupMaps(rows: RuleProviderRow[]): Promise<LookupMaps> {
  const nodeIds = new Set<string>()
  const channelIds = new Set<string>()
  for (const row of rows) {
    const parsed = parseFetchProxy(row.fetchProxy)
    if (parsed.mode === 'node' && parsed.nodeId) nodeIds.add(parsed.nodeId)
    if (parsed.mode === 'channel' && parsed.channelId) channelIds.add(parsed.channelId)
  }

  const [nodes, channels] = await Promise.all([
    nodeIds.size > 0
      ? prisma.proxyNode.findMany({
          where: { id: { in: Array.from(nodeIds) } },
          select: { id: true, name: true, type: true, server: true, port: true },
        })
      : Promise.resolve([]),
    channelIds.size > 0
      ? prisma.proxyChannel.findMany({
          where: { id: { in: Array.from(channelIds) } },
          select: { id: true, name: true },
        })
      : Promise.resolve([]),
  ])

  return {
    nodesById: new Map(nodes.map((node) => [node.id, node])),
    channelsById: new Map(channels.map((channel) => [channel.id, { name: channel.name }])),
  }
}

function serializeProvider(
  row: RuleProviderRow,
  usageCount: number,
  options: {
    baseUrl: string
    lookups: LookupMaps
    cache?: RuleProviderCacheSummary
  }
) {
  const effectiveMode: 'direct' | 'relay' =
    row.type === 'http' && row.proxyMode === 'relay' ? 'relay' : 'direct'
  const fetchProxyConfig = parseFetchProxy(row.fetchProxy)
  const node =
    fetchProxyConfig.mode === 'node' && fetchProxyConfig.nodeId
      ? options.lookups.nodesById.get(fetchProxyConfig.nodeId) ?? null
      : null
  const channel =
    fetchProxyConfig.mode === 'channel' && fetchProxyConfig.channelId
      ? options.lookups.channelsById.get(fetchProxyConfig.channelId) ?? null
      : null
  const relayUrl =
    effectiveMode === 'relay' && row.relayToken?.trim()
      ? buildRuleProviderRelayUrl(options.baseUrl, row.relayToken)
      : undefined

  return {
    id: row.id,
    name: row.name,
    type: row.type,
    behavior: row.behavior,
    format: row.format,
    url: row.url,
    path: row.path,
    interval: row.interval,
    proxyMode: effectiveMode,
    relayToken: effectiveMode === 'relay' ? row.relayToken : null,
    ...(relayUrl ? { relayUrl } : {}),
    fetchProxy: toFetchProxyPayload(fetchProxyConfig, node, channel),
    ...(options.cache ? { cache: options.cache } : {}),
    extra: parseProviderExtra(row.extra),
    isPreset: row.isPreset,
    presetTag: row.presetTag,
    usageCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

// GET /api/rule-providers - 规则集库列表
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  try {
    await ensurePresetRuleProviders()

    const [rowsRaw, usage] = await Promise.all([
      prisma.ruleProvider.findMany({
        orderBy: [{ presetTag: 'asc' }, { name: 'asc' }],
      }),
      countProviderUsage(),
    ])
    const rows = rowsRaw as RuleProviderRow[]
    const baseUrl = getTrustedBaseUrl(request)

    const [lookups, caches] = await Promise.all([
      loadFetchProxyLookupMaps(rows),
      Promise.all(
        rows.map((row) =>
          row.type === 'http' && row.proxyMode === 'relay'
            ? getRuleProviderCacheSummary({ id: row.id, url: row.url })
            : Promise.resolve<RuleProviderCacheSummary | undefined>(undefined)
        )
      ),
    ])

    return NextResponse.json(
      rows.map((row, index) =>
        serializeProvider(row, usage.get(row.id) ?? 0, {
          baseUrl,
          lookups,
          cache: caches[index],
        })
      )
    )
  } catch (error) {
    console.error('获取规则集库失败:', error)
    return NextResponse.json({ error: '获取规则集库失败' }, { status: 500 })
  }
}

// POST /api/rule-providers - 新建规则集
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }

    const parsed = parseProviderPayload(parsedBody.data)
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 })
    }
    const value = parsed.value as ParsedProvider
    const effectiveProxyMode: 'direct' | 'relay' =
      value.type === 'http' && value.proxyMode === 'relay' ? 'relay' : 'direct'

    let serializedFetchProxy: string | null = null
    if (parsedBody.data.fetchProxy !== undefined) {
      const proxyResult = await validateAndNormalizeFetchProxy(parsedBody.data.fetchProxy, null)
      if (!proxyResult.ok) {
        return NextResponse.json({ error: proxyResult.error }, { status: 400 })
      }
      serializedFetchProxy = proxyResult.serialized
    }

    const path = value.path || defaultPath(value.name, value.format)
    const relayToken = effectiveProxyMode === 'relay' ? nanoid(32) : null

    const created = (await prisma.ruleProvider.create({
      data: {
        name: value.name,
        type: value.type,
        behavior: value.behavior,
        format: value.format,
        url: value.url,
        path,
        interval: value.interval,
        extra: value.extra,
        proxyMode: effectiveProxyMode,
        relayToken,
        fetchProxy: serializedFetchProxy,
        isPreset: false,
      },
    })) as RuleProviderRow

    const lookups = await loadFetchProxyLookupMaps([created])
    const baseUrl = getTrustedBaseUrl(request)
    const cache =
      effectiveProxyMode === 'relay'
        ? await getRuleProviderCacheSummary({ id: created.id, url: created.url })
        : undefined

    return NextResponse.json(
      serializeProvider(created, 0, { baseUrl, lookups, cache }),
      { status: 201 }
    )
  } catch (error) {
    console.error('创建规则集失败:', error)
    return NextResponse.json({ error: '创建规则集失败' }, { status: 500 })
  }
}

// PUT /api/rule-providers - 更新规则集或轮换中转令牌（改名/中转地址变化时联动重生成配置）
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { id, rotateToken } = parsedBody.data

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少规则集 ID' }, { status: 400 })
    }

    const existing = (await prisma.ruleProvider.findUnique({
      where: { id: id.trim() },
    })) as RuleProviderRow | null
    if (!existing) {
      return NextResponse.json({ error: '规则集不存在' }, { status: 404 })
    }

    const baseUrl = getTrustedBaseUrl(request)

    // 轮换中转令牌
    if (rotateToken === true) {
      if (existing.type !== 'http' || existing.proxyMode !== 'relay') {
        return NextResponse.json({ error: '仅已开启本地中转的 HTTP 规则集可重置令牌' }, { status: 400 })
      }
      const updated = (await prisma.ruleProvider.update({
        where: { id: existing.id },
        data: { relayToken: nanoid(32) },
      })) as RuleProviderRow

      const sync = await syncConfigsForProvider(updated, { baseUrl })
      const [lookups, cache] = await Promise.all([
        loadFetchProxyLookupMaps([updated]),
        getRuleProviderCacheSummary({ id: updated.id, url: updated.url }),
      ])

      return NextResponse.json({
        ...serializeProvider(updated, sync.affected, { baseUrl, lookups, cache }),
        affectedConfigs: sync.affected,
        failedConfigs: sync.failures,
      })
    }

    const parsed = parseProviderPayload(parsedBody.data, { partial: true })
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 })
    }
    const value = parsed.value

    let nextFetchProxy: string | null | undefined = undefined
    if (parsedBody.data.fetchProxy !== undefined) {
      const proxyResult = await validateAndNormalizeFetchProxy(
        parsedBody.data.fetchProxy,
        existing.fetchProxy
      )
      if (!proxyResult.ok) {
        return NextResponse.json({ error: proxyResult.error }, { status: 400 })
      }
      nextFetchProxy = proxyResult.serialized
    }

    if (Object.keys(value).length === 0 && nextFetchProxy === undefined) {
      return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 })
    }

    const nextType = value.type ?? existing.type
    const nextFormat = value.format ?? existing.format
    const nextName = value.name ?? existing.name
    const nextUrl = value.url ?? existing.url
    const nextPath =
      value.path !== undefined
        ? value.path || (nextType === 'http' ? defaultPath(nextName, nextFormat) : '')
        : existing.path
    const nextProxyMode: 'direct' | 'relay' =
      nextType === 'http'
        ? (value.proxyMode ?? (existing.proxyMode === 'relay' ? 'relay' : 'direct'))
        : 'direct'
    const nextRelayToken =
      nextProxyMode === 'relay'
        ? (existing.relayToken?.trim() || nanoid(32))
        : existing.relayToken

    if (nextType === 'http' && !nextUrl.trim()) {
      return NextResponse.json({ error: 'http 类型必须填写 url' }, { status: 400 })
    }
    if (nextType === 'file' && !nextPath.trim()) {
      return NextResponse.json({ error: 'file 类型必须填写 path' }, { status: 400 })
    }

    const updateData: Record<string, unknown> = {
      ...value,
      path: nextPath,
      proxyMode: nextProxyMode,
      relayToken: nextRelayToken,
    }
    if (nextFetchProxy !== undefined) {
      updateData.fetchProxy = nextFetchProxy
    }

    const updated = (await prisma.ruleProvider.update({
      where: { id: existing.id },
      data: updateData,
    })) as RuleProviderRow

    const cacheInvalidated =
      existing.url !== updated.url ||
      existing.format !== updated.format ||
      existing.type !== updated.type
    if (cacheInvalidated) {
      await deleteRuleProviderCache(existing.id)
    }

    const yamlChanged =
      existing.name !== updated.name ||
      existing.type !== updated.type ||
      existing.behavior !== updated.behavior ||
      existing.format !== updated.format ||
      existing.url !== updated.url ||
      existing.path !== updated.path ||
      existing.interval !== updated.interval ||
      existing.extra !== updated.extra ||
      existing.proxyMode !== updated.proxyMode ||
      (updated.proxyMode === 'relay' && existing.relayToken !== updated.relayToken)

    const renamedFrom = existing.name !== updated.name ? existing.name : undefined
    const sync = yamlChanged
      ? await syncConfigsForProvider(updated, { renamedFrom, baseUrl })
      : { affected: 0, failures: [] }

    const [lookups, cache, usage] = await Promise.all([
      loadFetchProxyLookupMaps([updated]),
      updated.type === 'http' && updated.proxyMode === 'relay'
        ? getRuleProviderCacheSummary({ id: updated.id, url: updated.url })
        : Promise.resolve<RuleProviderCacheSummary | undefined>(undefined),
      yamlChanged ? Promise.resolve(null) : countProviderUsage(),
    ])
    const usageCount = usage ? (usage.get(updated.id) ?? 0) : sync.affected

    return NextResponse.json({
      ...serializeProvider(updated, usageCount, { baseUrl, lookups, cache }),
      affectedConfigs: sync.affected,
      failedConfigs: sync.failures,
    })
  } catch (error) {
    console.error('更新规则集失败:', error)
    return NextResponse.json({ error: '更新规则集失败' }, { status: 500 })
  }
}

// DELETE /api/rule-providers?id=&force=1 - 删除规则集（被引用时默认拒绝）
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()
    const force = searchParams.get('force') === '1'

    if (!id) {
      return NextResponse.json({ error: '缺少规则集 ID' }, { status: 400 })
    }

    const existing = (await prisma.ruleProvider.findUnique({
      where: { id },
    })) as RuleProviderRow | null
    if (!existing) {
      return NextResponse.json({ error: '规则集不存在' }, { status: 404 })
    }

    const configs = await findConfigsUsingProvider(id)
    if (configs.length > 0 && !force) {
      return NextResponse.json(
        {
          error: `该规则集被 ${configs.length} 份配置引用，删除将移除相关 RULE-SET 规则`,
          configs,
        },
        { status: 409 }
      )
    }

    const sync =
      configs.length > 0
        ? await removeProviderReferences(existing, { baseUrl: getTrustedBaseUrl(request) })
        : { affected: 0, failures: [] }
    await prisma.ruleProvider.delete({ where: { id } })
    await deleteRuleProviderCache(id)

    return NextResponse.json({
      success: true,
      affectedConfigs: sync.affected,
      failedConfigs: sync.failures,
    })
  } catch (error) {
    console.error('删除规则集失败:', error)
    return NextResponse.json({ error: '删除规则集失败' }, { status: 500 })
  }
}
