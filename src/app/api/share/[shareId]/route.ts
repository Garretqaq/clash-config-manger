import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import {
  canAccessOwnedResource,
  parsePermissions,
  shouldMaskSubscriptionUrls,
} from '@/lib/permissions'
import { getTrustedBaseUrl } from '@/lib/base-url'
import { publicLimiter, getClientIp } from '@/lib/rate-limit'
import { ClashGenerator } from '@/lib/clash-generator'
import {
  findConflictingProxyNames,
  resolveProxies,
  validateNodeMapping,
} from '@/lib/config-build'
import { getConfigRuleProviders } from '@/lib/rule-provider-service'
import { serializeRuleProviders } from '@/lib/clash-rule-providers'

export const runtime = "nodejs";

// Mark as dynamic route
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store',
}

function verifyShareToken(providedToken: string, storedToken: string): boolean {
  const digestA = createHash('sha256').update(providedToken).digest()
  const digestB = createHash('sha256').update(storedToken).digest()
  return timingSafeEqual(digestA, digestB)
}

function parsePlainJsonObject(raw: unknown): Record<string, unknown> | null {
  if (typeof raw === 'string') {
    const parsed: unknown = JSON.parse(raw)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
    return null
  }
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>
  }
  return null
}

// PATCH /api/share/[shareId] - Update share link title (requires auth)
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ shareId: string }> }
) {
  const auth = await requireAuth(request, { module: 'shares', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    const { shareId } = await params
    if (!shareId || !shareId.trim()) {
      return NextResponse.json({ error: '缺少分享 ID' }, { status: 400 })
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

    const { title } = body as Record<string, unknown>
    if (title !== undefined && title !== null && typeof title !== 'string') {
      return NextResponse.json({ error: '标题格式无效' }, { status: 400 })
    }

    const trimmedTitle =
      typeof title === 'string' && title.trim() ? title.trim() : null
    if (trimmedTitle && trimmedTitle.length > 200) {
      return NextResponse.json({ error: '标题不能超过 200 个字符' }, { status: 400 })
    }

    const shareLink = await prisma.shareLink.findUnique({
      where: { shareId: shareId.trim() },
    })

    if (!shareLink) {
      return NextResponse.json({ error: '分享链接不存在' }, { status: 404 })
    }

    if (!canAccessOwnedResource(auth.user, 'shares', shareLink.ownerId)) {
      return NextResponse.json({ error: '无权修改他人的分享链接' }, { status: 403 })
    }

    const updated = await prisma.shareLink.update({
      where: { id: shareLink.id },
      data: { title: trimmedTitle },
    })

    return NextResponse.json({
      id: updated.id,
      shareId: updated.shareId,
      title: updated.title,
    })
  } catch (error) {
    console.error('Failed to update share link title:', error)
    return NextResponse.json({ error: '更新标题失败' }, { status: 500 })
  }
}

// GET /api/share/[shareId] - Get share link content (requires token)
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ shareId: string }> }
) {
  try {
    const { shareId } = await params

    // Rate limiting
    const ip = getClientIp(request)
    const rateLimitResult = publicLimiter(ip)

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

    // Get token from query params
    const token = request.nextUrl.searchParams.get('token')

    if (!token) {
      return new NextResponse('缺少访问令牌', {
        status: 401,
        headers: NO_STORE_HEADERS,
      })
    }

    // Find share link
    const shareLink = await prisma.shareLink.findUnique({
      where: { shareId },
      include: {
        owner: { select: { role: true, maskSubscriptionUrl: true, permissions: true } },
      },
    })

    if (!shareLink) {
      return new NextResponse('分享链接不存在', {
        status: 404,
        headers: NO_STORE_HEADERS,
      })
    }

    // Constant-time verify token
    if (!verifyShareToken(token, shareLink.accessToken)) {
      return new NextResponse('访问令牌无效', {
        status: 403,
        headers: NO_STORE_HEADERS,
      })
    }

    // Check if expired (return 410 without deleting DB record)
    if (shareLink.expiresAt && new Date() > shareLink.expiresAt) {
      return new NextResponse('分享链接已过期', {
        status: 410,
        headers: NO_STORE_HEADERS,
      })
    }

    // Get config content first before incrementing views
    let configContent: string
    let configName: string

    if (shareLink.isDynamic && shareLink.configId) {
      const config = await prisma.config.findUnique({
        where: { id: shareLink.configId },
        include: {
          owner: { select: { role: true, maskSubscriptionUrl: true, permissions: true } },
        },
      })

      if (!config) {
        return new NextResponse('关联的配置已被删除', {
          status: 404,
          headers: NO_STORE_HEADERS,
        })
      }

      configName = config.name

      let nodeMappingRaw: Record<string, unknown> | null
      try {
        nodeMappingRaw = parsePlainJsonObject(config.nodeMapping)
      } catch (e) {
        console.error('Failed to parse nodeMapping:', e)
        return new NextResponse('配置数据格式错误', {
          status: 500,
          headers: NO_STORE_HEADERS,
        })
      }

      if (!nodeMappingRaw) {
        return new NextResponse('配置数据格式错误', {
          status: 500,
          headers: NO_STORE_HEADERS,
        })
      }

      const nodeMapping = validateNodeMapping(nodeMappingRaw)
      if (!nodeMapping) {
        return new NextResponse('配置数据格式错误', {
          status: 500,
          headers: NO_STORE_HEADERS,
        })
      }

      const baseUrl = getTrustedBaseUrl(request)
      const configOwnerNeedsMask = config.owner
        ? shouldMaskSubscriptionUrls({
            role: config.owner.role === 'admin' ? 'admin' : 'user',
            maskSubscriptionUrl: config.owner.maskSubscriptionUrl,
            permissions: parsePermissions(config.owner.permissions),
          })
        : false
      const shareOwnerNeedsMask = shareLink.owner
        ? shouldMaskSubscriptionUrls({
            role: shareLink.owner.role === 'admin' ? 'admin' : 'user',
            maskSubscriptionUrl: shareLink.owner.maskSubscriptionUrl,
            permissions: parsePermissions(shareLink.owner.permissions),
          })
        : false
      // 按最新节点数据、代理集与规则集库定义重新生成（配置保存后与模板分叉，content 作骨架）
      const { proxies, nodeNameMapping, useMapping, proxyProviders, duplicateProxyNames } =
        await resolveProxies(nodeMapping, {
          baseUrl,
          existingContent: config.content,
          forceRelay: configOwnerNeedsMask || shareOwnerNeedsMask,
        })
      if (duplicateProxyNames.length > 0) {
        // 不把节点名暴露给公开分享的访问者
        console.error('动态分享生成中止：节点名重复', duplicateProxyNames)
        return new NextResponse('配置生成失败：存在重名节点，请检查配置', {
          status: 500,
          headers: NO_STORE_HEADERS,
        })
      }
      const conflicts = findConflictingProxyNames(proxies, Object.keys(nodeMapping))
      if (conflicts.length > 0) {
        console.error('动态分享生成中止：节点名与策略组或内置策略名冲突', conflicts)
        return new NextResponse('配置生成失败：存在冲突的节点名称，请检查配置', {
          status: 500,
          headers: NO_STORE_HEADERS,
        })
      }
      const { providers } = await getConfigRuleProviders(config)

      try {
        configContent = ClashGenerator.generate({
          template: config.content,
          proxies,
          nodeMapping: nodeNameMapping,
          useMapping,
          proxyProviders,
          removeUnusedGroups: true,
          ruleProviders:
            providers.length > 0
              ? serializeRuleProviders(providers, { baseUrl })
              : undefined,
        })
      } catch (genError) {
        console.error('Failed to regenerate dynamic share config:', genError)
        return new NextResponse('配置生成失败', {
          status: 500,
          headers: NO_STORE_HEADERS,
        })
      }
    } else {
      if (!shareLink.configContent) {
        return new NextResponse('配置内容不存在', {
          status: 404,
          headers: NO_STORE_HEADERS,
        })
      }
      configContent = shareLink.configContent
      configName = shareLink.configName || 'config'
    }

    // Increment view count only after verifying config exists & content is ready
    await prisma.shareLink.update({
      where: { id: shareLink.id },
      data: { views: { increment: 1 } },
    })

    const asciiFileName = configName.replace(/[^a-zA-Z0-9_\-]/g, '_') || 'config'
    const encodedFileName = encodeURIComponent(configName)
    return new NextResponse(configContent, {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Disposition': `attachment; filename="${asciiFileName}.yaml"; filename*=UTF-8''${encodedFileName}.yaml`,
      },
    })
  } catch (error) {
    console.error('Failed to get share link:', error)
    return new NextResponse('获取分享配置失败', {
      status: 500,
      headers: NO_STORE_HEADERS,
    })
  }
}
