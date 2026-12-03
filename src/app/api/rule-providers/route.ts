import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'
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

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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
const KNOWN_KEYS = new Set(['name', 'type', 'behavior', 'format', 'url', 'path', 'interval'])

function defaultPath(name: string, format: string): string {
  const ext = format === 'text' ? 'txt' : format === 'mrs' ? 'mrs' : 'yaml'
  const safe = name.replace(/[\\/:*?"<>|\s]+/g, '_')
  return `./ruleset/${safe}.${ext}`
}

/** 规则集入库字段；extra 为透传键的 JSON 字符串 */
type ParsedProvider = RuleProviderPayload & { extra: string }

const EXTRA_MAX_LENGTH = 2048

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

function serializeProvider(row: RuleProviderRow, usageCount: number) {
  return {
    id: row.id,
    name: row.name,
    type: row.type,
    behavior: row.behavior,
    format: row.format,
    url: row.url,
    path: row.path,
    interval: row.interval,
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
  if ("response" in auth) return auth.response

  try {
    await ensurePresetRuleProviders()

    const [rows, usage] = await Promise.all([
      prisma.ruleProvider.findMany({
        orderBy: [{ presetTag: 'asc' }, { name: 'asc' }],
      }),
      countProviderUsage(),
    ])

    return NextResponse.json(
      (rows as RuleProviderRow[]).map((row) => serializeProvider(row, usage.get(row.id) ?? 0))
    )
  } catch (error) {
    console.error('获取规则集库失败:', error)
    return NextResponse.json({ error: '获取规则集库失败' }, { status: 500 })
  }
}

// POST /api/rule-providers - 新建规则集
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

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
    const path = value.path || defaultPath(value.name, value.format)

    const created = await prisma.ruleProvider.create({
      data: { ...value, path, isPreset: false },
    })

    return NextResponse.json(serializeProvider(created as RuleProviderRow, 0), { status: 201 })
  } catch (error) {
    console.error('创建规则集失败:', error)
    return NextResponse.json({ error: '创建规则集失败' }, { status: 500 })
  }
}

// PUT /api/rule-providers - 更新规则集（改名时联动重写引用它的 RULE-SET 规则）
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { id } = parsedBody.data

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少规则集 ID' }, { status: 400 })
    }

    const existing = (await prisma.ruleProvider.findUnique({
      where: { id: id.trim() },
    })) as RuleProviderRow | null
    if (!existing) {
      return NextResponse.json({ error: '规则集不存在' }, { status: 404 })
    }

    const parsed = parseProviderPayload(parsedBody.data, { partial: true })
    if (!parsed.ok) {
      return NextResponse.json({ error: parsed.error }, { status: 400 })
    }
    const value = parsed.value

    if (Object.keys(value).length === 0) {
      return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 })
    }

    const nextType = value.type ?? existing.type
    const nextFormat = value.format ?? existing.format
    const nextName = value.name ?? existing.name
    const nextPath =
      value.path !== undefined
        ? value.path || (nextType === 'http' ? defaultPath(nextName, nextFormat) : '')
        : existing.path

    const updated = (await prisma.ruleProvider.update({
      where: { id: existing.id },
      data: { ...value, path: nextPath },
    })) as RuleProviderRow

    const renamedFrom = existing.name !== updated.name ? existing.name : undefined
    const sync = await syncConfigsForProvider(updated, {
      renamedFrom,
      baseUrl: getTrustedBaseUrl(request),
    })

    return NextResponse.json({
      ...serializeProvider(updated, sync.affected),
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
  if ("response" in auth) return auth.response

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
