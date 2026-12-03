import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { getConfig, saveSubscriptionProxy, type SubscriptionProxyConfig } from '@/lib/config'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** 返回给前端的代理配置（密码不返回，只标记是否已保存） */
function toPayload(proxy?: SubscriptionProxyConfig) {
  return {
    enabled: proxy?.enabled ?? false,
    type: proxy?.type ?? 'http',
    host: proxy?.host ?? '',
    port: proxy?.port ?? 7890,
    username: proxy?.username ?? '',
    hasPassword: Boolean(proxy?.password),
  }
}

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  try {
    return NextResponse.json(toPayload(getConfig().subscriptionProxy))
  } catch (error) {
    console.error('读取拉取代理配置失败:', error)
    return NextResponse.json({ error: '读取拉取代理配置失败' }, { status: 500 })
  }
}

export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
  }

  const data = body as Record<string, unknown>
  const enabled = data.enabled === true
  const type = data.type
  const host = typeof data.host === 'string' ? data.host.trim() : ''
  const port = Number(data.port)
  const username = typeof data.username === 'string' ? data.username.trim() : ''
  const passwordInput = typeof data.password === 'string' ? data.password : undefined

  if (type !== 'http' && type !== 'socks5') {
    return NextResponse.json({ error: '代理类型必须为 http 或 socks5' }, { status: 400 })
  }
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    return NextResponse.json({ error: '代理端口必须为 1-65535 的整数' }, { status: 400 })
  }
  if (host && /[\s/]/.test(host)) {
    return NextResponse.json({ error: '代理主机地址不能包含空白或斜杠' }, { status: 400 })
  }
  if (enabled && !host) {
    return NextResponse.json({ error: '开启代理时必须填写主机地址' }, { status: 400 })
  }

  try {
    const existing = getConfig().subscriptionProxy
    // 密码留空表示沿用已保存的密码
    const password = passwordInput ? passwordInput : existing?.password

    saveSubscriptionProxy({
      enabled,
      type,
      host,
      port,
      ...(username ? { username } : {}),
      ...(password ? { password } : {}),
    })

    return NextResponse.json({ success: true, ...toPayload(getConfig().subscriptionProxy) })
  } catch (error) {
    console.error('保存拉取代理配置失败:', error)
    return NextResponse.json({ error: '保存拉取代理配置失败' }, { status: 500 })
  }
}
