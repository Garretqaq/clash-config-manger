import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { publicLimiter, getClientIp } from '@/lib/rate-limit'
import { fetchAndCacheRuleProvider } from '@/lib/rule-provider-cache'
import { parseFetchProxy, resolveFetchProxy } from '@/lib/subscription-fetch-proxy'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store',
}

function normalizeEtag(raw: string): string {
  return raw.trim().replace(/^W\//i, '')
}

function isIfNoneMatchMatched(header: string | null, currentEtag: string): boolean {
  if (!header || !currentEtag) return false
  const target = normalizeEtag(currentEtag)
  return header.split(',').some((candidate) => {
    const trimmed = candidate.trim()
    if (trimmed === '*') return true
    return normalizeEtag(trimmed) === target
  })
}

// GET /api/rule-provider/{token} - 公开中转下发规则集文件（支持 yaml / text / mrs）
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string }> }
) {
  try {
    const rateLimitResult = publicLimiter(getClientIp(request))
    if (!rateLimitResult.success) {
      return new NextResponse('请求过于频繁，请稍后再试', {
        status: 429,
        headers: {
          ...NO_STORE_HEADERS,
          'X-RateLimit-Remaining': String(rateLimitResult.remaining),
          'X-RateLimit-Reset': String(rateLimitResult.resetTime),
        },
      })
    }

    const { token } = await params
    const trimmedToken = token?.trim()
    if (!trimmedToken) {
      return new NextResponse('无效的规则集地址', {
        status: 400,
        headers: NO_STORE_HEADERS,
      })
    }

    const provider = await prisma.ruleProvider.findUnique({
      where: { relayToken: trimmedToken },
      select: {
        id: true,
        name: true,
        type: true,
        format: true,
        url: true,
        interval: true,
        proxyMode: true,
        fetchProxy: true,
      },
    })

    if (
      !provider ||
      provider.type !== 'http' ||
      provider.proxyMode !== 'relay' ||
      !provider.url.trim()
    ) {
      return new NextResponse('规则集不存在或未启用中转', {
        status: 404,
        headers: NO_STORE_HEADERS,
      })
    }

    let result
    try {
      const proxy = await resolveFetchProxy(parseFetchProxy(provider.fetchProxy))
      result = await fetchAndCacheRuleProvider(
        {
          id: provider.id,
          url: provider.url,
          format: provider.format,
          interval: provider.interval,
        },
        { proxy }
      )
    } catch (error) {
      console.error(`[规则集中转] 拉取「${provider.name}」失败:`, error)
      return new NextResponse('拉取远程规则集失败', {
        status: 502,
        headers: NO_STORE_HEADERS,
      })
    }

    const commonHeaders: Record<string, string> = {
      ETag: result.meta.etag,
      'Cache-Control': 'private, max-age=60',
      'X-Rule-Provider-Cache': result.status,
    }

    if (isIfNoneMatchMatched(request.headers.get('if-none-match'), result.meta.etag)) {
      return new NextResponse(null, { status: 304, headers: commonHeaders })
    }

    return new NextResponse(new Uint8Array(result.buffer), {
      status: 200,
      headers: {
        ...commonHeaders,
        'Content-Type': result.meta.contentType,
      },
    })
  } catch (error) {
    console.error('[规则集中转] 下发规则集失败:', error)
    return new NextResponse('获取规则集失败', {
      status: 500,
      headers: NO_STORE_HEADERS,
    })
  }
}
