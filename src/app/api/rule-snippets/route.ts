import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { parseRulesList, serializeRules, validateRules } from '@/lib/clash-rules'
import { parseProviderIds, parseUniqueProviderIds } from '@/lib/rule-provider-service'

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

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

function serializeSnippet(
  row: {
    id: string
    name: string
    description: string | null
    rules: string
    providerIds: string
    createdAt: Date
    updatedAt: Date
  },
  providerNames?: Map<string, string>
) {
  const providerIds = parseProviderIds(row.providerIds)
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    rules: serializeRules(parseRulesList(safeJson(row.rules))),
    providerIds,
    // 仅列表接口附带：引用的规则集现状（name 为 null 表示已被删除）
    ...(providerNames
      ? { providers: providerIds.map((id) => ({ id, name: providerNames.get(id) ?? null })) }
      : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

function safeJson(raw: unknown): unknown[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed : []
  } catch {
    return []
  }
}

function validateRulesPayload(
  raw: unknown,
  providerNames: string[]
): { ok: true; rules: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || !raw.every((item) => typeof item === 'string')) {
    return { ok: false, error: 'rules 必须是字符串数组' }
  }
  const rules = (raw as string[]).map((rule) => rule.trim()).filter(Boolean)
  const items = parseRulesList(rules)
  if (items.length !== rules.length) {
    return { ok: false, error: 'rules 中存在无法解析的规则行' }
  }
  const semantic = validateRules(items, { providerNames })
  if (!semantic.ok) {
    return { ok: false, error: semantic.errors[0] ?? 'rules 校验失败' }
  }
  return { ok: true, rules }
}

async function validateProviderIds(
  raw: unknown
): Promise<{ ok: true; ids: string[]; names: string[] } | { ok: false; error: string }> {
  if (raw === undefined) return { ok: true, ids: [], names: [] }
  const parsed = parseUniqueProviderIds(raw)
  if (!parsed.ok) {
    return { ok: false, error: `providerIds ${parsed.error}` }
  }
  const ids = parsed.ids
  if (ids.length === 0) return { ok: true, ids: [], names: [] }

  const rows = await prisma.ruleProvider.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  })
  if (rows.length !== ids.length) {
    return { ok: false, error: 'providerIds 包含不存在的规则集' }
  }
  const nameById = new Map(rows.map((row) => [row.id, row.name]))
  return { ok: true, ids, names: ids.map((id) => nameById.get(id) ?? '') }
}

async function providerNamesFor(ids: string[]): Promise<string[]> {
  if (ids.length === 0) return []
  const rows = await prisma.ruleProvider.findMany({
    where: { id: { in: ids } },
    select: { id: true, name: true },
  })
  const nameById = new Map(rows.map((row) => [row.id, row.name]))
  return ids.map((id) => nameById.get(id) ?? '')
}

// GET /api/rule-snippets - 规则片段列表
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'read' })
  if ("response" in auth) return auth.response

  try {
    const rows = await prisma.ruleSnippet.findMany({ orderBy: { createdAt: 'desc' } })
    const allIds = Array.from(new Set(rows.flatMap((row) => parseProviderIds(row.providerIds))))
    const providerRows = await prisma.ruleProvider.findMany({
      where: { id: { in: allIds } },
      select: { id: true, name: true },
    })
    const nameById = new Map(providerRows.map((row) => [row.id, row.name]))
    return NextResponse.json(rows.map((row) => serializeSnippet(row, nameById)))
  } catch (error) {
    console.error('获取规则片段失败:', error)
    return NextResponse.json({ error: '获取规则片段失败' }, { status: 500 })
  }
}

// POST /api/rule-snippets - 新建规则片段
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { name, description, rules, providerIds } = parsedBody.data

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: '片段名称不能为空' }, { status: 400 })
    }
    if (name.trim().length > 100) {
      return NextResponse.json({ error: '片段名称不能超过 100 个字符' }, { status: 400 })
    }
    if (description !== undefined && description !== null && typeof description !== 'string') {
      return NextResponse.json({ error: '片段描述格式无效' }, { status: 400 })
    }

    const providersResult = await validateProviderIds(providerIds)
    if (!providersResult.ok) {
      return NextResponse.json({ error: providersResult.error }, { status: 400 })
    }

    const rulesResult = validateRulesPayload(rules, providersResult.names)
    if (!rulesResult.ok) return NextResponse.json({ error: rulesResult.error }, { status: 400 })
    if (rulesResult.rules.length === 0) {
      return NextResponse.json({ error: '片段至少需要一条规则' }, { status: 400 })
    }

    const created = await prisma.ruleSnippet.create({
      data: {
        name: name.trim(),
        description: typeof description === 'string' && description.trim() ? description.trim() : null,
        rules: JSON.stringify(rulesResult.rules),
        providerIds: JSON.stringify(providersResult.ids),
      },
    })

    return NextResponse.json(serializeSnippet(created), { status: 201 })
  } catch (error) {
    console.error('创建规则片段失败:', error)
    return NextResponse.json({ error: '创建规则片段失败' }, { status: 500 })
  }
}

// PUT /api/rule-snippets - 更新规则片段
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { id, name, description, rules, providerIds } = parsedBody.data

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少片段 ID' }, { status: 400 })
    }

    const existing = await prisma.ruleSnippet.findUnique({ where: { id: id.trim() } })
    if (!existing) {
      return NextResponse.json({ error: '规则片段不存在' }, { status: 404 })
    }

    const data: Record<string, unknown> = {}

    if (name !== undefined) {
      if (typeof name !== 'string' || !name.trim()) {
        return NextResponse.json({ error: '片段名称不能为空' }, { status: 400 })
      }
      if (name.trim().length > 100) {
        return NextResponse.json({ error: '片段名称不能超过 100 个字符' }, { status: 400 })
      }
      data.name = name.trim()
    }
    if (description !== undefined) {
      if (description !== null && typeof description !== 'string') {
        return NextResponse.json({ error: '片段描述格式无效' }, { status: 400 })
      }
      data.description =
        typeof description === 'string' && description.trim() ? description.trim() : null
    }

    // 先确定本次生效的规则集引用，规则语义校验（RULE-SET 是否存在）依赖其名称
    let activeProviderNames: string[]
    if (providerIds !== undefined) {
      const providersResult = await validateProviderIds(providerIds)
      if (!providersResult.ok) {
        return NextResponse.json({ error: providersResult.error }, { status: 400 })
      }
      data.providerIds = JSON.stringify(providersResult.ids)
      activeProviderNames = providersResult.names
    } else {
      activeProviderNames = await providerNamesFor(parseProviderIds(existing.providerIds))
    }

    if (rules !== undefined) {
      const rulesResult = validateRulesPayload(rules, activeProviderNames)
      if (!rulesResult.ok) return NextResponse.json({ error: rulesResult.error }, { status: 400 })
      if (rulesResult.rules.length === 0) {
        return NextResponse.json({ error: '片段至少需要一条规则' }, { status: 400 })
      }
      data.rules = JSON.stringify(rulesResult.rules)
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 })
    }

    const updated = await prisma.ruleSnippet.update({ where: { id: existing.id }, data })
    return NextResponse.json(serializeSnippet(updated))
  } catch (error) {
    console.error('更新规则片段失败:', error)
    return NextResponse.json({ error: '更新规则片段失败' }, { status: 500 })
  }
}

// DELETE /api/rule-snippets?id= - 删除规则片段
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()
    if (!id) {
      return NextResponse.json({ error: '缺少片段 ID' }, { status: 400 })
    }

    await prisma.ruleSnippet.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '规则片段不存在' }, { status: 404 })
    }
    console.error('删除规则片段失败:', error)
    return NextResponse.json({ error: '删除规则片段失败' }, { status: 500 })
  }
}
