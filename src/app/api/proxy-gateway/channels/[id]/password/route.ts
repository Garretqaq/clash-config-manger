import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/db'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'read' })
  if ('response' in auth) return auth.response

  const row = await prisma.proxyChannel.findUnique({
    where: { id: params.id },
    select: { password: true },
  })
  if (!row) {
    return NextResponse.json({ error: '代理通道不存在' }, { status: 404 })
  }

  return NextResponse.json(
    { password: row.password || '' },
    { headers: { 'Cache-Control': 'no-store' } }
  )
}
