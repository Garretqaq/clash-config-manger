import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { disconnectChannel } from '@/lib/proxy-runtime/manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  try {
    const disconnected = await disconnectChannel(params.id)
    return NextResponse.json({ ok: true, disconnected })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '断开连接失败' },
      { status: 409 }
    )
  }
}
