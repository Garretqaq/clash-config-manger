import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import {
  ensureProxyRuntimeStarted,
  getProxyRuntimeLogs,
  getProxyRuntimeStatus,
  performRuntimeAction,
  type RuntimeAction,
} from '@/lib/proxy-runtime/manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const ACTIONS = new Set<RuntimeAction>(['reload', 'restart', 'stop', 'download-binary'])

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  await ensureProxyRuntimeStarted()
  const status = await getProxyRuntimeStatus()
  return NextResponse.json({ status, logs: getProxyRuntimeLogs() })
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  let action: RuntimeAction | null = null
  try {
    const body = (await request.json()) as Record<string, unknown>
    if (typeof body.action === 'string' && ACTIONS.has(body.action as RuntimeAction)) {
      action = body.action as RuntimeAction
    }
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
  }
  if (!action) {
    return NextResponse.json({ error: '未知的运行时操作' }, { status: 400 })
  }

  try {
    const status = await performRuntimeAction(action)
    return NextResponse.json({ status, logs: getProxyRuntimeLogs() })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '操作失败' },
      { status: 500 }
    )
  }
}
