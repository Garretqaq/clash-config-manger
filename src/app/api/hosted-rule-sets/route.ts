import { NextRequest, NextResponse } from 'next/server'
import { nanoid } from 'nanoid'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BEHAVIORS = new Set(['domain', 'ipcidr', 'classical'])
const FORMATS = new Set(['yaml', 'text'])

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

function validateName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: '名称不能为空' }
  }
  const name = raw.trim()
  if (name.length > 100) return { ok: false, error: '名称不能超过 100 个字符' }
  if (name.includes('/')) return { ok: false, error: '名称不能包含 "/"' }
  return { ok: true, name }
}

function buildUrl(baseUrl: string, token: string, name: string): string {
  return `${baseUrl}/api/ruleset/${token}/${encodeURIComponent(name)}`
}

function serializeRuleSet(
  row: {
    id: string
    name: string
    behavior: string
    format: string
    content: string
    token: string
    createdAt: Date
    updatedAt: Date
  },
  baseUrl: string
) {
  return {
    id: row.id,
    name: row.name,
    behavior: row.behavior,
    format: row.format,
    content: row.content,
    token: row.token,
    url: buildUrl(baseUrl, row.token, row.name),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

// GET /api/hosted-rule-sets - 列表
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'read' })
  if ("response" in auth) return auth.response

  try {
    const baseUrl = getTrustedBaseUrl(request)
    const rows = await prisma.hostedRuleSet.findMany({ orderBy: { name: 'asc' } })
    return NextResponse.json(rows.map((row) => serializeRuleSet(row, baseUrl)))
  } catch (error) {
    console.error('获取托管规则集失败:', error)
    return NextResponse.json({ error: '获取托管规则集失败' }, { status: 500 })
  }
}

// POST /api/hosted-rule-sets - 新建
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { name, behavior, format, content } = parsedBody.data

    const nameResult = validateName(name)
    if (!nameResult.ok) return NextResponse.json({ error: nameResult.error }, { status: 400 })

    const normalizedBehavior = typeof behavior === 'string' && behavior.trim() ? behavior.trim() : 'domain'
    if (!BEHAVIORS.has(normalizedBehavior)) {
      return NextResponse.json({ error: 'behavior 必须为 domain、ipcidr 或 classical' }, { status: 400 })
    }

    const normalizedFormat = typeof format === 'string' && format.trim() ? format.trim() : 'yaml'
    if (!FORMATS.has(normalizedFormat)) {
      return NextResponse.json({ error: 'format 必须为 yaml 或 text' }, { status: 400 })
    }

    if (typeof content !== 'string' || !content.trim()) {
      return NextResponse.json({ error: '规则内容不能为空' }, { status: 400 })
    }

    const existing = await prisma.hostedRuleSet.findUnique({ where: { name: nameResult.name } })
    if (existing) {
      return NextResponse.json({ error: '同名托管规则集已存在' }, { status: 409 })
    }

    const created = await prisma.hostedRuleSet.create({
      data: {
        name: nameResult.name,
        behavior: normalizedBehavior,
        format: normalizedFormat,
        content,
        token: nanoid(32),
      },
    })

    return NextResponse.json(serializeRuleSet(created, getTrustedBaseUrl(request)), { status: 201 })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2002')) {
      return NextResponse.json({ error: '同名托管规则集已存在' }, { status: 409 })
    }
    console.error('创建托管规则集失败:', error)
    return NextResponse.json({ error: '创建托管规则集失败' }, { status: 500 })
  }
}

// PUT /api/hosted-rule-sets - 更新
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { id, name, behavior, format, content } = parsedBody.data

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少托管规则集 ID' }, { status: 400 })
    }

    const existing = await prisma.hostedRuleSet.findUnique({ where: { id: id.trim() } })
    if (!existing) {
      return NextResponse.json({ error: '托管规则集不存在' }, { status: 404 })
    }

    const data: Record<string, unknown> = {}

    if (name !== undefined) {
      const nameResult = validateName(name)
      if (!nameResult.ok) return NextResponse.json({ error: nameResult.error }, { status: 400 })
      data.name = nameResult.name
    }
    if (behavior !== undefined) {
      if (typeof behavior !== 'string' || !BEHAVIORS.has(behavior.trim())) {
        return NextResponse.json({ error: 'behavior 必须为 domain、ipcidr 或 classical' }, { status: 400 })
      }
      data.behavior = behavior.trim()
    }
    if (format !== undefined) {
      if (typeof format !== 'string' || !FORMATS.has(format.trim())) {
        return NextResponse.json({ error: 'format 必须为 yaml 或 text' }, { status: 400 })
      }
      data.format = format.trim()
    }
    if (content !== undefined) {
      if (typeof content !== 'string' || !content.trim()) {
        return NextResponse.json({ error: '规则内容不能为空' }, { status: 400 })
      }
      data.content = content
    }

    if (Object.keys(data).length === 0) {
      return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 })
    }

    const updated = await prisma.hostedRuleSet.update({
      where: { id: existing.id },
      data,
    })

    return NextResponse.json(serializeRuleSet(updated, getTrustedBaseUrl(request)))
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2002')) {
      return NextResponse.json({ error: '同名托管规则集已存在' }, { status: 409 })
    }
    console.error('更新托管规则集失败:', error)
    return NextResponse.json({ error: '更新托管规则集失败' }, { status: 500 })
  }
}

// DELETE /api/hosted-rule-sets?id= - 删除
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'rule-sets', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()
    if (!id) {
      return NextResponse.json({ error: '缺少托管规则集 ID' }, { status: 400 })
    }

    await prisma.hostedRuleSet.delete({ where: { id } })
    return NextResponse.json({ success: true })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '托管规则集不存在' }, { status: 404 })
    }
    console.error('删除托管规则集失败:', error)
    return NextResponse.json({ error: '删除托管规则集失败' }, { status: 500 })
  }
}
