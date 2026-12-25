import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import {
  batchTestNodes,
  clampConcurrency,
  clampTimeout,
  normalizeTestMode,
  type TestResult,
} from '@/lib/services/connectivity'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const MAX_TEST_NODE_IDS = 500
const PERSIST_BATCH_SIZE = 15
const MAX_ERROR_LENGTH = 180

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

function truncateError(error: string | undefined): string | null {
  if (!error) return null
  const clean = error.replace(/\s+/g, ' ').trim()
  if (!clean) return null
  return clean.length > MAX_ERROR_LENGTH ? `${clean.slice(0, MAX_ERROR_LENGTH - 1)}…` : clean
}

function serializeTestResult(result: TestResult) {
  return {
    nodeId: result.nodeId,
    port: result.port,
    status: result.status,
    connected: result.connected,
    latency: result.latency,
    method: result.method,
    error: result.error,
    timestamp: result.timestamp.toISOString(),
  }
}

function buildSummary(results: TestResult[]) {
  let connected = 0
  let failed = 0
  let unsupported = 0
  for (const r of results) {
    if (r.status === 'connected') connected += 1
    else if (r.status === 'unsupported') unsupported += 1
    else failed += 1
  }
  return { connected, failed, unsupported }
}

/**
 * 串行批写持久化器：避免 SQLite 并发写锁（SQLITE_BUSY），同时跳过被取消的条目
 */
function createResultPersister(enabled: boolean) {
  const buffer: TestResult[] = []
  let writeChain: Promise<void> = Promise.resolve()

  const persistBatch = (items: TestResult[]) => {
    if (!enabled || items.length === 0) return
    writeChain = writeChain
      .then(async () => {
        await prisma.$transaction(async (tx) => {
          for (const item of items) {
            await tx.proxyNode.updateMany({
              where: { id: item.nodeId },
              data: {
                lastTestStatus: item.status,
                lastLatency: item.status === 'connected' ? item.latency : null,
                lastTestPort: item.port,
                lastTestMethod: item.method,
                lastTestError: item.status === 'connected' ? null : truncateError(item.error),
                lastTestedAt: item.timestamp,
              },
            })
          }
        })
      })
      .catch((err) => {
        console.error('持久化节点测试结果失败:', err)
      })
  }

  return {
    push(result: TestResult) {
      if (!enabled) return
      if (result.error === '测试已取消') return
      buffer.push(result)
      if (buffer.length >= PERSIST_BATCH_SIZE) {
        const batch = buffer.splice(0, buffer.length)
        persistBatch(batch)
      }
    },
    async flush() {
      if (!enabled) return
      if (buffer.length > 0) {
        const batch = buffer.splice(0, buffer.length)
        persistBatch(batch)
      }
      await writeChain
    },
  }
}

// POST /api/nodes/test - 测试节点连通性与延迟（支持流式 NDJSON 与普通 JSON）
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'nodes', level: 'write' })
  if ('response' in auth) return auth.response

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

    const uniqueNodeIds = Array.from(new Set(nodeIds.map((id) => id.trim())))
    if (uniqueNodeIds.length > MAX_TEST_NODE_IDS) {
      return NextResponse.json(
        { error: `单次最多测试 ${MAX_TEST_NODE_IDS} 个节点` },
        { status: 400 }
      )
    }

    const opts = isPlainObject(options) ? options : {}
    const concurrency = clampConcurrency(
      typeof opts.concurrency === 'number' ? opts.concurrency : undefined
    )
    const timeout = clampTimeout(typeof opts.timeout === 'number' ? opts.timeout : undefined)
    const mode = normalizeTestMode(opts.mode)
    const stream = opts.stream === true
    const persist = opts.persist !== false

    // 获取节点数据并保持请求顺序
    const nodes = await prisma.proxyNode.findMany({
      where: { id: { in: uniqueNodeIds } },
    })

    if (nodes.length === 0) {
      return NextResponse.json({ error: '未找到指定的节点' }, { status: 404 })
    }

    const nodeById = new Map(nodes.map((node) => [node.id, node]))
    const orderedNodes = uniqueNodeIds
      .map((id) => nodeById.get(id))
      .filter((node): node is (typeof nodes)[number] => Boolean(node))

    const nodeData = orderedNodes.map((node) => ({
      id: node.id,
      type: node.type,
      server: node.server,
      port: node.port,
      config: safeParseNodeConfig(node.config),
    }))

    const persister = createResultPersister(persist)

    if (stream) {
      const encoder = new TextEncoder()
      const abortController = new AbortController()
      const onRequestAbort = () => abortController.abort()

      if (request.signal.aborted) {
        abortController.abort()
      } else {
        request.signal.addEventListener('abort', onRequestAbort, { once: true })
      }

      let streamClosed = false

      const readable = new ReadableStream<Uint8Array>({
        async start(controller) {
          const enqueueJson = (payload: unknown) => {
            if (streamClosed) return
            try {
              controller.enqueue(encoder.encode(`${JSON.stringify(payload)}\n`))
            } catch {
              streamClosed = true
            }
          }

          const closeStream = () => {
            if (streamClosed) return
            streamClosed = true
            try {
              controller.close()
            } catch {
              // 流已被取消或关闭
            }
          }

          let completedCount = 0
          const completedResults: TestResult[] = []

          try {
            enqueueJson({
              type: 'start',
              total: nodeData.length,
              mode,
            })

            await batchTestNodes(nodeData, {
              concurrency,
              timeout,
              mode,
              signal: abortController.signal,
              onResult: (result, completed, total) => {
                if (result.error === '测试已取消') return
                completedCount = completed
                completedResults.push(result)
                persister.push(result)
                enqueueJson({
                  type: 'result',
                  completed,
                  total,
                  result: serializeTestResult(result),
                })
              },
            })

            await persister.flush()

            enqueueJson({
              type: 'done',
              total: nodeData.length,
              completed: completedCount,
              aborted: abortController.signal.aborted,
              summary: buildSummary(completedResults),
              timestamp: new Date().toISOString(),
            })
          } catch (error) {
            console.error('流式节点测试异常:', error)
            await persister.flush()
            enqueueJson({
              type: 'error',
              error: error instanceof Error ? error.message : '测试失败',
            })
          } finally {
            request.signal.removeEventListener('abort', onRequestAbort)
            closeStream()
          }
        },
        cancel() {
          streamClosed = true
          abortController.abort()
        },
      })

      return new Response(readable, {
        headers: {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
        },
      })
    }

    const results = await batchTestNodes(nodeData, {
      concurrency,
      timeout,
      mode,
      signal: request.signal,
    })

    for (const result of results) {
      persister.push(result)
    }
    await persister.flush()

    return NextResponse.json({
      success: true,
      results: results.map(serializeTestResult),
      summary: buildSummary(results),
      timestamp: new Date(),
    })
  } catch (error) {
    console.error('节点测试失败:', error)
    return NextResponse.json({ error: '测试失败' }, { status: 500 })
  }
}
