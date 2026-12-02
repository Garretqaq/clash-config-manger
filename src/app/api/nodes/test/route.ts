import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { batchTestNodes } from '@/lib/services/connectivity'

// Mark as dynamic route
export const dynamic = "force-dynamic";

const MAX_TEST_NODE_IDS = 200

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

// POST /api/nodes/test - 测试节点连通性
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    let body: unknown
    try {
      body = await request.json()
    } catch {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }

    if (!isPlainObject(body)) {
      return NextResponse.json({ error: '请求体必须是对象' }, { status: 400 })
    }

    const { nodeIds, options } = body

    if (
      !Array.isArray(nodeIds) ||
      nodeIds.length === 0 ||
      !nodeIds.every((id): id is string => typeof id === 'string' && id.trim() !== '')
    ) {
      return NextResponse.json(
        { error: '请提供要测试的节点 ID 非空字符串数组' },
        { status: 400 }
      )
    }

    if (nodeIds.length > MAX_TEST_NODE_IDS) {
      return NextResponse.json(
        { error: `单次最多测试 ${MAX_TEST_NODE_IDS} 个节点` },
        { status: 400 }
      )
    }

    const uniqueNodeIds = Array.from(new Set(nodeIds.map((id) => id.trim())))

    const opts = isPlainObject(options) ? options : {}
    const rawConcurrency =
      typeof opts.concurrency === 'number' && Number.isFinite(opts.concurrency)
        ? Math.floor(opts.concurrency)
        : 5
    const concurrency = Math.min(20, Math.max(1, rawConcurrency))

    const rawTimeout =
      typeof opts.timeout === 'number' && Number.isFinite(opts.timeout)
        ? Math.round(opts.timeout)
        : 3000
    const timeout = Math.min(10000, Math.max(500, rawTimeout))

    // 获取节点数据
    const nodes = await prisma.proxyNode.findMany({
      where: { id: { in: uniqueNodeIds } },
    })

    if (nodes.length === 0) {
      return NextResponse.json(
        { error: '未找到指定的节点' },
        { status: 404 }
      )
    }

    // 执行批量测试（安全解析 config、夹紧参数并传递请求取消信号）
    const nodeData = nodes.map((node) => ({
      id: node.id,
      type: node.type,
      server: node.server,
      port: node.port,
      config: safeParseNodeConfig(node.config),
    }))

    const results = await batchTestNodes(nodeData, {
      concurrency,
      timeout,
      signal: request.signal,
    })

    return NextResponse.json({
      success: true,
      results,
      timestamp: new Date(),
    })
  } catch (error) {
    console.error('节点测试失败:', error)
    return NextResponse.json(
      { error: '测试失败' },
      { status: 500 }
    )
  }
}
