import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'
import { regenerateConfigsReferencingGroups } from '@/lib/subscription-sync'
import { detachNodesFromChannels } from '@/lib/proxy-runtime/store'
import { reconcileProxyRuntime } from '@/lib/proxy-runtime/manager'

// Mark as dynamic route
export const dynamic = "force-dynamic";

async function resyncProxyRuntime() {
  try {
    await reconcileProxyRuntime()
  } catch (error) {
    console.error('节点变更后重载代理运行时失败:', error)
  }
}

async function resyncAffectedGroups(groupIds: Array<string | null | undefined>, request: NextRequest) {
  const uniqueIds = Array.from(
    new Set(groupIds.filter((id): id is string => typeof id === 'string' && id.trim() !== ''))
  )
  if (uniqueIds.length === 0) return
  try {
    await regenerateConfigsReferencingGroups(uniqueIds, getTrustedBaseUrl(request))
  } catch (error) {
    console.error('节点变更后联动重生成配置失败:', error)
  }
}

const RESERVED_CONFIG_KEYS = new Set(['name', 'type', 'server', 'port'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function safeParseNodeConfig(raw: unknown): Record<string, unknown> {
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string' || !raw.trim()) return {}
  try {
    const parsed = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
}

function sanitizeNodeConfigInput(
  raw: unknown
): { ok: true; config: Record<string, unknown> } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, config: {} }
  }

  let obj: unknown = raw
  if (typeof raw === 'string') {
    if (!raw.trim()) {
      return { ok: true, config: {} }
    }
    try {
      obj = JSON.parse(raw)
    } catch {
      return { ok: false, error: '节点 config 必须是有效的 JSON 对象' }
    }
  }

  if (!isPlainObject(obj)) {
    return { ok: false, error: '节点 config 必须是对象' }
  }

  const cleaned: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(obj)) {
    if (!RESERVED_CONFIG_KEYS.has(k)) {
      cleaned[k] = v
    }
  }
  return { ok: true, config: cleaned }
}

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === code
  )
}

async function parseJsonBody(
  request: NextRequest
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false }> {
  try {
    const data = await request.json()
    if (!isPlainObject(data)) return { ok: false }
    return { ok: true, data }
  } catch {
    return { ok: false }
  }
}

function validateNodePayload(body: Record<string, unknown>):
  | {
      ok: true
      data: {
        name: string
        type: string
        server: string
        port: number
        config: Record<string, unknown>
        groupId: string | null
      }
    }
  | { ok: false; error: string } {
  const { name, type, server, port, config, groupId } = body

  if (typeof name !== 'string' || !name.trim()) {
    return { ok: false, error: '节点名称不能为空' }
  }
  if (typeof type !== 'string' || !type.trim()) {
    return { ok: false, error: '节点类型不能为空' }
  }

  const trimmedType = type.trim()
  const isTailscale = trimmedType === 'tailscale'
  const serverStr = typeof server === 'string' ? server.trim() : ''

  if (!isTailscale && !serverStr) {
    return { ok: false, error: '服务器地址不能为空' }
  }
  if (server !== undefined && server !== null && typeof server !== 'string') {
    return { ok: false, error: '服务器地址格式无效' }
  }

  const parsedPort =
    typeof port === 'number'
      ? port
      : typeof port === 'string' && /^\d+$/.test(port.trim())
        ? Number(port.trim())
        : NaN

  if (isTailscale) {
    const finalPort = port === undefined || port === null || port === '' ? 0 : parsedPort
    if (!Number.isInteger(finalPort) || finalPort < 0 || finalPort > 65535) {
      return { ok: false, error: '端口号必须为 0-65535 之间的整数' }
    }
    const configResult = sanitizeNodeConfigInput(config)
    if (!configResult.ok) return configResult

    if (groupId !== undefined && groupId !== null && typeof groupId !== 'string') {
      return { ok: false, error: 'groupId 格式无效' }
    }
    const normalizedGroupId = typeof groupId === 'string' && groupId.trim() ? groupId.trim() : null

    return {
      ok: true,
      data: {
        name: name.trim(),
        type: trimmedType,
        server: serverStr,
        port: finalPort,
        config: configResult.config,
        groupId: normalizedGroupId,
      },
    }
  }

  if (!Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
    return { ok: false, error: '端口号必须为 1-65535 之间的整数' }
  }

  const configResult = sanitizeNodeConfigInput(config)
  if (!configResult.ok) return configResult

  if (groupId !== undefined && groupId !== null && typeof groupId !== 'string') {
    return { ok: false, error: 'groupId 格式无效' }
  }
  const normalizedGroupId = typeof groupId === 'string' && groupId.trim() ? groupId.trim() : null

  return {
    ok: true,
    data: {
      name: name.trim(),
      type: trimmedType,
      server: serverStr,
      port: parsedPort,
      config: configResult.config,
      groupId: normalizedGroupId,
    },
  }
}

// GET /api/nodes - 获取所有节点
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'read' })
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const groupId = searchParams.get('groupId')
    const pool = searchParams.get('pool') // pool=true 获取未分组节点

    const where: Record<string, unknown> = {}

    if (pool === 'true') {
      where.groupId = null
    } else if (groupId) {
      where.groupId = groupId
    }

    // ponytail: 不 include group/subscription —— 前端只用 groupId/subscriptionId 标量。
    // include subscription 会把订阅完整 yamlContent 复制进每个节点，网络传输爆炸。
    const nodes = await prisma.proxyNode.findMany({
      where,
      // 加 id 次级排序：订阅同步是 createMany 批量写入，createdAt 可能相同，
      // 没有次级排序时整组引用的展开顺序会与后端服务端查询不一致
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })

    const nodesWithConfig = nodes.map((node) => ({
      ...node,
      config: safeParseNodeConfig(node.config),
    }))

    return NextResponse.json(nodesWithConfig)
  } catch (error) {
    console.error('获取节点失败:', error)
    return NextResponse.json({ error: '获取节点失败' }, { status: 500 })
  }
}

// POST /api/nodes - 创建节点
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }

    const validated = validateNodePayload(parsedBody.data)
    if (!validated.ok) {
      return NextResponse.json({ error: validated.error }, { status: 400 })
    }

    const { name, type, server, port, config, groupId } = validated.data

    if (groupId) {
      const targetGroup = await prisma.group.findUnique({
        where: { id: groupId },
        select: { id: true },
      })
      if (!targetGroup) {
        return NextResponse.json({ error: '目标分组不存在' }, { status: 404 })
      }
    }

    const node = await prisma.proxyNode.create({
      data: {
        name,
        type,
        server,
        port,
        config: JSON.stringify(config),
        groupId,
      },
    })

    if (groupId) {
      await resyncAffectedGroups([groupId], request)
    }

    await resyncProxyRuntime()

    return NextResponse.json(
      {
        ...node,
        config: safeParseNodeConfig(node.config),
      },
      { status: 201 }
    )
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2003')) {
      return NextResponse.json({ error: '目标分组不存在' }, { status: 400 })
    }
    console.error('创建节点失败:', error)
    return NextResponse.json({ error: '创建节点失败' }, { status: 500 })
  }
}

// PUT /api/nodes - 更新节点（支持单个节点完整更新和批量分组更新）
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const body = parsedBody.data

    if (body.nodeIds !== undefined) {
      // 批量更新分组（拖拽功能）
      const { nodeIds, groupId } = body
      if (
        !Array.isArray(nodeIds) ||
        nodeIds.length === 0 ||
        !nodeIds.every((id): id is string => typeof id === 'string' && id.trim() !== '')
      ) {
        return NextResponse.json({ error: 'nodeIds 必须是非空字符串数组' }, { status: 400 })
      }

      if (groupId === undefined) {
        return NextResponse.json({ error: '缺少 groupId 参数' }, { status: 400 })
      }
      if (groupId !== null && typeof groupId !== 'string') {
        return NextResponse.json({ error: 'groupId 格式无效' }, { status: 400 })
      }
      const normalizedGroupId = typeof groupId === 'string' && groupId.trim() ? groupId.trim() : null

      if (normalizedGroupId) {
        const targetGroup = await prisma.group.findUnique({
          where: { id: normalizedGroupId },
          select: { id: true },
        })
        if (!targetGroup) {
          return NextResponse.json({ error: '目标分组不存在' }, { status: 404 })
        }
      }

      const cleanNodeIds = nodeIds.map((id) => id.trim())
      const previousNodes = await prisma.proxyNode.findMany({
        where: { id: { in: cleanNodeIds } },
        select: { groupId: true },
      })

      await prisma.proxyNode.updateMany({
        where: {
          id: { in: cleanNodeIds },
        },
        data: {
          groupId: normalizedGroupId,
        },
      })

      await resyncAffectedGroups(
        [...previousNodes.map((n) => n.groupId), normalizedGroupId],
        request
      )

      await resyncProxyRuntime()

      return NextResponse.json({ success: true })
    }

    if (typeof body.id === 'string' && body.id.trim() !== '') {
      // 单个节点完整更新（编辑功能）
      const validated = validateNodePayload(body)
      if (!validated.ok) {
        return NextResponse.json({ error: validated.error }, { status: 400 })
      }
      const { name, type, server, port, config, groupId } = validated.data

      if (groupId) {
        const targetGroup = await prisma.group.findUnique({
          where: { id: groupId },
          select: { id: true },
        })
        if (!targetGroup) {
          return NextResponse.json({ error: '目标分组不存在' }, { status: 404 })
        }
      }

      const targetId = body.id.trim()
      const previousNode = await prisma.proxyNode.findUnique({
        where: { id: targetId },
        select: { groupId: true, type: true, server: true, port: true, config: true },
      })

      const connectionChanged =
        !previousNode ||
        previousNode.type !== type ||
        previousNode.server !== server ||
        previousNode.port !== port ||
        JSON.stringify(safeParseNodeConfig(previousNode.config)) !== JSON.stringify(config)

      const updatedNode = await prisma.proxyNode.update({
        where: {
          id: targetId,
        },
        data: {
          name,
          type,
          server,
          port,
          config: JSON.stringify(config),
          groupId,
          ...(connectionChanged
            ? {
                lastTestStatus: null,
                lastLatency: null,
                lastTestPort: null,
                lastTestMethod: null,
                lastTestError: null,
                lastTestedAt: null,
              }
            : {}),
        },
      })

      await resyncAffectedGroups([previousNode?.groupId, groupId], request)

      await resyncProxyRuntime()

      return NextResponse.json({
        ...updatedNode,
        config: safeParseNodeConfig(updatedNode.config),
      })
    }

    return NextResponse.json({ error: '无效的请求参数' }, { status: 400 })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '节点不存在' }, { status: 404 })
    }
    if (isPrismaErrorCode(error, 'P2003')) {
      return NextResponse.json({ error: '目标分组不存在' }, { status: 400 })
    }
    console.error('更新节点失败:', error)
    return NextResponse.json({ error: '更新节点失败' }, { status: 500 })
  }
}

// DELETE /api/nodes - 批量删除节点（兼容 URL query ?ids=a,b 与 JSON body { ids: string[] }）
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const idsParam = searchParams.get('ids')
    let nodeIds: string[] = []

    if (idsParam !== null) {
      nodeIds = idsParam
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean)
    } else {
      const rawBody = await request.text()
      if (rawBody.trim()) {
        let parsed: unknown
        try {
          parsed = JSON.parse(rawBody)
        } catch {
          return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
        }
        if (!isPlainObject(parsed)) {
          return NextResponse.json({ error: '请求体必须是对象' }, { status: 400 })
        }
        if (Array.isArray(parsed.ids)) {
          if (!parsed.ids.every((id): id is string => typeof id === 'string')) {
            return NextResponse.json({ error: 'ids 必须是字符串数组' }, { status: 400 })
          }
          nodeIds = parsed.ids.map((id) => id.trim()).filter(Boolean)
        } else if (typeof parsed.ids === 'string') {
          nodeIds = parsed.ids
            .split(',')
            .map((id) => id.trim())
            .filter(Boolean)
        }
      }
    }

    const uniqueNodeIds = Array.from(new Set(nodeIds))
    if (uniqueNodeIds.length === 0) {
      return NextResponse.json({ error: '缺少节点 ID' }, { status: 400 })
    }

    const previousNodes = await prisma.proxyNode.findMany({
      where: { id: { in: uniqueNodeIds } },
      select: { groupId: true },
    })

    const result = await prisma.proxyNode.deleteMany({
      where: {
        id: { in: uniqueNodeIds },
      },
    })

    if (result.count > 0) {
      await resyncAffectedGroups(
        previousNodes.map((n) => n.groupId),
        request
      )
      try {
        await detachNodesFromChannels(uniqueNodeIds)
      } catch (error) {
        console.error('删除节点后清理代理通道引用失败:', error)
      }
      await resyncProxyRuntime()
    }

    return NextResponse.json({ success: true, deleted: result.count })
  } catch (error) {
    console.error('删除节点失败:', error)
    return NextResponse.json({ error: '删除节点失败' }, { status: 500 })
  }
}
