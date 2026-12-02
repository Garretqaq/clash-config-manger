import { createHash } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { publicLimiter, getClientIp } from '@/lib/rate-limit'

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GET /api/ruleset/{token}/{name} - 公开下发托管规则集（无需登录，凭 token 访问）
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ token: string; name: string }> }
) {
  try {
    const rateLimitResult = publicLimiter(getClientIp(request))
    if (!rateLimitResult.success) {
      return new NextResponse('请求过于频繁，请稍后再试', {
        status: 429,
        headers: {
          'X-RateLimit-Remaining': String(rateLimitResult.remaining),
          'X-RateLimit-Reset': String(rateLimitResult.resetTime),
        },
      })
    }

    const { token, name } = await params
    if (!token?.trim() || !name?.trim()) {
      return new NextResponse('无效的规则集地址', { status: 400 })
    }

    const ruleSet = await prisma.hostedRuleSet.findUnique({
      where: { token: token.trim() },
    })

    if (!ruleSet || ruleSet.name !== name) {
      return new NextResponse('规则集不存在', { status: 404 })
    }

    const etag = `"${createHash('sha256').update(ruleSet.content).digest('hex')}"`
    const ifNoneMatch = request.headers.get('if-none-match')
    if (ifNoneMatch && ifNoneMatch === etag) {
      return new NextResponse(null, {
        status: 304,
        headers: { ETag: etag, 'Cache-Control': 'public, max-age=300' },
      })
    }

    return new NextResponse(ruleSet.content, {
      status: 200,
      headers: {
        'Content-Type':
          ruleSet.format === 'yaml' ? 'text/yaml; charset=utf-8' : 'text/plain; charset=utf-8',
        ETag: etag,
        'Cache-Control': 'public, max-age=300',
      },
    })
  } catch (error) {
    console.error('下发托管规则集失败:', error)
    return new NextResponse('规则集下发失败', { status: 500 })
  }
}
