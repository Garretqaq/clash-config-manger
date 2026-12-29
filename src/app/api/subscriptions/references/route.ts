import { NextRequest, NextResponse } from 'next/server'
import { nanoid } from 'nanoid'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'
import { hasPermission, shouldMaskSubscriptionUrls } from '@/lib/permissions'
import { parseSubscriptionUrls } from '@/lib/subscription-urls'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function buildRelayUrl(baseUrl: string, token: string): string {
  const normalized = baseUrl.replace(/\/+$/, '')
  return normalized
    ? `${normalized}/api/proxy-provider/${token}`
    : `/api/proxy-provider/${token}`
}

// GET /api/subscriptions/references - 供配置编辑器使用的订阅引用列表（自动按权限脱敏机场原始链接）
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  const allowed =
    hasPermission(auth.user, 'configs', 'read') ||
    hasPermission(auth.user, 'subscriptions', 'read')
  if (!allowed) {
    return NextResponse.json(
      { error: '没有读取订阅引用的权限' },
      { status: 403 }
    )
  }

  try {
    const baseUrl = getTrustedBaseUrl(request)
    const shouldMask = shouldMaskSubscriptionUrls(auth.user)

    const subscriptions = await prisma.subscription.findMany({
      select: {
        id: true,
        name: true,
        url: true,
        enabled: true,
        providerToken: true,
        proxyMode: true,
        interval: true,
        namePrefix: true,
        filter: true,
        excludeFilter: true,
        lastSyncAt: true,
        createdAt: true,
        updatedAt: true,
        _count: { select: { nodes: true } },
      },
      orderBy: {
        createdAt: 'desc',
      },
    })

    const result = await Promise.all(
      subscriptions.map(async (sub) => {
        let token = sub.providerToken?.trim() || ''
        if (!token) {
          token = nanoid(32)
          await prisma.subscription.update({
            where: { id: sub.id },
            data: { providerToken: token },
          })
        }

        const relayUrl = buildRelayUrl(baseUrl, token)
        if (shouldMask) {
          return {
            id: sub.id,
            name: sub.name,
            url: '',
            urls: [],
            urlMasked: true,
            enabled: sub.enabled,
            providerToken: token,
            proxyMode: 'relay',
            interval: sub.interval,
            namePrefix: sub.namePrefix,
            filter: sub.filter,
            excludeFilter: sub.excludeFilter,
            relayUrl,
            lastSyncAt: sub.lastSyncAt,
            createdAt: sub.createdAt,
            updatedAt: sub.updatedAt,
            _count: sub._count,
          }
        }

        return {
          id: sub.id,
          name: sub.name,
          url: sub.url,
          urls: parseSubscriptionUrls(sub.url),
          urlMasked: false,
          enabled: sub.enabled,
          providerToken: token,
          proxyMode: sub.proxyMode,
          interval: sub.interval,
          namePrefix: sub.namePrefix,
          filter: sub.filter,
          excludeFilter: sub.excludeFilter,
          relayUrl,
          lastSyncAt: sub.lastSyncAt,
          createdAt: sub.createdAt,
          updatedAt: sub.updatedAt,
          _count: sub._count,
        }
      })
    )

    return NextResponse.json(result, {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (error) {
    console.error('获取订阅引用失败:', error)
    return NextResponse.json({ error: '获取订阅引用失败' }, { status: 500 })
  }
}
