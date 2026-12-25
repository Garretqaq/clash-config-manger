import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { fetchAndCacheRuleProvider } from '@/lib/rule-provider-cache'
import { parseUniqueProviderIds, type RuleProviderRow } from '@/lib/rule-provider-service'
import { parseFetchProxy, resolveFetchProxy } from '@/lib/subscription-fetch-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_REFRESH_IDS = 200
const REFRESH_CONCURRENCY = 4

interface RefreshItemResult {
  id: string
  name: string
  ok: boolean
  skipped?: boolean
  status?: string
  size?: number
  fetchedAt?: string
  error?: string
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// POST /api/rule-providers/refresh - 批量或单条强制刷新本地中转规则集缓存
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    if (!isPlainObject(body)) {
      return NextResponse.json({ error: '请求体必须是对象' }, { status: 400 })
    }

    const parsedIds = parseUniqueProviderIds(body.ids)
    if (!parsedIds.ok) {
      return NextResponse.json({ error: `ids ${parsedIds.error}` }, { status: 400 })
    }
    const ids = parsedIds.ids
    if (ids.length === 0) {
      return NextResponse.json({ error: '请至少选择一个规则集' }, { status: 400 })
    }
    if (ids.length > MAX_REFRESH_IDS) {
      return NextResponse.json({ error: `单次最多刷新 ${MAX_REFRESH_IDS} 个规则集` }, { status: 400 })
    }

    const rowsRaw = (await prisma.ruleProvider.findMany({
      where: { id: { in: ids } },
    })) as RuleProviderRow[]
    const rowById = new Map(rowsRaw.map((row) => [row.id, row]))

    const results: RefreshItemResult[] = []
    const queue: RuleProviderRow[] = []

    for (const id of ids) {
      const row = rowById.get(id)
      if (!row) continue
      if (row.type !== 'http' || row.proxyMode !== 'relay' || !row.url.trim()) {
        results.push({ id: row.id, name: row.name, ok: false, skipped: true })
        continue
      }
      queue.push(row)
    }

    const workerCount = Math.min(REFRESH_CONCURRENCY, queue.length)
    let cursor = 0

    const workers = Array.from({ length: workerCount }, async () => {
      while (cursor < queue.length) {
        const index = cursor
        cursor += 1
        const row = queue[index]
        try {
          const proxy = await resolveFetchProxy(parseFetchProxy(row.fetchProxy))
          const res = await fetchAndCacheRuleProvider(
            {
              id: row.id,
              url: row.url,
              format: row.format,
              interval: row.interval,
            },
            { force: true, proxy }
          )
          // force: true 时如果上游失败，内部会降级为 stale-cache 并返回旧缓存，这里明确标出失败状态
          if (res.status === 'stale-cache') {
            results.push({
              id: row.id,
              name: row.name,
              ok: false,
              status: res.status,
              size: res.meta.size,
              fetchedAt: new Date(res.meta.fetchedAt).toISOString(),
              error: '拉取上游失败，保留旧缓存',
            })
          } else {
            results.push({
              id: row.id,
              name: row.name,
              ok: true,
              status: res.status,
              size: res.meta.size,
              fetchedAt: new Date(res.meta.fetchedAt).toISOString(),
            })
          }
        } catch (error) {
          results.push({
            id: row.id,
            name: row.name,
            ok: false,
            error: error instanceof Error ? error.message : '拉取失败',
          })
        }
      }
    })

    await Promise.all(workers)

    const refreshed = results.filter((item) => item.ok).length
    const skipped = results.filter((item) => item.skipped).length
    const failed = results.filter((item) => !item.ok && !item.skipped).length

    return NextResponse.json({
      total: ids.length,
      refreshed,
      failed,
      skipped,
      results,
    })
  } catch (error) {
    console.error('刷新规则集缓存失败:', error)
    return NextResponse.json({ error: '刷新规则集缓存失败' }, { status: 500 })
  }
}
