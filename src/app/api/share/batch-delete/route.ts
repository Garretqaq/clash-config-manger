import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { isOwnScopeOnly } from '@/lib/permissions'
import { createLimiter, getClientIp } from '@/lib/rate-limit'

export const runtime = "nodejs";

// Mark as dynamic route
export const dynamic = "force-dynamic";

const MAX_BATCH_DELETE_COUNT = 200

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'shares', level: 'write' })
  if ('response' in auth) return auth.response

  try {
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

    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: '请求体格式无效' }, { status: 400 })
    }

    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return NextResponse.json({ error: '请求参数格式无效' }, { status: 400 })
    }

    const { shareIds } = body as Record<string, unknown>

    if (!Array.isArray(shareIds) || shareIds.length === 0) {
      return NextResponse.json({ error: '缺少分享 ID 列表' }, { status: 400 })
    }

    if (shareIds.length > MAX_BATCH_DELETE_COUNT) {
      return NextResponse.json(
        { error: `单次批量删除最多支持 ${MAX_BATCH_DELETE_COUNT} 条记录` },
        { status: 400 }
      )
    }

    if (!shareIds.every((id): id is string => typeof id === 'string' && id.trim().length > 0)) {
      return NextResponse.json({ error: '分享 ID 列表包含无效项' }, { status: 400 })
    }

    const uniqueShareIds = Array.from(new Set(shareIds.map((id) => id.trim())))

    const ownOnly = isOwnScopeOnly(auth.user, 'shares')
    if (ownOnly) {
      const foreignCount = await prisma.shareLink.count({
        where: {
          shareId: { in: uniqueShareIds },
          AND: [
            { OR: [{ ownerId: null }, { ownerId: { not: auth.user.id } }] },
            { sharedWith: { none: { userId: auth.user.id } } },
          ],
        },
      })
      if (foreignCount > 0) {
        return NextResponse.json({ error: '无权删除他人的分享链接' }, { status: 403 })
      }
    }

    const result = await prisma.shareLink.deleteMany({
      where: ownOnly
        ? {
            shareId: { in: uniqueShareIds },
            OR: [
              { ownerId: auth.user.id },
              { sharedWith: { some: { userId: auth.user.id } } },
            ],
          }
        : { shareId: { in: uniqueShareIds } },
    })

    return NextResponse.json({
      success: true,
      deleted: result.count,
    })
  } catch (error) {
    console.error('Failed to batch delete share links:', error)
    return NextResponse.json({ error: '批量删除分享链接失败' }, { status: 500 })
  }
}
