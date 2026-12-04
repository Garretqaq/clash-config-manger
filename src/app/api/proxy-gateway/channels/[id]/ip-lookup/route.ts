import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { getGatewaySettings } from '@/lib/proxy-runtime/store'
import { lookupEgressInfo, resolveChannelProxyTarget } from '@/lib/proxy-runtime/probe'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request)
  if ('response' in auth) return auth.response

  const row = await prisma.proxyChannel.findUnique({ where: { id: params.id } })
  if (!row) {
    return NextResponse.json({ error: '代理通道不存在' }, { status: 404 })
  }

  const gateway = await getGatewaySettings()
  const target = resolveChannelProxyTarget(row, gateway)
  if (!target) {
    return NextResponse.json({ error: '通道未启用或缺少监听端口' }, { status: 409 })
  }

  const egress = await lookupEgressInfo(target)
  return NextResponse.json({ egress })
}
