import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'
import { findConfigsReferencingGroups } from '@/lib/node-group-references'
import { regenerateConfigsReferencingGroups } from '@/lib/subscription-sync'
import { detachGroupFromChannels } from '@/lib/proxy-runtime/store'
import { reconcileProxyRuntime } from '@/lib/proxy-runtime/manager'

// Mark as dynamic route
export const dynamic = "force-dynamic";

async function resyncProxyRuntime() {
  try {
    await reconcileProxyRuntime()
  } catch (error) {
    console.error('分组变更后重载代理运行时失败:', error)
  }
}

const ALLOWED_GROUP_TYPES = new Set(['select', 'url-test', 'fallback', 'load-balance'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function safeParseNodeConfig(raw: unknown): Record<string, unknown> {
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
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

// GET /api/groups - 获取所有分组
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'read' })
  if ("response" in auth) return auth.response

  try {
    const groups = await prisma.group.findMany({
      include: {
        nodes: true,
      },
      orderBy: {
        sortOrder: 'asc',
      },
    })

    const formatted = groups.map((group) => ({
      ...group,
      nodes: group.nodes.map((node) => ({
        ...node,
        config: safeParseNodeConfig(node.config),
      })),
    }))

    return NextResponse.json(formatted)
  } catch (error) {
    console.error('获取分组失败:', error)
    return NextResponse.json({ error: '获取分组失败' }, { status: 500 })
  }
}

// POST /api/groups - 创建分组
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { name, type = 'select' } = parsedBody.data

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: '分组名称不能为空' }, { status: 400 })
    }
    if (typeof type !== 'string' || !ALLOWED_GROUP_TYPES.has(type)) {
      return NextResponse.json({ error: '无效的分组类型' }, { status: 400 })
    }

    const group = await prisma.$transaction(async (tx) => {
      const maxOrder = await tx.group.aggregate({
        _max: { sortOrder: true },
      })

      return tx.group.create({
        data: {
          name: name.trim(),
          type,
          sortOrder: (maxOrder._max.sortOrder ?? 0) + 1,
        },
      })
    })

    await resyncProxyRuntime()

    return NextResponse.json(group, { status: 201 })
  } catch (error) {
    console.error('创建分组失败:', error)
    return NextResponse.json({ error: '创建分组失败' }, { status: 500 })
  }
}

// PUT /api/groups - 更新分组
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { id, name, type } = parsedBody.data

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少分组 ID' }, { status: 400 })
    }
    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: '分组名称不能为空' }, { status: 400 })
    }
    if (type !== undefined && (typeof type !== 'string' || !ALLOWED_GROUP_TYPES.has(type))) {
      return NextResponse.json({ error: '无效的分组类型' }, { status: 400 })
    }
    if (name === undefined && type === undefined) {
      return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 })
    }

    const group = await prisma.group.update({
      where: { id: id.trim() },
      data: {
        ...(typeof name === 'string' ? { name: name.trim() } : {}),
        ...(typeof type === 'string' ? { type } : {}),
      },
    })

    await resyncProxyRuntime()

    return NextResponse.json(group)
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '分组不存在' }, { status: 404 })
    }
    console.error('更新分组失败:', error)
    return NextResponse.json({ error: '更新分组失败' }, { status: 500 })
  }
}

// DELETE /api/groups - 删除分组
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()
    const force = searchParams.get('force') === 'true'

    if (!id) {
      return NextResponse.json({ error: '缺少分组 ID' }, { status: 400 })
    }

    // 删除前预警：分组可能被配置整组引用，删除会让那些引用失效
    if (!force) {
      const referencedConfigs = await findConfigsReferencingGroups([id])
      if (referencedConfigs.length > 0) {
        return NextResponse.json(
          {
            error: `有 ${referencedConfigs.length} 份配置整组引用了该分组，删除后这些引用会失效`,
            referencedConfigs,
          },
          { status: 409 }
        )
      }
    }

    await prisma.$transaction(async (tx) => {
      await tx.proxyNode.updateMany({
        where: { groupId: id },
        data: { groupId: null },
      })

      await tx.group.delete({
        where: { id },
      })
    })

    try {
      await regenerateConfigsReferencingGroups([id], getTrustedBaseUrl(request))
    } catch (error) {
      console.error('删除分组后联动重生成配置失败:', error)
    }

    try {
      await detachGroupFromChannels(id)
    } catch (error) {
      console.error('删除分组后清理代理通道引用失败:', error)
    }
    await resyncProxyRuntime()

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '分组不存在' }, { status: 404 })
    }
    console.error('删除分组失败:', error)
    return NextResponse.json({ error: '删除分组失败' }, { status: 500 })
  }
}
