import { NextRequest, NextResponse } from 'next/server'
import { nanoid } from 'nanoid'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'
import { applyRuleProviderUrlReplace, isValidHttpUrl } from '@/lib/clash-rule-providers'
import { deleteRuleProviderCache } from '@/lib/rule-provider-cache'
import {
  assertFetchProxyChannelUsable,
  assertFetchProxyNodeUsable,
  mergeManualFetchProxyPassword,
  serializeFetchProxy,
  validateFetchProxyInput,
  type SubscriptionFetchProxyConfig,
} from '@/lib/subscription-fetch-proxy'
import {
  findConfigsUsingProviders,
  parseUniqueProviderIds,
  removeMultipleProviderReferences,
  syncConfigsForProviders,
  type RuleProviderRow,
} from '@/lib/rule-provider-service'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_BATCH_IDS = 500
const PROXY_MODES = new Set(['direct', 'relay'])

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

// POST /api/rule-providers/batch - 批量更新或批量删除规则集
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }

    const { action, ids: rawIds } = parsedBody.data
    const parsedIds = parseUniqueProviderIds(rawIds)
    if (!parsedIds.ok) {
      return NextResponse.json({ error: `ids ${parsedIds.error}` }, { status: 400 })
    }
    const ids = parsedIds.ids
    if (ids.length === 0) {
      return NextResponse.json({ error: '请至少选择一个规则集' }, { status: 400 })
    }
    if (ids.length > MAX_BATCH_IDS) {
      return NextResponse.json({ error: `单次最多操作 ${MAX_BATCH_IDS} 个规则集` }, { status: 400 })
    }

    const rows = (await prisma.ruleProvider.findMany({
      where: { id: { in: ids } },
    })) as RuleProviderRow[]

    if (rows.length === 0) {
      return NextResponse.json({ error: '所选规则集不存在' }, { status: 404 })
    }

    const baseUrl = getTrustedBaseUrl(request)

    if (action === 'delete') {
      const force = parsedBody.data.force === true
      const rowIds = rows.map((row) => row.id)
      const configs = await findConfigsUsingProviders(rowIds)
      if (configs.length > 0 && !force) {
        return NextResponse.json(
          {
            error: `选中的规则集被 ${configs.length} 份配置引用，删除将移除相关 RULE-SET 规则`,
            configs,
          },
          { status: 409 }
        )
      }

      const sync =
        configs.length > 0
          ? await removeMultipleProviderReferences(rows, { baseUrl })
          : { affected: 0, failures: [] }
      if (sync.failures.length > 0) {
        return NextResponse.json(
          {
            error: `以下配置清除引用失败，已中止删除以避免悬空引用：${sync.failures.join('、')}`,
            failedConfigs: sync.failures,
          },
          { status: 500 }
        )
      }

      await prisma.ruleProvider.deleteMany({ where: { id: { in: rowIds } } })
      await Promise.all(rowIds.map((id) => deleteRuleProviderCache(id)))

      return NextResponse.json({
        deletedCount: rows.length,
        affectedConfigs: sync.affected,
        failedConfigs: sync.failures,
      })
    }

    if (action !== 'update') {
      return NextResponse.json({ error: 'action 必须为 update 或 delete' }, { status: 400 })
    }

    const rawPatch = parsedBody.data.patch
    if (!isPlainObject(rawPatch)) {
      return NextResponse.json({ error: 'patch 必须是对象' }, { status: 400 })
    }

    let nextProxyMode: 'direct' | 'relay' | undefined
    if (rawPatch.proxyMode !== undefined) {
      if (typeof rawPatch.proxyMode !== 'string' || !PROXY_MODES.has(rawPatch.proxyMode.trim())) {
        return NextResponse.json({ error: 'proxyMode 必须为 direct 或 relay' }, { status: 400 })
      }
      nextProxyMode = rawPatch.proxyMode.trim() as 'direct' | 'relay'
    }

    let nextFetchProxyConfig: SubscriptionFetchProxyConfig | undefined
    if (rawPatch.fetchProxy !== undefined) {
      const validatedProxy = validateFetchProxyInput(rawPatch.fetchProxy)
      if (!validatedProxy.ok) {
        return NextResponse.json({ error: validatedProxy.error }, { status: 400 })
      }
      if (validatedProxy.value.mode === 'node') {
        const usable = await assertFetchProxyNodeUsable(validatedProxy.value.nodeId!)
        if (!usable.ok) {
          return NextResponse.json({ error: usable.error }, { status: 400 })
        }
      }
      if (validatedProxy.value.mode === 'channel') {
        const usable = await assertFetchProxyChannelUsable(validatedProxy.value.channelId!)
        if (!usable.ok) {
          return NextResponse.json({ error: usable.error }, { status: 400 })
        }
      }
      nextFetchProxyConfig = validatedProxy.value
    }

    let nextInterval: number | undefined
    if (rawPatch.interval !== undefined) {
      const rawIv = rawPatch.interval
      const iv =
        typeof rawIv === 'number'
          ? rawIv
          : typeof rawIv === 'string' && rawIv.trim()
            ? Number(rawIv.trim())
            : NaN
      if (!Number.isFinite(iv) || !Number.isInteger(iv) || iv <= 0) {
        return NextResponse.json({ error: 'interval 必须为正整数（秒）' }, { status: 400 })
      }
      nextInterval = iv
    }

    let urlReplace: { search: string; replace: string } | undefined
    if (rawPatch.urlReplace !== undefined) {
      if (!isPlainObject(rawPatch.urlReplace)) {
        return NextResponse.json({ error: 'urlReplace 必须是对象' }, { status: 400 })
      }
      const search = typeof rawPatch.urlReplace.search === 'string' ? rawPatch.urlReplace.search : ''
      const replace =
        typeof rawPatch.urlReplace.replace === 'string' ? rawPatch.urlReplace.replace : ''
      if (!search.trim()) {
        return NextResponse.json({ error: 'URL 替换的查找文本不能为空' }, { status: 400 })
      }
      urlReplace = { search, replace }
    }

    const hasAnyField =
      nextProxyMode !== undefined ||
      nextFetchProxyConfig !== undefined ||
      nextInterval !== undefined ||
      urlReplace !== undefined
    if (!hasAnyField) {
      return NextResponse.json({ error: '请至少指定一项要修改的设置' }, { status: 400 })
    }

    const hasOnlyHttpFields = nextInterval === undefined
    let skippedFileCount = 0
    let urlMatchedCount = 0
    const urlInvalidNames: string[] = []

    const plannedUpdates: Array<{
      id: string
      data: Record<string, unknown>
      clearCache: boolean
      yamlChanged: boolean
    }> = []

    for (const row of rows) {
      const isHttp = row.type === 'http'
      if (!isHttp && hasOnlyHttpFields) {
        skippedFileCount += 1
        continue
      }

      const data: Record<string, unknown> = {}
      let clearCache = false
      let yamlChanged = false

      if (nextInterval !== undefined && row.interval !== nextInterval) {
        data.interval = nextInterval
        yamlChanged = true
      }

      if (isHttp) {
        if (nextProxyMode !== undefined) {
          if (row.proxyMode !== nextProxyMode) {
            data.proxyMode = nextProxyMode
            yamlChanged = true
            if (row.proxyMode === 'relay' && nextProxyMode === 'direct') {
              clearCache = true
            }
          }
          if (nextProxyMode === 'relay' && !row.relayToken?.trim()) {
            data.relayToken = nanoid(32)
            yamlChanged = true
          }
        }

        if (nextFetchProxyConfig !== undefined) {
          data.fetchProxy = serializeFetchProxy(
            mergeManualFetchProxyPassword(nextFetchProxyConfig, row.fetchProxy)
          )
        }

        if (urlReplace) {
          const replaced = applyRuleProviderUrlReplace(row.url, urlReplace.search, urlReplace.replace)
          if (replaced.changed) {
            urlMatchedCount += 1
            if (!isValidHttpUrl(replaced.url)) {
              urlInvalidNames.push(row.name)
            } else {
              data.url = replaced.url
              clearCache = true
              yamlChanged = true
            }
          }
        }
      }

      if (Object.keys(data).length > 0) {
        plannedUpdates.push({ id: row.id, data, clearCache, yamlChanged })
      }
    }

    if (urlInvalidNames.length > 0) {
      const preview = urlInvalidNames.slice(0, 5).join('、')
      const suffix = urlInvalidNames.length > 5 ? ` 等 ${urlInvalidNames.length} 个` : ''
      return NextResponse.json(
        { error: `URL 替换后以下规则集地址无效：${preview}${suffix}` },
        { status: 400 }
      )
    }

    if (plannedUpdates.length > 0) {
      await prisma.$transaction(
        plannedUpdates.map((item) =>
          prisma.ruleProvider.update({
            where: { id: item.id },
            data: item.data,
          })
        )
      )
    }

    const cacheResetIds = plannedUpdates.filter((u) => u.clearCache).map((u) => u.id)
    if (cacheResetIds.length > 0) {
      await Promise.all(cacheResetIds.map((id) => deleteRuleProviderCache(id)))
    }

    const yamlChangedIds = plannedUpdates.filter((u) => u.yamlChanged).map((u) => u.id)
    const sync =
      yamlChangedIds.length > 0
        ? await syncConfigsForProviders(yamlChangedIds, { baseUrl })
        : { affected: 0, failures: [] }

    return NextResponse.json({
      updatedCount: plannedUpdates.length,
      skippedFileCount,
      urlMatchedCount,
      affectedConfigs: sync.affected,
      failedConfigs: sync.failures,
      updatedIds: plannedUpdates.map((u) => u.id),
    })
  } catch (error) {
    console.error('批量操作规则集失败:', error)
    return NextResponse.json({ error: '批量操作规则集失败' }, { status: 500 })
  }
}
