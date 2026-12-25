import { NextRequest, NextResponse } from 'next/server'
import { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { canAccessOwnedResource, isOwnScopeOnly } from '@/lib/permissions'
import { createLimiter, getClientIp } from '@/lib/rate-limit'
import { nanoid } from 'nanoid'
import { getTrustedBaseUrl } from '@/lib/base-url'

export const runtime = "nodejs";

// Mark as dynamic route
export const dynamic = "force-dynamic";

const ALLOWED_EXPIRES_IN = new Set(['1h', '1d', '7d', '30d', 'never'])

// GET /api/share - List all share links with search and filter
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'shares', level: 'read' })
  if ('response' in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const q = (searchParams.get('q') || '').trim()
    const status = searchParams.get('status') || 'all'
    const now = new Date()

    const ownerFilter = (searchParams.get('ownerId') || '').trim()
    const conditions: Prisma.ShareLinkWhereInput[] = []

    if (isOwnScopeOnly(auth.user, 'shares')) {
      conditions.push({
        OR: [
          { ownerId: auth.user.id },
          { sharedWith: { some: { userId: auth.user.id } } },
        ],
      })
    } else if (ownerFilter) {
      conditions.push({ ownerId: ownerFilter })
    }

    if (q) {
      conditions.push({
        OR: [
          { title: { contains: q } },
          { configName: { contains: q } },
        ],
      })
    }

    if (status === 'active') {
      conditions.push({
        OR: [
          { expiresAt: null },
          { expiresAt: { gt: now } },
        ],
      })
    } else if (status === 'expired') {
      conditions.push({
        expiresAt: { lte: now },
      })
    }

    const where: Prisma.ShareLinkWhereInput =
      conditions.length > 0 ? { AND: conditions } : {}

    const shareLinks = await prisma.shareLink.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        shareId: true,
        accessToken: true,
        configId: true,
        configName: true,
        title: true,
        expiresAt: true,
        views: true,
        isDynamic: true,
        ownerId: true,
        owner: {
          select: { username: true },
        },
        sharedWith: {
          select: {
            userId: true,
            user: { select: { id: true, username: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        createdAt: true,
      },
    })

    const linksWithStatus = shareLinks.map((link) => {
      const { owner, sharedWith, ...rest } = link
      return {
        ...rest,
        ownerId: link.ownerId ?? null,
        ownerName: owner?.username ?? null,
        sharedUsers: sharedWith.map((item) => ({
          id: item.user.id,
          username: item.user.username,
        })),
        status: link.expiresAt && new Date(link.expiresAt) <= now ? 'expired' : 'active',
      }
    })

    return NextResponse.json(linksWithStatus, {
      headers: {
        'Cache-Control': 'private, no-store',
      },
    })
  } catch (error) {
    console.error('Failed to list share links:', error)
    return NextResponse.json({ error: '获取分享列表失败' }, { status: 500 })
  }
}

// POST /api/share - Create a new share link (requires auth)
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'shares', level: 'write' })
  if ('response' in auth) return auth.response

  const ip = getClientIp(request)
  const rateLimitResult = createLimiter(ip)

  if (!rateLimitResult.success) {
    return NextResponse.json(
      { error: '请求过于频繁，请稍后再试' },
      {
        status: 429,
        headers: {
          'X-RateLimit-Remaining': String(rateLimitResult.remaining),
          'X-RateLimit-Reset': String(rateLimitResult.resetTime),
        },
      }
    )
  }

  try {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: '请求体格式无效' }, { status: 400 })
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: '请求参数格式无效' }, { status: 400 })
    }

    const { configId, configName, configContent, title, expiresIn } =
      body as Record<string, unknown>

    if (
      title !== undefined &&
      title !== null &&
      typeof title !== 'string'
    ) {
      return NextResponse.json({ error: '分享标题格式无效' }, { status: 400 })
    }

    const trimmedTitle =
      typeof title === 'string' && title.trim() ? title.trim() : null
    if (trimmedTitle && trimmedTitle.length > 200) {
      return NextResponse.json({ error: '分享标题不能超过 200 个字符' }, { status: 400 })
    }

    if (
      expiresIn !== undefined &&
      expiresIn !== null &&
      (typeof expiresIn !== 'string' || !ALLOWED_EXPIRES_IN.has(expiresIn))
    ) {
      return NextResponse.json({ error: '无效的过期时间选项' }, { status: 400 })
    }

    if (
      configId !== undefined &&
      configId !== null &&
      typeof configId !== 'string'
    ) {
      return NextResponse.json({ error: '配置 ID 格式无效' }, { status: 400 })
    }

    if (
      configName !== undefined &&
      configName !== null &&
      typeof configName !== 'string'
    ) {
      return NextResponse.json({ error: '配置名称格式无效' }, { status: 400 })
    }

    const effectiveExpiresIn = typeof expiresIn === 'string' ? expiresIn : 'never'
    let expiresAt: Date | null = null
    if (effectiveExpiresIn !== 'never') {
      const now = new Date()
      switch (effectiveExpiresIn) {
        case '1h':
          expiresAt = new Date(now.getTime() + 60 * 60 * 1000)
          break
        case '1d':
          expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000)
          break
        case '7d':
          expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000)
          break
        case '30d':
          expiresAt = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000)
          break
      }
    }

    const shareId = nanoid(12)
    const accessToken = nanoid(32)
    const baseUrl = getTrustedBaseUrl(request)
    const shareUrl = `${baseUrl}/api/share/${shareId}?token=${accessToken}`

    const normalizedConfigId =
      typeof configId === 'string' && configId.trim() ? configId.trim() : ''

    if (normalizedConfigId) {
      const config = await prisma.config.findUnique({
        where: { id: normalizedConfigId },
        include: { sharedWith: { select: { userId: true } } },
      })

      if (!config) {
        return NextResponse.json({ error: '配置不存在' }, { status: 404 })
      }

      if (
        !canAccessOwnedResource(
          auth.user,
          'configs',
          config.ownerId,
          config.sharedWith.map((item) => item.userId)
        )
      ) {
        return NextResponse.json({ error: '无权分享他人的配置' }, { status: 403 })
      }

      const shareLink = await prisma.shareLink.create({
        data: {
          shareId,
          accessToken,
          configId: config.id,
          configName: config.name,
          configContent: null,
          title: trimmedTitle,
          expiresAt,
          isDynamic: true,
          ownerId: auth.user.id,
        },
      })

      return NextResponse.json(
        {
          id: shareLink.id,
          shareId: shareLink.shareId,
          shareUrl,
          token: accessToken,
          expiresAt: shareLink.expiresAt,
          createdAt: shareLink.createdAt,
          isDynamic: true,
        },
        {
          status: 201,
          headers: { 'Cache-Control': 'private, no-store' },
        }
      )
    }

    if (typeof configContent !== 'string' || !configContent.trim()) {
      return NextResponse.json({ error: '配置内容不能为空' }, { status: 400 })
    }

    const normalizedConfigName =
      typeof configName === 'string' && configName.trim()
        ? configName.trim()
        : '未命名配置'

    const shareLink = await prisma.shareLink.create({
      data: {
        shareId,
        accessToken,
        configId: null,
        configName: normalizedConfigName,
        configContent,
        title: trimmedTitle,
        expiresAt,
        isDynamic: false,
        ownerId: auth.user.id,
      },
    })

    return NextResponse.json(
      {
        id: shareLink.id,
        shareId: shareLink.shareId,
        shareUrl,
        token: accessToken,
        expiresAt: shareLink.expiresAt,
        createdAt: shareLink.createdAt,
        isDynamic: false,
      },
      {
        status: 201,
        headers: { 'Cache-Control': 'private, no-store' },
      }
    )
  } catch (error) {
    console.error('Failed to create share link:', error)
    return NextResponse.json({ error: '创建分享链接失败' }, { status: 500 })
  }
}

// DELETE /api/share - Delete a share link
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'shares', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const shareId = searchParams.get('shareId')?.trim()

    if (!shareId) {
      return NextResponse.json({ error: '缺少分享 ID' }, { status: 400 })
    }

    const shareLink = await prisma.shareLink.findUnique({
      where: { shareId },
      include: { sharedWith: { select: { userId: true } } },
    })

    if (!shareLink) {
      return NextResponse.json({ error: '分享链接不存在' }, { status: 404 })
    }

    if (
      !canAccessOwnedResource(
        auth.user,
        'shares',
        shareLink.ownerId,
        shareLink.sharedWith.map((item) => item.userId)
      )
    ) {
      return NextResponse.json({ error: '无权删除他人的分享链接' }, { status: 403 })
    }

    await prisma.shareLink.delete({ where: { id: shareLink.id } })

    return NextResponse.json({ success: true })
  } catch (error) {
    console.error('Failed to delete share link:', error)
    return NextResponse.json({ error: '删除分享链接失败' }, { status: 500 })
  }
}
