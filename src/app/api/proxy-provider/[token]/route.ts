import yaml from 'js-yaml'
import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { publicLimiter, getClientIp } from '@/lib/rate-limit'
import { ClashParser } from '@/lib/clash-parser'
import { ClashGenerator } from '@/lib/clash-generator'
import { applyProxyFiltersAndPrefix } from '@/lib/clash-proxy-providers'
import { parseFetchProxy, resolveFetchProxy } from '@/lib/subscription-fetch-proxy'
import { runWithConcurrency } from '@/lib/subscription-schedule-utils'
import { parseSubscriptionUrls } from '@/lib/subscription-urls'
import type { ClashProxyConfig } from '@/lib/types'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const NO_STORE_HEADERS = {
  'Cache-Control': 'private, no-store',
}

interface CachedProviderPayload {
  yamlText: string
  subscriptionUserinfo?: string
  profileUpdateInterval?: string
  expiresAt: number
}

const CACHE_TTL_MS = 60_000
const MAX_CACHE_ENTRIES = 100
const providerCache = new Map<string, CachedProviderPayload>()

function setCacheEntry(key: string, value: CachedProviderPayload) {
  if (providerCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = providerCache.keys().next().value
    if (oldestKey) providerCache.delete(oldestKey)
  }
  providerCache.set(key, value)
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function safeParseJsonObject(raw: unknown): Record<string, unknown> {
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function sanitizeUserinfoHeader(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!trimmed || !/^[a-zA-Z0-9_=;\s.-]+$/.test(trimmed)) return undefined
  return trimmed
}

function parsePositiveIntString(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  const trimmed = raw.trim()
  if (!/^\d+$/.test(trimmed)) return undefined
  const n = Number(trimmed)
  return Number.isInteger(n) && n > 0 ? String(n) : undefined
}

async function loadNodesFromDb(subscriptionId: string): Promise<ClashProxyConfig[]> {
  const rows = await prisma.proxyNode.findMany({
    where: { subscriptionId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  })
  return ClashGenerator.generateProxies(
    rows.map((node) => ({
      name: node.name,
      type: node.type,
      server: node.server,
      port: node.port,
      config: safeParseJsonObject(node.config),
    }))
  )
}

// GET /api/proxy-provider/{token} - 公开中转下发 Mihomo proxy-provider YAML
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
      return new NextResponse('无效的代理集地址', {
        status: 400,
        headers: NO_STORE_HEADERS,
      })
    }

    const subscription = await prisma.subscription.findUnique({
      where: { providerToken: trimmedToken },
      select: {
        id: true,
        url: true,
        yamlContent: true,
        enabled: true,
        proxyMode: true,
        interval: true,
        namePrefix: true,
        filter: true,
        excludeFilter: true,
        fetchProxy: true,
        updatedAt: true,
      },
    })

    // 持有有效 32 位 providerToken 且订阅启用时允许中转下发，
    // 兼容为脱敏子账号强制改写为中转链接的直连订阅。
    if (!subscription || !subscription.enabled) {
      return new NextResponse('代理集不存在或已禁用', {
        status: 404,
        headers: NO_STORE_HEADERS,
      })
    }

    const cacheKey = `${subscription.id}:${subscription.updatedAt.getTime()}`
    const cached = providerCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now()) {
      const headers: Record<string, string> = {
        ...NO_STORE_HEADERS,
        'Content-Type': 'text/yaml; charset=utf-8',
      }
      if (cached.subscriptionUserinfo) {
        headers['subscription-userinfo'] = cached.subscriptionUserinfo
      }
      if (cached.profileUpdateInterval) {
        headers['profile-update-interval'] = cached.profileUpdateInterval
      }
      return new NextResponse(cached.yamlText, { status: 200, headers })
    }

    let rawProxies: ClashProxyConfig[] = []
    let upstreamUserinfo: string | undefined
    let upstreamUpdateInterval: string | undefined
    let usedFallbackCache = false
    let partialFailed = false
    let loadedFromDb = false

    const urls = parseSubscriptionUrls(subscription.url)
    if (urls.length === 1) {
      try {
        const fetched = await ClashParser.fetchFromUrlWithMeta(urls[0], {
          proxy: await resolveFetchProxy(parseFetchProxy(subscription.fetchProxy)),
        })
        upstreamUserinfo = sanitizeUserinfoHeader(fetched.subscriptionUserinfo)
        upstreamUpdateInterval = parsePositiveIntString(fetched.profileUpdateInterval)
        const validated = ClashParser.extractProxies(fetched.config).filter(
          ClashParser.validateProxy
        )
        if (validated.length > 0) {
          rawProxies = ClashGenerator.generateProxies(
            validated.map((proxy) => ClashParser.normalizeProxy(proxy))
          )
        }
      } catch (err) {
        console.error('中转拉取上游订阅失败，尝试回退数据库缓存:', err)
      }

      if (rawProxies.length === 0) {
        const dbNodes = await loadNodesFromDb(subscription.id)
        if (dbNodes.length > 0) {
          rawProxies = dbNodes
          usedFallbackCache = true
          loadedFromDb = true
        }
      }
    } else if (urls.length > 1) {
      const fetchProxy = await resolveFetchProxy(parseFetchProxy(subscription.fetchProxy))
      const results = await runWithConcurrency(urls, 3, async (targetUrl, idx) => {
        try {
          const fetched = await ClashParser.fetchFromUrlWithMeta(targetUrl, {
            proxy: fetchProxy,
          })
          const validated = ClashParser.extractProxies(fetched.config).filter(
            ClashParser.validateProxy
          )
          return {
            ok: true as const,
            userinfo: sanitizeUserinfoHeader(fetched.subscriptionUserinfo),
            updateInterval: parsePositiveIntString(fetched.profileUpdateInterval),
            proxies:
              validated.length > 0
                ? ClashGenerator.generateProxies(
                    validated.map((proxy) => ClashParser.normalizeProxy(proxy))
                  )
                : [],
          }
        } catch (err) {
          console.error(`中转拉取第 ${idx + 1} 个上游订阅失败:`, err)
          return { ok: false as const }
        }
      })

      let succeededCount = 0
      let failedCount = 0
      const userinfos: string[] = []
      const updateIntervals: number[] = []

      for (const item of results) {
        if (item.ok) {
          succeededCount += 1
          if (item.proxies.length > 0) {
            rawProxies.push(...item.proxies)
          }
          if (item.userinfo) {
            userinfos.push(item.userinfo)
          }
          if (item.updateInterval) {
            updateIntervals.push(Number(item.updateInterval))
          }
        } else {
          failedCount += 1
        }
      }

      partialFailed = failedCount > 0 && succeededCount > 0
      if (userinfos.length === 1) {
        upstreamUserinfo = userinfos[0]
      }
      if (updateIntervals.length > 0) {
        upstreamUpdateInterval = String(Math.min(...updateIntervals))
      }

      if (rawProxies.length === 0) {
        const dbNodes = await loadNodesFromDb(subscription.id)
        if (dbNodes.length > 0) {
          rawProxies = dbNodes
          usedFallbackCache = true
          loadedFromDb = true
        }
      }
    } else if (subscription.yamlContent && subscription.yamlContent.trim()) {
      try {
        const parsed = ClashParser.parseContent(subscription.yamlContent)
        const validated = ClashParser.extractProxies(parsed).filter(ClashParser.validateProxy)
        if (validated.length > 0) {
          rawProxies = ClashGenerator.generateProxies(
            validated.map((proxy) => ClashParser.normalizeProxy(proxy))
          )
        }
      } catch (err) {
        console.error('解析本地订阅 YAML 失败:', err)
      }

      if (rawProxies.length === 0) {
        rawProxies = await loadNodesFromDb(subscription.id)
        loadedFromDb = true
      }
    } else {
      rawProxies = await loadNodesFromDb(subscription.id)
      loadedFromDb = true
    }

    // DB 中存储的节点在同步/导入时可能已带过 namePrefix；先剥离一次已有前缀再统一过滤+加前缀，防止双重前缀
    const prefix = subscription.namePrefix
    const normalizedInputProxies =
      loadedFromDb && prefix.length > 0
        ? rawProxies.map((proxy) =>
            proxy.name.startsWith(prefix)
              ? { ...proxy, name: proxy.name.slice(prefix.length) }
              : proxy
          )
        : rawProxies

    const filteredProxies = applyProxyFiltersAndPrefix(normalizedInputProxies, {
      filter: subscription.filter,
      excludeFilter: subscription.excludeFilter,
      namePrefix: prefix,
      dedupeNames: true,
    })

    if (filteredProxies.length === 0) {
      return new NextResponse('上游订阅暂无可用节点', {
        status: 502,
        headers: NO_STORE_HEADERS,
      })
    }

    const yamlText = yaml.dump(
      { proxies: filteredProxies },
      { indent: 2, lineWidth: -1, noRefs: true, sortKeys: false }
    )

    const effectiveUpdateInterval =
      upstreamUpdateInterval ||
      String(Math.max(1, Math.round((subscription.interval || 3600) / 3600)))

    // 只有完全成功（非降级缓存、非部分失败）才写入 60s 内存缓存，以便下次请求及时恢复
    if (!usedFallbackCache && !partialFailed) {
      setCacheEntry(cacheKey, {
        yamlText,
        subscriptionUserinfo: upstreamUserinfo,
        profileUpdateInterval: effectiveUpdateInterval,
        expiresAt: Date.now() + CACHE_TTL_MS,
      })
    }

    const headers: Record<string, string> = {
      ...NO_STORE_HEADERS,
      'Content-Type': 'text/yaml; charset=utf-8',
      'profile-update-interval': effectiveUpdateInterval,
    }
    if (upstreamUserinfo) {
      headers['subscription-userinfo'] = upstreamUserinfo
    }
    if (usedFallbackCache) {
      headers['X-Proxy-Provider-Fallback'] = 'db-cache'
    }
    if (partialFailed) {
      headers['X-Proxy-Provider-Partial'] = 'true'
    }

    return new NextResponse(yamlText, { status: 200, headers })
  } catch (error) {
    console.error('中转下发代理集失败:', error)
    return new NextResponse('获取代理集失败', {
      status: 500,
      headers: NO_STORE_HEADERS,
    })
  }
}
