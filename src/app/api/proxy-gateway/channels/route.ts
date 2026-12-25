import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/db'
import {
  findPortConflicts,
  validateProxyChannelInput,
} from '@/lib/proxy-runtime/validator'
import {
  findUsernameConflict,
  getGatewaySettings,
  listChannels,
  serializeProxyChannel,
  webPort,
} from '@/lib/proxy-runtime/store'
import { reconcileProxyRuntime } from '@/lib/proxy-runtime/manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'read' })
  if ('response' in auth) return auth.response

  const rows = await listChannels()
  return NextResponse.json({ channels: rows.map(serializeProxyChannel) })
}

export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
  }

  const validated = validateProxyChannelInput(raw, { requirePassword: true })
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }
  const input = validated.value

  const usernameConflict = await findUsernameConflict(input.username)
  if (usernameConflict) {
    return NextResponse.json({ error: usernameConflict }, { status: 409 })
  }

  const [gateway, rows] = await Promise.all([getGatewaySettings(), listChannels()])
  const conflicts = findPortConflicts(
    gateway,
    [
      ...rows.map((row) => ({
        id: row.id,
        name: row.name,
        enabled: row.enabled,
        accessMode: row.accessMode,
        listenPort: row.listenPort,
      })),
      {
        name: input.name,
        enabled: input.enabled,
        accessMode: input.accessMode,
        listenPort: input.listenPort,
      },
    ],
    webPort()
  )
  if (conflicts.length > 0) {
    return NextResponse.json({ error: conflicts[0], conflicts }, { status: 409 })
  }

  const row = await prisma.proxyChannel.create({
    data: {
      name: input.name,
      enabled: input.enabled,
      remark: input.remark,
      sortOrder: input.sortOrder ?? rows.length,
      accessMode: input.accessMode,
      username: input.username,
      password: input.password ?? '',
      listenAddress: input.listenAddress,
      listenPort: input.listenPort,
      protocol: input.protocol,
      nodeIds: JSON.stringify(input.nodeIds),
      groupIds: JSON.stringify(input.groupIds),
      filter: input.filter,
      excludeFilter: input.excludeFilter,
      blockedNodeIds: JSON.stringify(input.blockedNodeIds),
      strategy: input.strategy,
      loadBalanceStrategy: input.loadBalanceStrategy,
      hashKey: input.hashKey,
      activeNodeId: input.activeNodeId ?? null,
      chainHops: JSON.stringify(input.chainHops),
      probeUrl: input.probeUrl,
      probeInterval: input.probeInterval,
    },
  })

  await reconcileProxyRuntime().catch((error) => {
    console.error('新建代理通道后重载代理运行时失败:', error)
  })

  return NextResponse.json({ channel: serializeProxyChannel(row) }, { status: 201 })
}
