import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { findPortConflicts, validateProxyChannelInput } from '@/lib/proxy-runtime/validator'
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

export async function PUT(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  const existing = await prisma.proxyChannel.findUnique({ where: { id: params.id } })
  if (!existing) {
    return NextResponse.json({ error: '代理通道不存在' }, { status: 404 })
  }

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
  }

  const validated = validateProxyChannelInput(raw, { requirePassword: false })
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }
  const input = validated.value
  const password =
    input.accessMode === 'standalone' && !input.username
      ? ''
      : input.password !== undefined
        ? input.password
        : existing.password
  if (input.accessMode === 'gateway' && !password) {
    return NextResponse.json({ error: '共享网关模式必须填写代理密码' }, { status: 400 })
  }
  if (input.accessMode === 'standalone' && input.username && !password) {
    return NextResponse.json({ error: '配置代理账号时必须同时填写代理密码' }, { status: 400 })
  }

  const usernameConflict = await findUsernameConflict(input.username, params.id)
  if (usernameConflict) {
    return NextResponse.json({ error: usernameConflict }, { status: 409 })
  }

  const [gateway, rows] = await Promise.all([getGatewaySettings(), listChannels()])
  const conflicts = findPortConflicts(
    gateway,
    rows.map((row) => ({
      id: row.id,
      name: row.id === params.id ? input.name : row.name,
      enabled: row.id === params.id ? input.enabled : row.enabled,
      accessMode: row.id === params.id ? input.accessMode : row.accessMode,
      listenPort: row.id === params.id ? input.listenPort : row.listenPort,
    })),
    webPort()
  )
  if (conflicts.length > 0) {
    return NextResponse.json({ error: conflicts[0], conflicts }, { status: 409 })
  }

  const row = await prisma.proxyChannel.update({
    where: { id: params.id },
    data: {
      name: input.name,
      enabled: input.enabled,
      remark: input.remark,
      ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}),
      accessMode: input.accessMode,
      username: input.username,
      password,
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
      ...(input.activeNodeId !== undefined ? { activeNodeId: input.activeNodeId } : {}),
      chainHops: JSON.stringify(input.chainHops),
      probeUrl: input.probeUrl,
      probeInterval: input.probeInterval,
    },
  })

  await reconcileProxyRuntime().catch((error) => {
    console.error('更新代理通道后重载代理运行时失败:', error)
  })

  return NextResponse.json({ channel: serializeProxyChannel(row) })
}

export async function PATCH(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  const existing = await prisma.proxyChannel.findUnique({ where: { id: params.id } })
  if (!existing) {
    return NextResponse.json({ error: '代理通道不存在' }, { status: 404 })
  }

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
  }

  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    typeof (raw as Record<string, unknown>).enabled !== 'boolean'
  ) {
    return NextResponse.json({ error: '请提供合法的 enabled 布尔值' }, { status: 400 })
  }

  const enabled = (raw as { enabled: boolean }).enabled

  if (enabled) {
    const [gateway, rows] = await Promise.all([getGatewaySettings(), listChannels()])
    const conflicts = findPortConflicts(
      gateway,
      rows.map((row) => ({
        id: row.id,
        name: row.name,
        enabled: row.id === params.id ? true : row.enabled,
        accessMode: row.accessMode,
        listenPort: row.listenPort,
      })),
      webPort()
    )
    if (conflicts.length > 0) {
      return NextResponse.json({ error: conflicts[0], conflicts }, { status: 409 })
    }
  }

  const row = await prisma.proxyChannel.update({
    where: { id: params.id },
    data: { enabled },
  })

  await reconcileProxyRuntime().catch((error) => {
    console.error('切换代理通道启用状态后重载代理运行时失败:', error)
  })

  return NextResponse.json({ channel: serializeProxyChannel(row) })
}

export async function DELETE(request: NextRequest, { params }: { params: { id: string } }) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  const existing = await prisma.proxyChannel.findUnique({ where: { id: params.id } })
  if (!existing) {
    return NextResponse.json({ error: '代理通道不存在' }, { status: 404 })
  }

  await prisma.proxyChannel.delete({ where: { id: params.id } })

  await reconcileProxyRuntime().catch((error) => {
    console.error('删除代理通道后重载代理运行时失败:', error)
  })

  return NextResponse.json({ ok: true })
}
