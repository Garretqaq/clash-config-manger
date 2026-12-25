import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_ASSIGN_USERS = 200

export async function PUT(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const auth = await requireAuth(request, { adminOnly: true })
  if ('response' in auth) return auth.response

  const configId = params?.id?.trim()
  if (!configId) {
    return NextResponse.json({ error: '缺少配置 ID' }, { status: 400 })
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: '请求体格式无效' }, { status: 400 })
  }

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: '请求参数格式无效' }, { status: 400 })
  }

  const { userIds } = body as Record<string, unknown>
  if (!Array.isArray(userIds)) {
    return NextResponse.json({ error: 'userIds 必须是数组' }, { status: 400 })
  }
  if (userIds.length > MAX_ASSIGN_USERS) {
    return NextResponse.json(
      { error: `单次最多分配给 ${MAX_ASSIGN_USERS} 个账号` },
      { status: 400 }
    )
  }
  if (!userIds.every((id): id is string => typeof id === 'string' && id.trim().length > 0)) {
    return NextResponse.json({ error: 'userIds 包含无效项' }, { status: 400 })
  }

  const uniqueIds = Array.from(new Set(userIds.map((id) => id.trim())))

  try {
    const config = await prisma.config.findUnique({
      where: { id: configId },
      select: { id: true, ownerId: true },
    })
    if (!config) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 })
    }

    const foundUsers =
      uniqueIds.length > 0
        ? await prisma.user.findMany({
            where: { id: { in: uniqueIds } },
            select: { id: true, username: true, role: true },
          })
        : []

    if (foundUsers.length !== uniqueIds.length) {
      return NextResponse.json({ error: '包含不存在的账号 ID' }, { status: 400 })
    }

    // 自动排除管理员与该配置创建者本人
    const targetUsers = foundUsers.filter(
      (u) => u.role !== 'admin' && u.id !== config.ownerId
    )
    targetUsers.sort((a, b) => a.username.localeCompare(b.username))

    await prisma.$transaction(async (tx) => {
      await tx.configAccess.deleteMany({ where: { configId: config.id } })
      for (const user of targetUsers) {
        await tx.configAccess.create({
          data: { configId: config.id, userId: user.id },
        })
      }
    })

    return NextResponse.json({
      configId: config.id,
      sharedUsers: targetUsers.map((u) => ({ id: u.id, username: u.username })),
    })
  } catch (error) {
    console.error('Failed to update config access:', error)
    return NextResponse.json({ error: '更新配置分配失败' }, { status: 500 })
  }
}
