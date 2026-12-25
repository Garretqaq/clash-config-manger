import { NextRequest, NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { prisma } from '@/lib/db'
import { findPortConflicts, validateGatewaySettingsInput } from '@/lib/proxy-runtime/validator'
import { getGatewayRecord, getGatewaySettings, listChannels, webPort } from '@/lib/proxy-runtime/store'
import { reconcileProxyRuntime } from '@/lib/proxy-runtime/manager'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'read' })
  if ('response' in auth) return auth.response

  const settings = await getGatewaySettings()
  return NextResponse.json({ settings })
}

export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'proxy-gateway', level: 'write' })
  if ('response' in auth) return auth.response

  let raw: unknown
  try {
    raw = await request.json()
  } catch {
    return NextResponse.json({ error: '请求体不是合法 JSON' }, { status: 400 })
  }

  const validated = validateGatewaySettingsInput(raw)
  if (!validated.ok) {
    return NextResponse.json({ error: validated.error }, { status: 400 })
  }
  const settings = validated.value

  const rows = await listChannels()
  const conflicts = findPortConflicts(
    settings,
    rows.map((row) => ({
      id: row.id,
      name: row.name,
      enabled: row.enabled,
      accessMode: row.accessMode,
      listenPort: row.listenPort,
    })),
    webPort()
  )
  if (conflicts.length > 0) {
    return NextResponse.json({ error: conflicts[0], conflicts }, { status: 409 })
  }

  // 网关账号来自各通道，这里只校验网关自身字段；账号冲突在通道保存时拦截
  await prisma.proxyGatewayConfig.upsert({
    where: { id: 'default' },
    create: {
      id: 'default',
      enabled: settings.enabled,
      listenAddress: settings.listenAddress,
      listenPort: settings.listenPort,
      protocol: settings.protocol,
    },
    update: {
      enabled: settings.enabled,
      listenAddress: settings.listenAddress,
      listenPort: settings.listenPort,
      protocol: settings.protocol,
    },
  })

  await reconcileProxyRuntime().catch((error) => {
    console.error('网关设置变更后重载代理运行时失败:', error)
  })

  const record = await getGatewayRecord()
  return NextResponse.json({
    settings: record
      ? {
          enabled: record.enabled,
          listenAddress: record.listenAddress,
          listenPort: record.listenPort,
          protocol: record.protocol,
        }
      : settings,
  })
}
