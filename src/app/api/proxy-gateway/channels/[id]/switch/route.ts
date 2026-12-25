import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { switchChannelNode } from '@/lib/proxy-runtime/manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  let nodeId = ''
  try {
    const body = (await request.json()) as Record<string, unknown>
    if (typeof body.nodeId === 'string') nodeId = body.nodeId.trim()
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
  }
  if (!nodeId) {
    return NextResponse.json({ error: '缺少 nodeId' }, { status: 400 })
  }

  try {
    await switchChannelNode(params.id, nodeId)
    return NextResponse.json({ ok: true })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '切换失败' },
      { status: 409 }
    )
  }
}
