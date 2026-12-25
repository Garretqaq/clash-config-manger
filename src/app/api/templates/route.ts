import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { ClashGenerator } from '@/lib/clash-generator'

// Mark as dynamic route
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

// GET /api/templates - 获取所有模板
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'templates', level: 'read' })
  if ("response" in auth) return auth.response

  try {
    const templates = await prisma.template.findMany({
      orderBy: {
        createdAt: 'desc',
      },
    })

    return NextResponse.json(templates)
  } catch (error) {
    console.error('获取模板失败:', error)
    return NextResponse.json({ error: '获取模板失败' }, { status: 500 })
  }
}

// POST /api/templates - 创建模板
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'templates', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { name, description, content, isDefault = false } = parsedBody.data

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: '模板名称不能为空' }, { status: 400 })
    }
    if (description !== undefined && description !== null && typeof description !== 'string') {
      return NextResponse.json({ error: '模板描述格式无效' }, { status: 400 })
    }
    if (typeof content !== 'string') {
      return NextResponse.json({ error: '模板内容不能为空' }, { status: 400 })
    }
    if (typeof isDefault !== 'boolean') {
      return NextResponse.json({ error: 'isDefault 必须为布尔值' }, { status: 400 })
    }

    const validation = ClashGenerator.validateTemplate(content)
    if (!validation.valid) {
      return NextResponse.json({ error: validation.error }, { status: 400 })
    }

    const template = await prisma.$transaction(async (tx) => {
      if (isDefault) {
        await tx.template.updateMany({
          data: { isDefault: false },
        })
      }

      return tx.template.create({
        data: {
          name: name.trim(),
          description: description ?? null,
          content,
          isDefault,
        },
      })
    })

    return NextResponse.json(template, { status: 201 })
  } catch (error) {
    console.error('创建模板失败:', error)
    return NextResponse.json({ error: '创建模板失败' }, { status: 500 })
  }
}

// PUT /api/templates - 更新模板
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'templates', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { id, name, description, content, isDefault } = parsedBody.data

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少模板 ID' }, { status: 400 })
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: '模板名称不能为空' }, { status: 400 })
    }
    if (description !== undefined && description !== null && typeof description !== 'string') {
      return NextResponse.json({ error: '模板描述格式无效' }, { status: 400 })
    }
    if (isDefault !== undefined && typeof isDefault !== 'boolean') {
      return NextResponse.json({ error: 'isDefault 必须为布尔值' }, { status: 400 })
    }

    // 注意：即使传入空字符串 content: "" 也要触发校验，绝不跳过
    if (content !== undefined) {
      if (typeof content !== 'string') {
        return NextResponse.json({ error: '模板内容格式无效' }, { status: 400 })
      }
      const validation = ClashGenerator.validateTemplate(content)
      if (!validation.valid) {
        return NextResponse.json({ error: validation.error }, { status: 400 })
      }
    }

    if (
      name === undefined &&
      description === undefined &&
      content === undefined &&
      isDefault === undefined
    ) {
      return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 })
    }

    const templateId = id.trim()

    const template = await prisma.$transaction(async (tx) => {
      const existing = await tx.template.findUnique({
        where: { id: templateId },
        select: { id: true },
      })
      if (!existing) return null

      if (isDefault === true) {
        await tx.template.updateMany({
          where: { id: { not: templateId } },
          data: { isDefault: false },
        })
      }

      return tx.template.update({
        where: { id: templateId },
        data: {
          ...(typeof name === 'string' ? { name: name.trim() } : {}),
          ...(description !== undefined ? { description } : {}),
          ...(typeof content === 'string' ? { content } : {}),
          ...(typeof isDefault === 'boolean' ? { isDefault } : {}),
        },
      })
    })

    if (!template) {
      return NextResponse.json({ error: '模板不存在' }, { status: 404 })
    }

    return NextResponse.json(template)
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '模板不存在' }, { status: 404 })
    }
    console.error('更新模板失败:', error)
    return NextResponse.json({ error: '更新模板失败' }, { status: 500 })
  }
}

// DELETE /api/templates - 删除模板
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'templates', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()

    if (!id) {
      return NextResponse.json({ error: '缺少模板 ID' }, { status: 400 })
    }

    await prisma.template.delete({
      where: { id },
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '模板不存在' }, { status: 404 })
    }
    console.error('删除模板失败:', error)
    return NextResponse.json({ error: '删除模板失败' }, { status: 500 })
  }
}
