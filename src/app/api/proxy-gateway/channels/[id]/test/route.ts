import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { getGatewaySettings } from '@/lib/proxy-runtime/store'
import { resolveChannelProxyTarget, probeProxyTarget } from '@/lib/proxy-runtime/probe'
import { isChannelRunning, testChannelNodes } from '@/lib/proxy-runtime/manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  const row = await prisma.proxyChannel.findUnique({ where: { id: params.id } })
  if (!row) {
    return NextResponse.json({ error: '代理通道不存在' }, { status: 404 })
  }

  let body: Record<string, unknown> = {}
  try {
    const parsed = await request.json()
    if (parsed && typeof parsed === 'object') body = parsed as Record<string, unknown>
  } catch {
    // 允许空请求体
  }

  const mode = body.mode === 'probe' ? 'probe' : 'nodes'

  try {
    if (mode === 'probe') {
      if (!row.enabled) {
        return NextResponse.json({ error: '通道已停用' }, { status: 409 })
      }
      if (!isChannelRunning(row.id)) {
        return NextResponse.json({ error: '通道未运行，请先启动或重载代理内核' }, { status: 409 })
      }
      const gateway = await getGatewaySettings()
      const target = resolveChannelProxyTarget(row, gateway)
      if (!target) {
        return NextResponse.json({ error: '通道未启用或缺少监听端口' }, { status: 409 })
      }
      const probe = await probeProxyTarget(target, row.probeUrl)
      return NextResponse.json({ mode, probe })
    }

    const nodeIds = Array.isArray(body.nodeIds)
      ? body.nodeIds.filter((item): item is string => typeof item === 'string')
      : undefined
    const results = await testChannelNodes(params.id, nodeIds)
    return NextResponse.json({ mode, results })
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : '测试失败' },
      { status: 409 }
    )
  }
}
