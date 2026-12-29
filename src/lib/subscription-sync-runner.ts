import { prisma } from './db'
import { ClashParser } from './clash-parser'
import { applyProxyFiltersAndPrefix } from './clash-proxy-providers'
import { safeParseJsonObject } from './config-build'
import { parseFetchProxy, resolveFetchProxy } from './subscription-fetch-proxy'
import { hasSubscriptionUrls, parseSubscriptionUrls } from './subscription-urls'
import { regenerateConfigsReferencingTargets } from './subscription-sync'
import { detachNodesFromChannels } from './proxy-runtime/store'
import { reconcileProxyRuntime } from './proxy-runtime/manager'
import {
  computeNextSyncAt,
  formatSyncErrorMessage,
  runWithConcurrency,
} from './subscription-schedule-utils'

export interface SyncStats {
  updated: number
  created: number
  deleted: number
  unchanged: number
}

export type SyncSubscriptionResult =
  | {
      ok: true
      id: string
      name: string
      count: number
      groupId: string
      groupName: string
      stats: SyncStats
      configsUpdated: number
      configsFailed: string[]
      skippedRegenerate: boolean
      lastSyncAt: string
      nextSyncAt: string | null
      warning?: string
    }
  | {
      ok: false
      id: string
      status: number
      error: string
      nextSyncAt?: string | null
    }

export interface SyncAllResult {
  total: number
  succeeded: number
  failed: number
  skipped: number
  configsUpdated: number
  configsFailed: string[]
  results: SyncSubscriptionResult[]
}

const SYNC_LOCKS_KEY = '__clashSubscriptionSyncLocks'

function getSyncLocks(): Map<string, Promise<SyncSubscriptionResult>> {
  const holder = globalThis as unknown as Record<
    string,
    Map<string, Promise<SyncSubscriptionResult>> | undefined
  >
  if (!holder[SYNC_LOCKS_KEY]) {
    holder[SYNC_LOCKS_KEY] = new Map()
  }
  return holder[SYNC_LOCKS_KEY]!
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

function takeFromQueue<T>(
  map: Map<string, T[]>,
  key: string,
  usedIds: Set<string>,
  getId: (item: T) => string
): T | null {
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

async function listSubscriptionGroupIds(subscriptionId: string): Promise<string[]> {
  const groups = await prisma.group.findMany({
    where: { subscriptionId },
    select: { id: true },
  })
  return groups.map((group) => group.id)
}

async function resyncProxyRuntime(logPrefix: string, subName: string): Promise<void> {
  try {
    await reconcileProxyRuntime()
  } catch (error) {
    console.error(`${logPrefix} ${subName}: 重载代理运行时失败`, error)
  }
}

async function recordSyncFailure(
  sub: { id: string; autoSync: boolean; enabled: boolean; url: string; syncInterval: number },
  safeMessage: string
): Promise<Date | null> {
  const nextSyncAt = computeNextSyncAt({
    autoSync: sub.autoSync,
    enabled: sub.enabled,
    hasUrl: hasSubscriptionUrls(sub.url),
    syncInterval: sub.syncInterval,
    now: new Date(),
  })

  try {
    await prisma.subscription.update({
      where: { id: sub.id },
      data: {
        lastSyncStatus: 'failed',
        lastSyncError: safeMessage,
        nextSyncAt,
      },
    })
  } catch (err) {
    console.error('[订阅同步] 写入失败状态异常:', err)
  }

  return nextSyncAt
}

async function executeSubscriptionSync(
  subId: string,
  options: { trigger?: 'manual' | 'scheduled'; baseUrl?: string }
): Promise<SyncSubscriptionResult> {
  const logPrefix = options.trigger === 'scheduled' ? '[定时同步]' : '[订阅同步]'

  const subscription = await prisma.subscription.findUnique({
    where: { id: subId },
    select: {
      id: true,
      name: true,
      url: true,
      yamlContent: true,
      enabled: true,
      autoSync: true,
      syncInterval: true,
      namePrefix: true,
      filter: true,
      excludeFilter: true,
      fetchProxy: true,
    },
  })

  if (!subscription) {
    return { ok: false, id: subId, status: 404, error: '订阅不存在' }
  }

  const failWithRecord = async (errorMsg: string): Promise<SyncSubscriptionResult> => {
    const nextSyncAt = await recordSyncFailure(subscription, errorMsg)
    return {
      ok: false,
      id: subId,
      status: 400,
      error: errorMsg,
      nextSyncAt: nextSyncAt ? nextSyncAt.toISOString() : null,
    }
  }

  // 在事务外拉取并解析配置：优先从 URL 列表拉最新，纯粘贴订阅才回退到存储的 yamlContent
  const urls = parseSubscriptionUrls(subscription.url)
  let proxies: ReturnType<typeof ClashParser.extractProxies> = []
  try {
    if (urls.length === 1) {
      const config = await ClashParser.fetchFromUrl(urls[0], {
        proxy: await resolveFetchProxy(parseFetchProxy(subscription.fetchProxy)),
      })
      proxies = ClashParser.extractProxies(config)
    } else if (urls.length > 1) {
      const fetchProxy = await resolveFetchProxy(parseFetchProxy(subscription.fetchProxy))
      const results = await runWithConcurrency(urls, 3, async (targetUrl, idx) => {
        try {
          const cfg = await ClashParser.fetchFromUrl(targetUrl, { proxy: fetchProxy })
          return {
            ok: true as const,
            index: idx,
            proxies: ClashParser.extractProxies(cfg),
          }
        } catch (err) {
          console.warn(
            `${logPrefix} ${subscription.name}: 第 ${idx + 1} 个链接拉取失败:`,
            err instanceof Error ? err.message : String(err)
          )
          return {
            ok: false as const,
            index: idx,
            error: formatSyncErrorMessage(err),
          }
        }
      })

      const failures = results.filter(
        (item): item is { ok: false; index: number; error: string } => !item.ok
      )
      if (failures.length > 0) {
        const preview = failures
          .slice(0, 2)
          .map((item) => `第 ${item.index + 1} 个链接拉取失败：${item.error}`)
          .join('；')
        const summary =
          failures.length > 2
            ? `${preview}（共 ${failures.length}/${urls.length} 个链接失败），已保留原有节点`
            : `${preview}，已保留原有节点`
        return await failWithRecord(summary.slice(0, 300))
      }

      const counts: number[] = []
      for (const item of results) {
        if (item.ok) {
          counts.push(item.proxies.length)
          proxies.push(...item.proxies)
        }
      }
      console.log(
        `${logPrefix} ${subscription.name}: 合并 ${urls.length} 个链接（各链接节点数: ${counts.join('/')}，总计 ${proxies.length}）`
      )
    } else if (subscription.yamlContent) {
      const config = ClashParser.parseContent(subscription.yamlContent)
      proxies = ClashParser.extractProxies(config)
    } else {
      return await failWithRecord('订阅没有可用的配置内容')
    }
  } catch (err) {
    console.warn(
      `${logPrefix} ${subscription.name}: 拉取上游失败:`,
      err instanceof Error ? err.message : String(err)
    )
    return await failWithRecord(formatSyncErrorMessage(err))
  }

  console.log(`${logPrefix} ${subscription.name}: 获取到 ${proxies.length} 个原始节点`)

  const validatedProxies = proxies.filter(ClashParser.validateProxy)
  console.log(
    `${logPrefix} ${subscription.name}: 验证通过 ${validatedProxies.length} 个节点，${proxies.length - validatedProxies.length} 个被过滤`
  )

  // 0 节点保护：避免上游错误页面或空响应误删现网全部节点
  if (validatedProxies.length === 0) {
    return await failWithRecord('同步中止：未解析出任何有效节点，已保留原有节点')
  }

  const normalizedProxies = applyProxyFiltersAndPrefix(
    validatedProxies.map(ClashParser.normalizeProxy),
    {
      filter: subscription.filter,
      excludeFilter: subscription.excludeFilter,
      namePrefix: subscription.namePrefix,
      dedupeNames: urls.length > 1,
    }
  )
  if (normalizedProxies.length === 0) {
    return await failWithRecord('同步中止：过滤后未保留任何有效节点，已保留原有节点')
  }

  const now = new Date()
  const nextSyncAt = computeNextSyncAt({
    autoSync: subscription.autoSync,
    enabled: subscription.enabled,
    hasUrl: urls.length > 0,
    syncInterval: subscription.syncInterval,
    now,
  })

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

      const previousGroupIds = existingNodes
        .map((node) => node.groupId)
        .filter((groupId): groupId is string => Boolean(groupId))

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
        const match = takeFromQueue(
          strictQueues,
          incomingMeta[i].strictKey,
          usedOldIds,
          (n) => n.id
        )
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
        data: {
          name: string
          type: string
          server: string
          port: number
          config: string
          lastTestStatus?: null
          lastLatency?: null
          lastTestPort?: null
          lastTestMethod?: null
          lastTestError?: null
          lastTestedAt?: null
        }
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
          const connectionChanged =
            existing.type !== p.type ||
            existing.server !== p.server ||
            existing.port !== Number(p.port) ||
            existing.config !== nextConfigJson
          if (existing.name !== p.name || connectionChanged) {
            toUpdate.push({
              id: existing.id,
              data: {
                name: p.name,
                type: p.type,
                server: p.server,
                port: Number(p.port),
                config: nextConfigJson,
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

      // 4) 更新同步时间、状态与下次计划时间
      await tx.subscription.update({
        where: { id: subId },
        data: {
          lastSyncAt: now,
          lastSyncStatus: 'success',
          lastSyncError: null,
          nextSyncAt,
        },
      })

      return {
        defaultGroup,
        previousGroupIds,
        updatedNodeIds: toUpdate.map((item) => item.id),
        deletedNodeIds: toDeleteIds,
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

  const hasNodeChanges =
    syncResult.stats.created > 0 ||
    syncResult.stats.updated > 0 ||
    syncResult.stats.deleted > 0

  console.log(
    `${logPrefix} ${subscription.name}: 完成同步 (总计 ${normalizedProxies.length}, 新增 ${syncResult.stats.created}, 更新 ${syncResult.stats.updated}, 删除 ${syncResult.stats.deleted}${hasNodeChanges ? '' : ', 无变更跳过重生成'})`
  )

  let resync = { affected: 0, failures: [] as string[] }
  let warning: string | undefined

  if (hasNodeChanges) {
    try {
      const subGroupIds = await listSubscriptionGroupIds(subId)
      const affectedGroupIds = Array.from(
        new Set([...subGroupIds, ...syncResult.previousGroupIds])
      )
      const affectedNodeIds = Array.from(
        new Set([...syncResult.updatedNodeIds, ...syncResult.deletedNodeIds])
      )
      resync = await regenerateConfigsReferencingTargets(
        { groupIds: affectedGroupIds, nodeIds: affectedNodeIds },
        options.baseUrl
      )
    } catch (error) {
      console.error(`${logPrefix} ${subscription.name}: 联动重生成配置失败`, error)
    }

    if (resync.failures.length > 0) {
      warning = `节点已同步，但部分配置重生成失败：${resync.failures.join('、')}`.slice(0, 300)
      try {
        await prisma.subscription.update({
          where: { id: subId },
          data: { lastSyncError: warning },
        })
      } catch (err) {
        console.error(`${logPrefix} ${subscription.name}: 写入重生成警告失败`, err)
      }
    }

    if (syncResult.deletedNodeIds.length > 0) {
      try {
        await detachNodesFromChannels(syncResult.deletedNodeIds)
      } catch (error) {
        console.error(`${logPrefix} ${subscription.name}: 清理代理通道引用失败`, error)
      }
    }

    await resyncProxyRuntime(logPrefix, subscription.name)
  }

  return {
    ok: true,
    id: subId,
    name: subscription.name,
    count: normalizedProxies.length,
    groupId: syncResult.defaultGroup.id,
    groupName: syncResult.defaultGroup.name,
    stats: syncResult.stats,
    configsUpdated: resync.affected,
    configsFailed: resync.failures,
    skippedRegenerate: !hasNodeChanges,
    lastSyncAt: now.toISOString(),
    nextSyncAt: nextSyncAt ? nextSyncAt.toISOString() : null,
    ...(warning ? { warning } : {}),
  }
}

/**
 * 统一订阅同步入口：带进程内按订阅 ID 互斥锁，避免手动同步与定时任务并发撞车
 */
export async function syncSubscriptionById(
  subId: string,
  options: { trigger?: 'manual' | 'scheduled'; baseUrl?: string } = {}
): Promise<SyncSubscriptionResult> {
  const locks = getSyncLocks()
  const existing = locks.get(subId)
  if (existing) {
    return existing
  }

  const task = executeSubscriptionSync(subId, options).finally(() => {
    if (locks.get(subId) === task) {
      locks.delete(subId)
    }
  })

  locks.set(subId, task)
  return task
}

const BATCH_SYNC_CONCURRENCY = 2

/**
 * 批量同步所有已启用的远程订阅（低并发受控执行）
 */
export async function syncAllEnabledRemoteSubscriptions(
  options: { baseUrl?: string } = {}
): Promise<SyncAllResult> {
  const allSubscriptions = await prisma.subscription.findMany({
    select: { id: true, enabled: true, url: true },
    orderBy: { createdAt: 'desc' },
  })

  const targets = allSubscriptions.filter((sub) => sub.enabled && hasSubscriptionUrls(sub.url))
  const skipped = allSubscriptions.length - targets.length

  if (targets.length === 0) {
    return {
      total: 0,
      succeeded: 0,
      failed: 0,
      skipped,
      configsUpdated: 0,
      configsFailed: [],
      results: [],
    }
  }

  const results = await runWithConcurrency(targets, BATCH_SYNC_CONCURRENCY, async (target) => {
    try {
      return await syncSubscriptionById(target.id, {
        trigger: 'manual',
        baseUrl: options.baseUrl,
      })
    } catch (err) {
      console.error('[订阅同步] 批量同步单条异常:', err)
      return {
        ok: false as const,
        id: target.id,
        status: 500,
        error: formatSyncErrorMessage(err),
      }
    }
  })

  let succeeded = 0
  let failed = 0
  let configsUpdated = 0
  const configsFailedSet = new Set<string>()

  for (const res of results) {
    if (res.ok) {
      succeeded += 1
      configsUpdated += res.configsUpdated
      for (const name of res.configsFailed) {
        configsFailedSet.add(name)
      }
    } else {
      failed += 1
    }
  }

  return {
    total: targets.length,
    succeeded,
    failed,
    skipped,
    configsUpdated,
    configsFailed: Array.from(configsFailedSet),
    results,
  }
}
