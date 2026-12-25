import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'
import { ClashParser } from '@/lib/clash-parser'
import { applyProxyFiltersAndPrefix } from '@/lib/clash-proxy-providers'
import { regenerateConfigsReferencingGroups } from '@/lib/subscription-sync'
import { reconcileProxyRuntime } from '@/lib/proxy-runtime/manager'
import type { ClashProxyConfig } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const RESERVED_KEYS = new Set(['name', 'type', 'server', 'port'])
const MAX_CONTENT_LENGTH = 5 * 1024 * 1024

function toNodeRow(proxy: ClashProxyConfig): {
  name: string
  type: string
  server: string
  port: number
  config: string
} {
  const config: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(proxy)) {
    if (!RESERVED_KEYS.has(key)) config[key] = value
  }
  return {
    name: proxy.name,
    type: proxy.type,
    server: typeof proxy.server === 'string' ? proxy.server : '',
    port: typeof proxy.port === 'number' ? proxy.port : 0,
    config: JSON.stringify(config),
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'write' })
  if ('response' in auth) return auth.response

  let body: Record<string, unknown>
  try {
    const parsed = await request.json()
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return NextResponse.json({ error: '请求体必须是对象' }, { status: 400 })
    }
    body = parsed as Record<string, unknown>
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
  }

  const content = typeof body.content === 'string' ? body.content : ''
  if (!content.trim()) {
    return NextResponse.json({ error: '导入内容不能为空' }, { status: 400 })
  }
  if (content.length > MAX_CONTENT_LENGTH) {
    return NextResponse.json({ error: '导入内容超过 5MB 限制' }, { status: 413 })
  }

  const preview = body.preview === true
  const groupId = typeof body.groupId === 'string' && body.groupId.trim() ? body.groupId.trim() : null
  const namePrefix = typeof body.namePrefix === 'string' ? body.namePrefix.trim() : ''
  const filter = typeof body.filter === 'string' ? body.filter.trim() : ''
  const excludeFilter = typeof body.excludeFilter === 'string' ? body.excludeFilter.trim() : ''

  if (groupId) {
    const group = await prisma.group.findUnique({ where: { id: groupId }, select: { id: true } })
    if (!group) {
      return NextResponse.json({ error: '目标分组不存在' }, { status: 404 })
    }
  }

  let proxies: ClashProxyConfig[]
  try {
    const parsed = ClashParser.parseContent(content)
    proxies = ClashParser.extractProxies(parsed).filter(ClashParser.validateProxy)
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '解析导入内容失败' },
      { status: 400 }
    )
  }
  if (proxies.length === 0) {
    return NextResponse.json({ error: '未解析出有效的代理节点' }, { status: 400 })
  }

  const normalized = applyProxyFiltersAndPrefix(
    proxies.map(ClashParser.normalizeProxy),
    { filter, excludeFilter, namePrefix, dedupeNames: false }
  )
  if (normalized.length === 0) {
    return NextResponse.json({ error: '应用过滤规则后未保留任何有效节点' }, { status: 400 })
  }

  const rows = normalized.map(toNodeRow)

  if (preview) {
    return NextResponse.json({
      total: rows.length,
      nodes: rows.map((row) => ({ ...row, config: JSON.parse(row.config) as Record<string, unknown> })),
    })
  }

  await prisma.proxyNode.createMany({
    data: rows.map((row) => ({ ...row, groupId })),
  })

  if (groupId) {
    try {
      await regenerateConfigsReferencingGroups([groupId], getTrustedBaseUrl(request))
    } catch (error) {
      console.error('批量导入节点后重生成配置失败:', error)
    }
  }
  await reconcileProxyRuntime().catch((error) => {
    console.error('批量导入节点后重载代理运行时失败:', error)
  })

  return NextResponse.json({ created: rows.length })
}
