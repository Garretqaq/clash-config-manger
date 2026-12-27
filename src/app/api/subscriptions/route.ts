import { NextRequest, NextResponse } from 'next/server'
import { nanoid } from 'nanoid'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { maskUrlText, shouldMaskSubscriptionUrls } from '@/lib/permissions'
import { getTrustedBaseUrl } from '@/lib/base-url'
import { ClashParser } from '@/lib/clash-parser'
import {
  assertFetchProxyChannelUsable,
  assertFetchProxyNodeUsable,
  findFetchProxyChannel,
  findFetchProxyNode,
  parseFetchProxy,
  resolveFetchProxy,
  serializeFetchProxy,
  toFetchProxyPayload,
  validateFetchProxyInput,
} from '@/lib/subscription-fetch-proxy'
import {
  DEFAULT_PROVIDER_INTERVAL,
  applyProxyFiltersAndPrefix,
  compileClashRegex,
} from '@/lib/clash-proxy-providers'
import { regenerateConfigsReferencingTargets } from '@/lib/subscription-sync'
import {
  syncAllEnabledRemoteSubscriptions,
  syncSubscriptionById,
} from '@/lib/subscription-sync-runner'
import {
  DEFAULT_AUTO_SYNC_INTERVAL,
  computeNextSyncAt,
  maskUrlsInText,
  validateAutoSyncOptions,
} from '@/lib/subscription-schedule-utils'
import { findConfigsReferencingTargets } from '@/lib/node-group-references'
import { detachGroupFromChannels, detachNodesFromChannels } from '@/lib/proxy-runtime/store'
import { reconcileProxyRuntime } from '@/lib/proxy-runtime/manager'

// Mark as dynamic route
export const dynamic = 'force-dynamic'

async function resyncProxyRuntime() {
  try {
    await reconcileProxyRuntime()
  } catch (error) {
    console.error('订阅变更后重载代理运行时失败:', error)
  }
}

const PROXY_MODES = new Set(['direct', 'relay'])
const MIN_INTERVAL = 60
const MAX_INTERVAL = 604800

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  )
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

/** 订阅名下的全部分组 ID（同步后的联动重生成与删除前预警都要用） */
async function listSubscriptionGroupIds(subscriptionId: string): Promise<string[]> {
  const groups = await prisma.group.findMany({
    where: { subscriptionId },
    select: { id: true },
  })
  return groups.map((group) => group.id)
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

function buildRelayUrl(baseUrl: string, token: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/api/proxy-provider/${token}`
}

async function ensureProviderToken(sub: { id: string; providerToken: string | null }): Promise<string> {
  if (sub.providerToken && sub.providerToken.trim()) {
    return sub.providerToken.trim()
  }
  const token = nanoid(32)
  await prisma.subscription.update({
    where: { id: sub.id },
    data: { providerToken: token },
  })
  return token
}

interface ParsedProviderOptions {
  proxyMode?: string
  interval?: number
  namePrefix?: string
  filter?: string
  excludeFilter?: string
  fetchProxy?: string
}

function validateProviderOptions(
  data: Record<string, unknown>,
  options: { partial?: boolean } = {}
): { ok: true; value: ParsedProviderOptions } | { ok: false; error: string } {
  const partial = options.partial === true
  const value: ParsedProviderOptions = {}

  if (data.proxyMode !== undefined) {
    if (typeof data.proxyMode !== 'string' || !PROXY_MODES.has(data.proxyMode)) {
      return { ok: false, error: 'proxyMode 必须为 direct 或 relay' }
    }
    value.proxyMode = data.proxyMode
  }

  if (data.interval !== undefined) {
    const raw = data.interval
    const iv =
      typeof raw === 'number'
        ? raw
        : typeof raw === 'string' && raw.trim()
          ? Number(raw.trim())
          : NaN
    if (!Number.isInteger(iv) || iv < MIN_INTERVAL || iv > MAX_INTERVAL) {
      return {
        ok: false,
        error: `刷新间隔必须为 ${MIN_INTERVAL}-${MAX_INTERVAL} 之间的整数（秒）`,
      }
    }
    value.interval = iv
  } else if (!partial) {
    value.interval = DEFAULT_PROVIDER_INTERVAL
  }

  if (data.namePrefix !== undefined) {
    if (typeof data.namePrefix !== 'string') {
      return { ok: false, error: '节点前缀格式无效' }
    }
    if (data.namePrefix.length > 60) {
      return { ok: false, error: '节点前缀不能超过 60 个字符' }
    }
    // 故意保留尾随空格（例如 "[机场A] "）
    value.namePrefix = data.namePrefix
  } else if (!partial) {
    value.namePrefix = ''
  }

  if (data.filter !== undefined) {
    if (typeof data.filter !== 'string') {
      return { ok: false, error: '包含正则格式无效' }
    }
    const trimmed = data.filter.trim()
    if (trimmed.length > 512) {
      return { ok: false, error: '包含正则不能超过 512 个字符' }
    }
    if (trimmed) {
      const compiled = compileClashRegex(trimmed)
      if (!compiled.ok) {
        return { ok: false, error: `包含正则语法无效：${compiled.error}` }
      }
    }
    value.filter = trimmed
  } else if (!partial) {
    value.filter = ''
  }

  if (data.excludeFilter !== undefined) {
    if (typeof data.excludeFilter !== 'string') {
      return { ok: false, error: '排除正则格式无效' }
    }
    const trimmed = data.excludeFilter.trim()
    if (trimmed.length > 512) {
      return { ok: false, error: '排除正则不能超过 512 个字符' }
    }
    if (trimmed) {
      const compiled = compileClashRegex(trimmed)
      if (!compiled.ok) {
        return { ok: false, error: `排除正则语法无效：${compiled.error}` }
      }
    }
    value.excludeFilter = trimmed
  } else if (!partial) {
    value.excludeFilter = ''
  }

  if (data.fetchProxy !== undefined) {
    const result = validateFetchProxyInput(data.fetchProxy)
    if (!result.ok) {
      return { ok: false, error: result.error }
    }
    value.fetchProxy = serializeFetchProxy(result.value)
  } else if (!partial) {
    // 未提交时按「沿用全局配置」处理
    value.fetchProxy = serializeFetchProxy(parseFetchProxy(null))
  }

  return { ok: true, value }
}

// GET /api/subscriptions - 获取所有订阅
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'subscriptions', level: 'read' })
  if ('response' in auth) return auth.response

  try {
    const baseUrl = getTrustedBaseUrl(request)

    // ponytail: select 排除 yamlContent —— 列表页不用它，整份 YAML 白传
    const subscriptions = await prisma.subscription.findMany({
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
        autoSync: true,
        syncInterval: true,
        lastSyncStatus: true,
        lastSyncError: true,
        nextSyncAt: true,
        lastSyncAt: true,
        fetchProxy: true,
        _count: { select: { nodes: true } },
        groups: {
          select: { id: true, name: true, _count: { select: { nodes: true } } },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    })

    const maskUrls = shouldMaskSubscriptionUrls(auth.user)
    const withRelayUrls = await Promise.all(
      subscriptions.map(async (sub) => {
        const token = await ensureProviderToken(sub)
        const fetchProxyConfig = parseFetchProxy(sub.fetchProxy)
        const hasUrl = Boolean(sub.url && sub.url.trim())
        return {
          ...sub,
          url: maskUrls && hasUrl ? maskUrlText(sub.url) : sub.url,
          lastSyncError:
            maskUrls && sub.lastSyncError ? maskUrlsInText(sub.lastSyncError) : sub.lastSyncError,
          ...(maskUrls ? { urlMasked: true, proxyMode: 'relay' } : {}),
          providerToken: token,
          relayUrl: buildRelayUrl(baseUrl, token),
          fetchProxy: toFetchProxyPayload(
            fetchProxyConfig,
            await findFetchProxyNode(fetchProxyConfig),
            await findFetchProxyChannel(fetchProxyConfig)
          ),
        }
      })
    )

    return NextResponse.json(withRelayUrls)
  } catch (error) {
    console.error('获取订阅失败:', error)
    return NextResponse.json({ error: '获取订阅失败' }, { status: 500 })
  }
}

// POST /api/subscriptions - 创建订阅
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'subscriptions', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { name, url, yamlContent } = parsedBody.data

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: '订阅名称不能为空' }, { status: 400 })
    }
    if (url !== undefined && url !== null && typeof url !== 'string') {
      return NextResponse.json({ error: '订阅链接格式无效' }, { status: 400 })
    }
    if (yamlContent !== undefined && yamlContent !== null && typeof yamlContent !== 'string') {
      return NextResponse.json({ error: 'YAML 内容格式无效' }, { status: 400 })
    }

    const optsResult = validateProviderOptions(parsedBody.data, { partial: false })
    if (!optsResult.ok) {
      return NextResponse.json({ error: optsResult.error }, { status: 400 })
    }

    if (optsResult.value.fetchProxy !== undefined) {
      const incoming = parseFetchProxy(optsResult.value.fetchProxy)
      if (incoming.mode === 'node') {
        const usable = await assertFetchProxyNodeUsable(incoming.nodeId!)
        if (!usable.ok) {
          return NextResponse.json({ error: usable.error }, { status: 400 })
        }
      }
      if (incoming.mode === 'channel') {
        const usable = await assertFetchProxyChannelUsable(incoming.channelId!)
        if (!usable.ok) {
          return NextResponse.json({ error: usable.error }, { status: 400 })
        }
      }
    }

    const trimmedName = name.trim()
    const trimmedUrl = typeof url === 'string' ? url.trim() : ''
    const hasYaml = typeof yamlContent === 'string' && yamlContent.trim() !== ''

    if (!trimmedUrl && !hasYaml) {
      return NextResponse.json({ error: '请提供订阅链接或订阅内容' }, { status: 400 })
    }

    if (trimmedUrl && !isValidHttpUrl(trimmedUrl)) {
      return NextResponse.json({ error: '订阅链接必须为有效的 http 或 https URL' }, { status: 400 })
    }

    const autoSyncResult = validateAutoSyncOptions(parsedBody.data, {
      partial: false,
      hasUrl: Boolean(trimmedUrl),
    })
    if (!autoSyncResult.ok) {
      return NextResponse.json({ error: autoSyncResult.error }, { status: 400 })
    }

    // 纯 YAML 导入没有远程链接，强制使用中转模式；有链接时默认直连
    const proxyMode = trimmedUrl ? (optsResult.value.proxyMode ?? 'direct') : 'relay'
    const interval = optsResult.value.interval ?? DEFAULT_PROVIDER_INTERVAL
    const namePrefix = optsResult.value.namePrefix ?? ''
    const filter = optsResult.value.filter ?? ''
    const excludeFilter = optsResult.value.excludeFilter ?? ''
    const fetchProxy = optsResult.value.fetchProxy ?? serializeFetchProxy(parseFetchProxy(null))
    const autoSync = autoSyncResult.value.autoSync ?? Boolean(trimmedUrl)
    const syncInterval = autoSyncResult.value.syncInterval ?? DEFAULT_AUTO_SYNC_INTERVAL
    const nextSyncAt = computeNextSyncAt({
      autoSync,
      enabled: true,
      hasUrl: Boolean(trimmedUrl),
      syncInterval,
    })

    // 先在事务外解析并校验节点内容，避免失败时留下孤儿订阅与空分组
    let normalizedProxies: ReturnType<typeof ClashParser.normalizeProxy>[] = []
    if (hasYaml) {
      let config
      try {
        config = ClashParser.parseContent(yamlContent as string)
      } catch {
        return NextResponse.json({ error: '订阅内容解析失败，请检查格式' }, { status: 400 })
      }
      const proxies = ClashParser.extractProxies(config)
      const validatedProxies = proxies.filter(ClashParser.validateProxy)
      if (validatedProxies.length === 0) {
        return NextResponse.json({ error: '未解析出有效的代理节点' }, { status: 400 })
      }
      normalizedProxies = applyProxyFiltersAndPrefix(
        validatedProxies.map(ClashParser.normalizeProxy),
        { filter, excludeFilter, namePrefix, dedupeNames: false }
      )
      if (normalizedProxies.length === 0) {
        return NextResponse.json({ error: '应用过滤规则后未保留任何有效节点' }, { status: 400 })
      }
    }

    const token = nanoid(32)
    const subscription = await prisma.$transaction(async (tx) => {
      // ponytail: 有 URL 就不存 yamlContent —— 同步时从 URL 拉最新，存整份快照既占空间又会读到旧数据。
      // 仅纯粘贴（无 URL）时保留 yaml 作为唯一的再同步源。
      const sub = await tx.subscription.create({
        data: {
          name: trimmedName,
          url: trimmedUrl,
          yamlContent: trimmedUrl ? null : (yamlContent as string) || null,
          providerToken: token,
          proxyMode,
          interval,
          namePrefix,
          filter,
          excludeFilter,
          autoSync,
          syncInterval,
          nextSyncAt,
          fetchProxy,
        },
      })

      const group = await tx.group.create({
        data: {
          name: `${trimmedName} - 默认`,
          type: 'select',
          subscriptionId: sub.id,
        },
      })

      if (normalizedProxies.length > 0) {
        const BATCH_SIZE = 500
        for (let i = 0; i < normalizedProxies.length; i += BATCH_SIZE) {
          const batch = normalizedProxies.slice(i, i + BATCH_SIZE)
          await tx.proxyNode.createMany({
            data: batch.map((proxy) => ({
              name: proxy.name,
              type: proxy.type,
              server: proxy.server,
              port: Number(proxy.port),
              config: JSON.stringify(proxy.config),
              subscriptionId: sub.id,
              groupId: group.id,
            })),
          })
        }
      }

      return sub
    })

    const baseUrl = getTrustedBaseUrl(request)
    await resyncProxyRuntime()
    return NextResponse.json(
      {
        ...subscription,
        relayUrl: buildRelayUrl(baseUrl, token),
        nodeCount: normalizedProxies.length,
      },
      { status: 201 }
    )
  } catch (error) {
    console.error('创建订阅失败:', error)
    return NextResponse.json({ error: '创建订阅失败' }, { status: 500 })
  }
}

// PUT /api/subscriptions - 同步订阅、轮换中转令牌或更新信息
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'subscriptions', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const body = parsedBody.data
    const { id, action } = body
    const baseUrl = getTrustedBaseUrl(request)

    if (action === 'syncAll') {
      const result = await syncAllEnabledRemoteSubscriptions({ baseUrl })
      return NextResponse.json({
        success: true,
        total: result.total,
        succeeded: result.succeeded,
        failed: result.failed,
        skipped: result.skipped,
        configsUpdated: result.configsUpdated,
        configsFailed: result.configsFailed,
        results: result.results,
      })
    }

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少订阅 ID' }, { status: 400 })
    }
    const subId = id.trim()

    if (action === 'rotateToken') {
      const existing = await prisma.subscription.findUnique({
        where: { id: subId },
        select: { id: true },
      })
      if (!existing) {
        return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
      }

      const nextToken = nanoid(32)
      const updated = await prisma.subscription.update({
        where: { id: subId },
        data: { providerToken: nextToken },
      })

      let resync = { affected: 0, failures: [] as string[] }
      try {
        resync = await regenerateConfigsReferencingTargets({ subscriptionIds: [subId] }, baseUrl)
      } catch (err) {
        console.error('重置令牌后联动重生成配置失败:', err)
      }

      return NextResponse.json({
        ...updated,
        relayUrl: buildRelayUrl(baseUrl, nextToken),
        configsUpdated: resync.affected,
        configsFailed: resync.failures,
      })
    }

    if (action === 'sync') {
      const result = await syncSubscriptionById(subId, { trigger: 'manual', baseUrl })
      if (!result.ok) {
        return NextResponse.json({ error: result.error }, { status: result.status })
      }
      return NextResponse.json({
        success: true,
        count: result.count,
        groupId: result.groupId,
        groupName: result.groupName,
        stats: result.stats,
        configsUpdated: result.configsUpdated,
        configsFailed: result.configsFailed,
        skippedRegenerate: result.skippedRegenerate,
        lastSyncAt: result.lastSyncAt,
        nextSyncAt: result.nextSyncAt,
        ...(result.warning ? { warning: result.warning } : {}),
      })
    }

    // 更新订阅基础信息与代理集参数
    const { name, url, enabled } = body

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: '订阅名称不能为空' }, { status: 400 })
    }
    if (url !== undefined) {
      if (typeof url !== 'string') {
        return NextResponse.json({ error: '订阅链接格式无效' }, { status: 400 })
      }
      if (url.trim() && !isValidHttpUrl(url.trim())) {
        return NextResponse.json({ error: '订阅链接必须为有效的 http 或 https URL' }, { status: 400 })
      }
    }
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      return NextResponse.json({ error: 'enabled 必须为布尔值' }, { status: 400 })
    }

    const optsResult = validateProviderOptions(body, { partial: true })
    if (!optsResult.ok) {
      return NextResponse.json({ error: optsResult.error }, { status: 400 })
    }

    const existing = await prisma.subscription.findUnique({
      where: { id: subId },
      select: {
        id: true,
        url: true,
        enabled: true,
        proxyMode: true,
        providerToken: true,
        fetchProxy: true,
        autoSync: true,
        syncInterval: true,
        nextSyncAt: true,
      },
    })
    if (!existing) {
      return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    }

    const nextUrl = typeof url === 'string' ? url.trim() : existing.url
    const autoSyncResult = validateAutoSyncOptions(body, {
      partial: true,
      hasUrl: Boolean(nextUrl.trim()),
    })
    if (!autoSyncResult.ok) {
      return NextResponse.json({ error: autoSyncResult.error }, { status: 400 })
    }

    const hasAnyField =
      name !== undefined ||
      url !== undefined ||
      enabled !== undefined ||
      Object.keys(optsResult.value).length > 0 ||
      Object.keys(autoSyncResult.value).length > 0

    if (!hasAnyField) {
      return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 })
    }

    const nextProxyMode = optsResult.value.proxyMode ?? existing.proxyMode
    if (nextProxyMode === 'direct' && !nextUrl.trim()) {
      return NextResponse.json({ error: '直连模式必须填写远程订阅链接' }, { status: 400 })
    }

    const nextEnabled = typeof enabled === 'boolean' ? enabled : existing.enabled
    const nextAutoSync = nextUrl.trim()
      ? (autoSyncResult.value.autoSync ?? existing.autoSync)
      : false
    const nextSyncInterval = autoSyncResult.value.syncInterval ?? existing.syncInterval
    const scheduleEligible = nextAutoSync && nextEnabled && Boolean(nextUrl.trim())
    const shouldRecomputeNextSync =
      !existing.autoSync ||
      !existing.enabled ||
      !existing.nextSyncAt ||
      autoSyncResult.value.syncInterval !== undefined

    const nextSyncAt = scheduleEligible
      ? shouldRecomputeNextSync
        ? computeNextSyncAt({
            autoSync: nextAutoSync,
            enabled: nextEnabled,
            hasUrl: Boolean(nextUrl.trim()),
            syncInterval: nextSyncInterval,
          })
        : existing.nextSyncAt
      : null

    const nextToken = existing.providerToken || nanoid(32)

    if (optsResult.value.fetchProxy !== undefined) {
      const incoming = parseFetchProxy(optsResult.value.fetchProxy)
      if (incoming.mode === 'node') {
        const usable = await assertFetchProxyNodeUsable(incoming.nodeId!)
        if (!usable.ok) {
          return NextResponse.json({ error: usable.error }, { status: 400 })
        }
      }
      if (incoming.mode === 'channel') {
        const usable = await assertFetchProxyChannelUsable(incoming.channelId!)
        if (!usable.ok) {
          return NextResponse.json({ error: usable.error }, { status: 400 })
        }
      }
    }

    const subscription = await prisma.subscription.update({
      where: { id: subId },
      data: {
        ...(typeof name === 'string' ? { name: name.trim() } : {}),
        ...(typeof url === 'string' ? { url: nextUrl } : {}),
        ...(typeof enabled === 'boolean' ? { enabled } : {}),
        ...(optsResult.value.proxyMode !== undefined ? { proxyMode: optsResult.value.proxyMode } : {}),
        ...(optsResult.value.interval !== undefined ? { interval: optsResult.value.interval } : {}),
        ...(optsResult.value.namePrefix !== undefined ? { namePrefix: optsResult.value.namePrefix } : {}),
        ...(optsResult.value.filter !== undefined ? { filter: optsResult.value.filter } : {}),
        ...(optsResult.value.excludeFilter !== undefined
          ? { excludeFilter: optsResult.value.excludeFilter }
          : {}),
        ...(optsResult.value.fetchProxy !== undefined
          ? { fetchProxy: optsResult.value.fetchProxy }
          : {}),
        autoSync: nextAutoSync,
        ...(autoSyncResult.value.syncInterval !== undefined
          ? { syncInterval: autoSyncResult.value.syncInterval }
          : {}),
        nextSyncAt,
        ...(!existing.providerToken ? { providerToken: nextToken } : {}),
      },
    })

    let resync = { affected: 0, failures: [] as string[] }
    try {
      resync = await regenerateConfigsReferencingTargets({ subscriptionIds: [subId] }, baseUrl)
    } catch (err) {
      console.error('更新订阅后联动重生成配置失败:', err)
    }

    const updatedFetchProxy = parseFetchProxy(subscription.fetchProxy)
    await resyncProxyRuntime()
    return NextResponse.json({
      ...subscription,
      relayUrl: buildRelayUrl(baseUrl, nextToken),
      fetchProxy: toFetchProxyPayload(
        updatedFetchProxy,
        await findFetchProxyNode(updatedFetchProxy),
        await findFetchProxyChannel(updatedFetchProxy)
      ),
      configsUpdated: resync.affected,
      configsFailed: resync.failures,
    })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    }
    console.error('操作订阅失败:', error)
    return NextResponse.json({ error: '操作订阅失败' }, { status: 500 })
  }
}

// DELETE /api/subscriptions - 删除订阅
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'subscriptions', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()
    const force = searchParams.get('force') === 'true'

    if (!id) {
      return NextResponse.json({ error: '缺少订阅 ID' }, { status: 400 })
    }

    const groupIds = await listSubscriptionGroupIds(id)

    // 删除前预警：本订阅的分组或代理集可能被配置引用，删除会让那些引用失效
    if (!force) {
      const referencedConfigs = await findConfigsReferencingTargets({
        groupIds,
        subscriptionIds: [id],
      })
      if (referencedConfigs.length > 0) {
        return NextResponse.json(
          {
            error: `有 ${referencedConfigs.length} 份配置引用了该订阅或其分组，删除后这些引用会失效`,
            referencedConfigs,
          },
          { status: 409 }
        )
      }
    }

    const { deleted, deletedNodeIds } = await prisma.$transaction(async (tx) => {
      const existing = await tx.subscription.findUnique({
        where: { id },
        select: { id: true },
      })
      if (!existing) return { deleted: false, deletedNodeIds: [] as string[] }

      const subNodes = await tx.proxyNode.findMany({
        where: { subscriptionId: id },
        select: { id: true },
      })

      await tx.proxyNode.deleteMany({
        where: { subscriptionId: id },
      })

      await tx.group.deleteMany({
        where: { subscriptionId: id },
      })

      await tx.subscription.delete({
        where: { id },
      })
      return { deleted: true, deletedNodeIds: subNodes.map((n) => n.id) }
    })

    if (!deleted) {
      return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    }

    try {
      const baseUrl = getTrustedBaseUrl(request)
      await regenerateConfigsReferencingTargets(
        { groupIds, subscriptionIds: [id] },
        baseUrl
      )
    } catch (err) {
      console.error('删除订阅后联动重生成配置失败:', err)
    }

    try {
      await detachNodesFromChannels(deletedNodeIds)
      for (const groupId of groupIds) {
        await detachGroupFromChannels(groupId)
      }
    } catch (err) {
      console.error('删除订阅后清理代理通道引用失败:', err)
    }

    await resyncProxyRuntime()

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    }
    console.error('删除订阅失败:', error)
    return NextResponse.json({ error: '删除订阅失败' }, { status: 500 })
  }
}
