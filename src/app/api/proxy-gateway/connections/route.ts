import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { closeAllConnections, listActiveConnections } from '@/lib/proxy-runtime/manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'read' })
  if ('response' in auth) return auth.response

  try {
    const connections = await listActiveConnections()
    return NextResponse.json(
      { connections },
      { headers: { 'Cache-Control': 'no-store' } }
    )
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '读取活跃连接失败' },
      { status: 500 }
    )
  }
}

export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    await closeAllConnections()
    return NextResponse.json({ ok: true })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '断开连接失败' },
      { status: 500 }
    )
  }
}
