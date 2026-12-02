import { createHash, timingSafeEqual } from 'crypto'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { publicLimiter, getClientIp } from '@/lib/rate-limit'
import { ClashGenerator } from '@/lib/clash-generator'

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
  const auth = await requireAuth(request)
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

      const nodeMapping = nodeMappingRaw as Record<
        string,
        Array<string | { type: 'group'; name: string }>
      >

      // Deduplicate node IDs
      const allNodeIds = Array.from(
        new Set(
          Object.values(nodeMapping)
            .flatMap((items) => (Array.isArray(items) ? items : []))
            .filter((item): item is string => typeof item === 'string')
        )
      )

      const nodes =
        allNodeIds.length > 0
          ? await prisma.proxyNode.findMany({
              where: {
                id: { in: allNodeIds },
              },
            })
          : []

      const nodeMap = new Map(nodes.map((node) => [node.id, node]))

      // Generate proxy configurations with latest node data
      const proxies = ClashGenerator.generateProxies(
        nodes.map((node) => {
          let parsedConfig: Record<string, unknown> = {}
          if (node.config) {
            try {
              parsedConfig = parsePlainJsonObject(node.config) ?? {}
            } catch (e) {
              console.error(`Failed to parse config for node ${node.id}:`, e)
            }
          }
          return {
            name: node.name,
            type: node.type,
            server: node.server,
            port: node.port,
            config: parsedConfig,
          }
        })
      )

      // Build node name mapping using O(1) Map lookup
      const nodeNameMapping: Record<string, string[]> = {}
      for (const [groupName, items] of Object.entries(nodeMapping)) {
        if (!Array.isArray(items)) continue
        nodeNameMapping[groupName] = items
          .map((item) => {
            if (typeof item === 'string') {
              return nodeMap.get(item)?.name
            }
            if (item && typeof item === 'object' && typeof item.name === 'string') {
              return item.name
            }
            return undefined
          })
          .filter((name): name is string => Boolean(name))
      }

      // Dynamic share uses saved config.content as skeleton (independent of deleted templates)
      try {
        configContent = ClashGenerator.generate({
          template: config.content,
          proxies,
          nodeMapping: nodeNameMapping,
          removeUnusedGroups: true,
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
