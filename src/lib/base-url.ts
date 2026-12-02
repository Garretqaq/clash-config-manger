import type { NextRequest } from 'next/server'

/**
 * 构造可信的站点基地址：优先 APP_URL / NEXTAUTH_URL，其次仅在 TRUST_PROXY=true 时信任转发头，
 * 最后回退到请求自身 host（带格式校验）。
 */
export function getTrustedBaseUrl(request: NextRequest): string {
  const configured = (process.env.APP_URL || process.env.NEXTAUTH_URL || '').trim()
  if (configured) {
    try {
      const parsed = new URL(configured)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return parsed.origin
      }
    } catch {
      // 忽略格式无效的环境变量 URL，回退到受控主机校验
    }
  }

  const forwardedProto =
    process.env.TRUST_PROXY === 'true'
      ? request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim().toLowerCase()
      : undefined
  const protocol =
    forwardedProto === 'https' || forwardedProto === 'http'
      ? forwardedProto
      : request.nextUrl.protocol === 'https:'
        ? 'https'
        : 'http'

  const rawHost = request.headers.get('host')?.trim() || request.nextUrl.host
  const isValidHost =
    /^[a-zA-Z0-9.-]+(:\d{1,5})?$/.test(rawHost) ||
    /^\[[0-9a-fA-F:]+\](:\d{1,5})?$/.test(rawHost)
  const safeHost = isValidHost ? rawHost : `localhost:${process.env.PORT || '3000'}`

  return `${protocol}://${safeHost}`
}
