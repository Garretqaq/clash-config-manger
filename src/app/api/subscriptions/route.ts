import { NextRequest, NextResponse } from 'next/server'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { ClashParser } from '@/lib/clash-parser'
import { regenerateConfigsReferencingGroups } from '@/lib/subscription-sync'
import { findConfigsReferencingGroups } from '@/lib/node-group-references'

// Mark as dynamic route
export const dynamic = "force-dynamic";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function safeParseJsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : {}
  } catch {
    return {}
  }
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

/** 订阅名下的全部分组 ID（同步后的联动重生成与删除前预警都要用） */
async function listSubscriptionGroupIds(subscriptionId: string): Promise<string[]> {
  const groups = await prisma.group.findMany({
    where: { subscriptionId },
    select: { id: true },
  })
  return groups.map((group) => group.id)
}

function isValidHttpUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 提取各协议的关键身份参数，用于辅助在改名场景下保持原有节点 id 与分组归属
 */
function getProtocolKeyParam(type: string, config: Record<string, unknown>): string {
  switch (type) {
    case 'vmess':
    case 'vless':
      return typeof config.uuid === 'string' ? config.uuid : ''
    case 'trojan':
    case 'hysteria2':
    case 'ss':
    case 'ssr':
      return typeof config.password === 'string' ? config.password : ''
    case 'hysteria':
      return typeof config.auth === 'string'
        ? config.auth
        : typeof config['auth-str'] === 'string'
          ? config['auth-str']
          : ''
    case 'socks5':
    case 'http':
      return typeof config.username === 'string' ? config.username : ''
    case 'tailscale':
      return typeof config.hostname === 'string'
        ? config.hostname
        : typeof config['auth-key'] === 'string'
          ? config['auth-key']
          : ''
    default:
      return ''
  }
}

function takeFromQueue<T>(map: Map<string, T[]>, key: string, usedIds: Set<string>, getId: (item: T) => string): T | null {
  const queue = map.get(key)
  if (!queue || queue.length === 0) return null
  while (queue.length > 0) {
    const candidate = queue.shift()!
    if (!usedIds.has(getId(candidate))) {
      return candidate
    }
  }
  return null
}

// GET /api/subscriptions - 获取所有订阅
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    // ponytail: select 排除 yamlContent —— 列表页不用它，整份 YAML 白传
    const subscriptions = await prisma.subscription.findMany({
      select: {
        id: true,
        name: true,
        url: true,
        enabled: true,
        lastSyncAt: true,
        _count: { select: { nodes: true } },
        groups: {
          select: { id: true, name: true, _count: { select: { nodes: true } } },
        },
      },
      orderBy: {
        createdAt: 'desc',
      },
    })

    return NextResponse.json(subscriptions)
  } catch (error) {
    console.error('获取订阅失败:', error)
    return NextResponse.json({ error: '获取订阅失败' }, { status: 500 })
  }
}

// POST /api/subscriptions - 创建订阅
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { name, url, yamlContent } = parsedBody.data

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: '订阅名称不能为空' }, { status: 400 })
    }
    if (url !== undefined && url !== null && typeof url !== 'string') {
      return NextResponse.json({ error: '订阅链接格式无效' }, { status: 400 })
    }
    if (yamlContent !== undefined && yamlContent !== null && typeof yamlContent !== 'string') {
      return NextResponse.json({ error: 'YAML 内容格式无效' }, { status: 400 })
    }

    const trimmedName = name.trim()
    const trimmedUrl = typeof url === 'string' ? url.trim() : ''
    const hasYaml = typeof yamlContent === 'string' && yamlContent.trim() !== ''

    if (!trimmedUrl && !hasYaml) {
      return NextResponse.json({ error: '请提供订阅链接或订阅内容' }, { status: 400 })
    }

    if (trimmedUrl && !isValidHttpUrl(trimmedUrl)) {
      return NextResponse.json({ error: '订阅链接必须为有效的 http 或 https URL' }, { status: 400 })
    }

    // 先在事务外解析并校验节点内容，避免失败时留下孤儿订阅与空分组
    let normalizedProxies: ReturnType<typeof ClashParser.normalizeProxy>[] = []
    if (hasYaml) {
      let config
      try {
        config = ClashParser.parseContent(yamlContent as string)
      } catch {
        return NextResponse.json({ error: '订阅内容解析失败，请检查格式' }, { status: 400 })
      }
      const proxies = ClashParser.extractProxies(config)
      const validatedProxies = proxies.filter(ClashParser.validateProxy)
      if (validatedProxies.length === 0) {
        return NextResponse.json({ error: '未解析出有效的代理节点' }, { status: 400 })
      }
      normalizedProxies = validatedProxies.map(ClashParser.normalizeProxy)
    }

    const subscription = await prisma.$transaction(async (tx) => {
      // ponytail: 有 URL 就不存 yamlContent —— 同步时从 URL 拉最新，存整份快照既占空间又会读到旧数据。
      // 仅纯粘贴（无 URL）时保留 yaml 作为唯一的再同步源。
      const sub = await tx.subscription.create({
        data: {
          name: trimmedName,
          url: trimmedUrl,
          yamlContent: trimmedUrl ? null : (yamlContent as string) || null,
        },
      })

      const group = await tx.group.create({
        data: {
          name: `${trimmedName} - 默认`,
          type: 'select',
          subscriptionId: sub.id,
        },
      })

      if (normalizedProxies.length > 0) {
        const BATCH_SIZE = 500
        for (let i = 0; i < normalizedProxies.length; i += BATCH_SIZE) {
          const batch = normalizedProxies.slice(i, i + BATCH_SIZE)
          await tx.proxyNode.createMany({
            data: batch.map((proxy) => ({
              name: proxy.name,
              type: proxy.type,
              server: proxy.server,
              port: Number(proxy.port),
              config: JSON.stringify(proxy.config),
              subscriptionId: sub.id,
              groupId: group.id,
            })),
          })
        }
      }

      return sub
    })

    return NextResponse.json(
      {
        ...subscription,
        nodeCount: normalizedProxies.length,
      },
      { status: 201 }
    )
  } catch (error) {
    console.error('创建订阅失败:', error)
    return NextResponse.json({ error: '创建订阅失败' }, { status: 500 })
  }
}

// PUT /api/subscriptions - 同步订阅或更新信息
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const body = parsedBody.data
    const { id, action } = body

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少订阅 ID' }, { status: 400 })
    }
    const subId = id.trim()

    if (action === 'sync') {
      const subscription = await prisma.subscription.findUnique({
        where: { id: subId },
        select: {
          id: true,
          name: true,
          url: true,
          yamlContent: true,
        },
      })

      if (!subscription) {
        return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
      }

      // 在事务外拉取并解析配置：优先从 URL 拉最新，纯粘贴订阅才回退到存储的 yamlContent
      let config
      try {
        if (subscription.url) {
          config = await ClashParser.fetchFromUrl(subscription.url)
        } else if (subscription.yamlContent) {
          config = ClashParser.parseContent(subscription.yamlContent)
        } else {
          return NextResponse.json({ error: '订阅没有可用的配置内容' }, { status: 400 })
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : ''
        // 仅回传安全的参数/网络守卫提示，避免泄露底层堆栈或内部地址细节
        const safeHints = [
          'URL',
          '协议',
          '内网',
          '保留地址',
          '重定向',
          '超时',
          '体积超过限制',
          '解析 YAML 失败',
          'HTTP ',
        ]
        const safeMessage = safeHints.some((hint) => msg.includes(hint))
          ? msg
          : '拉取或解析订阅失败，请检查订阅链接'
        return NextResponse.json({ error: safeMessage }, { status: 400 })
      }

      const proxies = ClashParser.extractProxies(config)
      console.log(`[订阅同步] ${subscription.name}: 获取到 ${proxies.length} 个原始节点`)

      const validatedProxies = proxies.filter(ClashParser.validateProxy)
      console.log(
        `[订阅同步] ${subscription.name}: 验证通过 ${validatedProxies.length} 个节点，${proxies.length - validatedProxies.length} 个被过滤`
      )

      // 0 节点保护：避免上游错误页面或空响应误删现网全部节点
      if (validatedProxies.length === 0) {
        return NextResponse.json(
          { error: '同步中止：未解析出任何有效节点，已保留原有节点' },
          { status: 400 }
        )
      }

      const normalizedProxies = validatedProxies.map(ClashParser.normalizeProxy)
      console.log(`[订阅同步] ${subscription.name}: 准备增量同步 ${normalizedProxies.length} 个节点`)

      const syncResult = await prisma.$transaction(
        async (tx) => {
          const [existingNodes, existingGroups] = await Promise.all([
            tx.proxyNode.findMany({
              where: { subscriptionId: subId },
              orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
            }),
            tx.group.findMany({
              where: { subscriptionId: subId },
            }),
          ])

          let defaultGroup = existingGroups.find((g) => g.name.endsWith('默认'))
          if (!defaultGroup) {
            defaultGroup = await tx.group.create({
              data: {
                name: `${subscription.name} - 默认`,
                type: 'select',
                subscriptionId: subId,
              },
            })
          }

          type ExistingNode = (typeof existingNodes)[number]

          // 构建多级稳定复合键队列：
          // 1) strictKey: type|server|port|name|protoKey（精准匹配）
          // 2) nameEndpointKey: type|server|port|name（同节点改密码/参数时保留 ID 与分组）
          // 3) credEndpointKey: type|server|port|protoKey（同凭证改名时保留 ID 与分组）
          const strictQueues = new Map<string, ExistingNode[]>()
          const nameEndpointQueues = new Map<string, ExistingNode[]>()
          const credEndpointQueues = new Map<string, ExistingNode[]>()

          const pushQueue = (map: Map<string, ExistingNode[]>, key: string, node: ExistingNode) => {
            const q = map.get(key)
            if (q) q.push(node)
            else map.set(key, [node])
          }

          for (const oldNode of existingNodes) {
            const oldConfig = safeParseJsonObject(oldNode.config)
            const protoKey = getProtocolKeyParam(oldNode.type, oldConfig)
            pushQueue(
              strictQueues,
              `${oldNode.type}\0${oldNode.server}\0${oldNode.port}\0${oldNode.name}\0${protoKey}`,
              oldNode
            )
            pushQueue(
              nameEndpointQueues,
              `${oldNode.type}\0${oldNode.server}\0${oldNode.port}\0${oldNode.name}`,
              oldNode
            )
            if (protoKey) {
              pushQueue(
                credEndpointQueues,
                `${oldNode.type}\0${oldNode.server}\0${oldNode.port}\0${protoKey}`,
                oldNode
              )
            }
          }

          const usedOldIds = new Set<string>()
          const matchedIncoming = new Array<ExistingNode | null>(normalizedProxies.length).fill(null)

          const incomingMeta = normalizedProxies.map((p) => {
            const protoKey = getProtocolKeyParam(p.type, p.config)
            return {
              strictKey: `${p.type}\0${p.server}\0${p.port}\0${p.name}\0${protoKey}`,
              nameEndpointKey: `${p.type}\0${p.server}\0${p.port}\0${p.name}`,
              credEndpointKey: protoKey ? `${p.type}\0${p.server}\0${p.port}\0${protoKey}` : '',
              configJson: JSON.stringify(p.config),
            }
          })

          // Pass 1: 严格复合键匹配
          for (let i = 0; i < normalizedProxies.length; i++) {
            const match = takeFromQueue(strictQueues, incomingMeta[i].strictKey, usedOldIds, (n) => n.id)
            if (match) {
              usedOldIds.add(match.id)
              matchedIncoming[i] = match
            }
          }

          // Pass 2: 同名同端点匹配
          for (let i = 0; i < normalizedProxies.length; i++) {
            if (matchedIncoming[i]) continue
            const match = takeFromQueue(
              nameEndpointQueues,
              incomingMeta[i].nameEndpointKey,
              usedOldIds,
              (n) => n.id
            )
            if (match) {
              usedOldIds.add(match.id)
              matchedIncoming[i] = match
            }
          }

          // Pass 3: 同端点同凭证匹配（节点改名场景）
          for (let i = 0; i < normalizedProxies.length; i++) {
            if (matchedIncoming[i] || !incomingMeta[i].credEndpointKey) continue
            const match = takeFromQueue(
              credEndpointQueues,
              incomingMeta[i].credEndpointKey,
              usedOldIds,
              (n) => n.id
            )
            if (match) {
              usedOldIds.add(match.id)
              matchedIncoming[i] = match
            }
          }

          // 1) 更新发生变更的匹配节点（保留既有 id 与用户自定义 groupId）
          const toUpdate: Array<{
            id: string
            data: { name: string; type: string; server: string; port: number; config: string }
          }> = []
          const toCreate: Array<{
            name: string
            type: string
            server: string
            port: number
            config: string
            subscriptionId: string
            groupId: string
          }> = []

          for (let i = 0; i < normalizedProxies.length; i++) {
            const p = normalizedProxies[i]
            const nextConfigJson = incomingMeta[i].configJson
            const existing = matchedIncoming[i]
            if (existing) {
              if (
                existing.name !== p.name ||
                existing.type !== p.type ||
                existing.server !== p.server ||
                existing.port !== Number(p.port) ||
                existing.config !== nextConfigJson
              ) {
                toUpdate.push({
                  id: existing.id,
                  data: {
                    name: p.name,
                    type: p.type,
                    server: p.server,
                    port: Number(p.port),
                    config: nextConfigJson,
                  },
                })
              }
            } else {
              toCreate.push({
                name: p.name,
                type: p.type,
                server: p.server,
                port: Number(p.port),
                config: nextConfigJson,
                subscriptionId: subId,
                groupId: defaultGroup.id,
              })
            }
          }

          const UPDATE_CHUNK_SIZE = 50
          for (let i = 0; i < toUpdate.length; i += UPDATE_CHUNK_SIZE) {
            const chunk = toUpdate.slice(i, i + UPDATE_CHUNK_SIZE)
            await Promise.all(
              chunk.map((item) =>
                tx.proxyNode.update({
                  where: { id: item.id },
                  data: item.data,
                })
              )
            )
          }

          // 2) 删除上游已下线的旧节点
          const toDeleteIds = existingNodes
            .filter((n) => !usedOldIds.has(n.id))
            .map((n) => n.id)

          if (toDeleteIds.length > 0) {
            const DELETE_BATCH_SIZE = 500
            for (let i = 0; i < toDeleteIds.length; i += DELETE_BATCH_SIZE) {
              const idBatch = toDeleteIds.slice(i, i + DELETE_BATCH_SIZE)
              await tx.proxyNode.deleteMany({
                where: {
                  id: { in: idBatch },
                  subscriptionId: subId,
                },
              })
            }
          }

          // 3) 分批插入新增节点
          const CREATE_BATCH_SIZE = 500
          for (let i = 0; i < toCreate.length; i += CREATE_BATCH_SIZE) {
            const batch = toCreate.slice(i, i + CREATE_BATCH_SIZE)
            await tx.proxyNode.createMany({
              data: batch,
            })
          }

          // 4) 更新同步时间
          await tx.subscription.update({
            where: { id: subId },
            data: { lastSyncAt: new Date() },
          })

          return {
            defaultGroup,
            stats: {
              updated: toUpdate.length,
              created: toCreate.length,
              deleted: toDeleteIds.length,
              unchanged: normalizedProxies.length - toUpdate.length - toCreate.length,
            },
          }
        },
        { timeout: 30000 }
      )

      console.log(
        `[订阅同步] ${subscription.name}: 完成同步 (总计 ${normalizedProxies.length}, 新增 ${syncResult.stats.created}, 更新 ${syncResult.stats.updated}, 删除 ${syncResult.stats.deleted})`
      )

      // 节点变更后，联动重算整组引用了本订阅分组的配置（失败不阻断同步本身）
      let resync = { affected: 0, failures: [] as string[] }
      try {
        resync = await regenerateConfigsReferencingGroups(await listSubscriptionGroupIds(subId))
      } catch (error) {
        console.error(`[订阅同步] ${subscription.name}: 联动重生成配置失败`, error)
      }

      return NextResponse.json({
        success: true,
        count: normalizedProxies.length,
        groupId: syncResult.defaultGroup.id,
        groupName: syncResult.defaultGroup.name,
        stats: syncResult.stats,
        configsUpdated: resync.affected,
        configsFailed: resync.failures,
      })
    }

    // 更新订阅基础信息
    const { name, url, enabled } = body

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: '订阅名称不能为空' }, { status: 400 })
    }
    if (url !== undefined) {
      if (typeof url !== 'string') {
        return NextResponse.json({ error: '订阅链接格式无效' }, { status: 400 })
      }
      if (url.trim() && !isValidHttpUrl(url.trim())) {
        return NextResponse.json({ error: '订阅链接必须为有效的 http 或 https URL' }, { status: 400 })
      }
    }
    if (enabled !== undefined && typeof enabled !== 'boolean') {
      return NextResponse.json({ error: 'enabled 必须为布尔值' }, { status: 400 })
    }
    if (name === undefined && url === undefined && enabled === undefined) {
      return NextResponse.json({ error: '没有可更新的字段' }, { status: 400 })
    }

    const subscription = await prisma.subscription.update({
      where: { id: subId },
      data: {
        ...(typeof name === 'string' ? { name: name.trim() } : {}),
        ...(typeof url === 'string' ? { url: url.trim() } : {}),
        ...(typeof enabled === 'boolean' ? { enabled } : {}),
      },
    })

    return NextResponse.json(subscription)
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    }
    console.error('操作订阅失败:', error)
    return NextResponse.json({ error: '操作订阅失败' }, { status: 500 })
  }
}

// DELETE /api/subscriptions - 删除订阅
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()
    const force = searchParams.get('force') === 'true'

    if (!id) {
      return NextResponse.json({ error: '缺少订阅 ID' }, { status: 400 })
    }

    // 删除前预警：本订阅的分组可能被配置整组引用，删除会让那些引用失效
    if (!force) {
      const referencedConfigs = await findConfigsReferencingGroups(
        await listSubscriptionGroupIds(id)
      )
      if (referencedConfigs.length > 0) {
        return NextResponse.json(
          {
            error: `有 ${referencedConfigs.length} 份配置整组引用了该订阅的分组，删除后这些引用会失效`,
            referencedConfigs,
          },
          { status: 409 }
        )
      }
    }

    const deleted = await prisma.$transaction(async (tx) => {
      const existing = await tx.subscription.findUnique({
        where: { id },
        select: { id: true },
      })
      if (!existing) return false

      await tx.proxyNode.deleteMany({
        where: { subscriptionId: id },
      })

      await tx.group.deleteMany({
        where: { subscriptionId: id },
      })

      await tx.subscription.delete({
        where: { id },
      })
      return true
    })

    if (!deleted) {
      return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    }

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '订阅不存在' }, { status: 404 })
    }
    console.error('删除订阅失败:', error)
    return NextResponse.json({ error: '删除订阅失败' }, { status: 500 })
  }
}
