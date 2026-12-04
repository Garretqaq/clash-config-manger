import type { ProxyChannel as ProxyChannelRow, ProxyGatewayConfig } from '@prisma/client'
import { prisma } from '../db'
import type { ProxyChannel, ProxyGatewaySettings } from '../types'
import { defaultGatewaySettings } from './binary'
import { parseJsonHops, parseJsonStringArray } from './config-builder'

/**
 * 代理网关的数据库读写辅助：网关设置行、通道序列化（含管理端所需密码与 hasPassword 标记）、账号唯一性校验与分组解绑。
 * @author sgz
 * @since 2026-12-04
 */

export const GATEWAY_ROW_ID = 'default'

export async function getGatewayRecord(): Promise<ProxyGatewayConfig | null> {
  return prisma.proxyGatewayConfig.findUnique({ where: { id: GATEWAY_ROW_ID } })
}

export async function getGatewaySettings(): Promise<ProxyGatewaySettings> {
  const defaults = defaultGatewaySettings()
  const row = await getGatewayRecord()
  if (!row) return defaults
  return {
    enabled: row.enabled,
    listenAddress: row.listenAddress || defaults.listenAddress,
    listenPort: row.listenPort || defaults.listenPort,
    protocol: (row.protocol as ProxyGatewaySettings['protocol']) || 'mixed',
  }
}

export function serializeProxyChannel(row: ProxyChannelRow): ProxyChannel {
  return {
    id: row.id,
    name: row.name,
    enabled: row.enabled,
    remark: row.remark,
    sortOrder: row.sortOrder,
    accessMode: row.accessMode === 'standalone' ? 'standalone' : 'gateway',
    username: row.username,
    password: row.password,
    hasPassword: Boolean(row.password),
    listenAddress: row.listenAddress,
    listenPort: typeof row.listenPort === 'number' ? row.listenPort : null,
    protocol: (row.protocol as ProxyChannel['protocol']) || 'mixed',
    nodeIds: parseJsonStringArray(row.nodeIds),
    groupIds: parseJsonStringArray(row.groupIds),
    filter: row.filter,
    excludeFilter: row.excludeFilter,
    blockedNodeIds: parseJsonStringArray(row.blockedNodeIds),
    strategy: (row.strategy as ProxyChannel['strategy']) || 'manual',
    loadBalanceStrategy:
      (row.loadBalanceStrategy as ProxyChannel['loadBalanceStrategy']) || 'round-robin',
    hashKey: row.hashKey,
    activeNodeId: row.activeNodeId,
    chainHops: parseJsonHops(row.chainHops),
    probeUrl: row.probeUrl,
    probeInterval: row.probeInterval,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  }
}

export async function listChannels(): Promise<ProxyChannelRow[]> {
  return prisma.proxyChannel.findMany({
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  })
}

/** 分组删除后清掉通道里的悬空引用（出口分组与跳板分组） */
export async function detachGroupFromChannels(groupId: string): Promise<number> {
  const rows = await prisma.proxyChannel.findMany({
    where: { OR: [{ groupIds: { contains: groupId } }, { chainHops: { contains: groupId } }] },
    select: { id: true, groupIds: true, chainHops: true },
  })
  let changed = 0
  for (const row of rows) {
    const groupIds = parseJsonStringArray(row.groupIds).filter((id) => id !== groupId)
    const hops = parseJsonHops(row.chainHops)
      .map((hop) => {
        if (hop.groupId !== groupId) return hop
        const rest = { ...hop }
        delete rest.groupId
        return rest
      })
      .filter((hop) => hop.nodeId || hop.groupId)
    const nextGroupIds = JSON.stringify(groupIds)
    const nextHops = JSON.stringify(hops)
    if (nextGroupIds === row.groupIds && nextHops === row.chainHops) continue
    await prisma.proxyChannel.update({
      where: { id: row.id },
      data: { groupIds: nextGroupIds, chainHops: nextHops },
    })
    changed += 1
  }
  return changed
}

/** 节点删除后清掉通道里的悬空引用（出口节点、屏蔽节点、活跃节点与跳板节点） */
export async function detachNodesFromChannels(nodeIds: string[]): Promise<number> {
  const idSet = new Set(nodeIds.map((id) => id.trim()).filter(Boolean))
  if (idSet.size === 0) return 0

  const rows = await prisma.proxyChannel.findMany({
    select: {
      id: true,
      nodeIds: true,
      blockedNodeIds: true,
      activeNodeId: true,
      chainHops: true,
    },
  })

  let changed = 0
  for (const row of rows) {
    const nextNodeIds = JSON.stringify(
      parseJsonStringArray(row.nodeIds).filter((id) => !idSet.has(id))
    )
    const nextBlockedIds = JSON.stringify(
      parseJsonStringArray(row.blockedNodeIds).filter((id) => !idSet.has(id))
    )
    const nextActiveNodeId =
      row.activeNodeId && idSet.has(row.activeNodeId) ? null : row.activeNodeId
    const nextHops = JSON.stringify(
      parseJsonHops(row.chainHops)
        .map((hop) => {
          if (!hop.nodeId || !idSet.has(hop.nodeId)) return hop
          const rest = { ...hop }
          delete rest.nodeId
          return rest
        })
        .filter((hop) => hop.nodeId || hop.groupId)
    )

    if (
      nextNodeIds === row.nodeIds &&
      nextBlockedIds === row.blockedNodeIds &&
      nextActiveNodeId === row.activeNodeId &&
      nextHops === row.chainHops
    ) {
      continue
    }

    await prisma.proxyChannel.update({
      where: { id: row.id },
      data: {
        nodeIds: nextNodeIds,
        blockedNodeIds: nextBlockedIds,
        activeNodeId: nextActiveNodeId,
        chainHops: nextHops,
      },
    })
    changed += 1
  }
  return changed
}

export function webPort(): number {
  const raw = Number(process.env.PORT)
  return Number.isInteger(raw) && raw > 0 ? raw : 3000
}

/** 账号全局唯一：网关用户共享同一监听器，重名会串流 */
export async function findUsernameConflict(
  username: string,
  excludeId?: string
): Promise<string | null> {
  if (!username) return null
  const row = await prisma.proxyChannel.findFirst({
    where: { username, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { name: true },
  })
  return row ? `代理账号已被通道「${row.name}」使用` : null
}
