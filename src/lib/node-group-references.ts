import { prisma } from './db'
import {
  isNodeGroupRef,
  isSubscriptionRef,
  safeParseJsonObject,
  validateNodeMapping,
} from './config-build'
import type { NodeMappingItem } from './types'

/** nodeMapping 里是否有整组引用命中给定分组 */
export function mappingReferencesGroups(
  nodeMapping: Record<string, NodeMappingItem[]>,
  groupIds: Set<string>
): boolean {
  if (groupIds.size === 0) return false
  for (const items of Object.values(nodeMapping)) {
    for (const item of items) {
      if (isNodeGroupRef(item) && groupIds.has(item.id)) return true
    }
  }
  return false
}

/** nodeMapping 里是否有代理集引用命中给定订阅 */
export function mappingReferencesSubscriptions(
  nodeMapping: Record<string, NodeMappingItem[]>,
  subscriptionIds: Set<string>
): boolean {
  if (subscriptionIds.size === 0) return false
  for (const items of Object.values(nodeMapping)) {
    for (const item of items) {
      if (isSubscriptionRef(item) && subscriptionIds.has(item.id)) return true
    }
  }
  return false
}

/** nodeMapping 里是否有单节点引用命中给定节点 ID */
export function mappingReferencesNodes(
  nodeMapping: Record<string, NodeMappingItem[]>,
  nodeIds: Set<string>
): boolean {
  if (nodeIds.size === 0) return false
  for (const items of Object.values(nodeMapping)) {
    for (const item of items) {
      if (typeof item === 'string' && nodeIds.has(item)) return true
    }
  }
  return false
}

/**
 * 找出引用了给定分组（整组引用）、订阅（代理集引用）或节点（单选引用）的所有配置名（删除前的预警查询）
 */
export async function findConfigsReferencingTargets(targets: {
  groupIds?: string[]
  subscriptionIds?: string[]
  nodeIds?: string[]
}): Promise<string[]> {
  const groupIdSet = new Set(targets.groupIds ?? [])
  const subscriptionIdSet = new Set(targets.subscriptionIds ?? [])
  const nodeIdSet = new Set(targets.nodeIds ?? [])
  if (groupIdSet.size === 0 && subscriptionIdSet.size === 0 && nodeIdSet.size === 0) return []

  const configs = await prisma.config.findMany({
    select: { name: true, nodeMapping: true },
  })

  return configs
    .filter((config) => {
      const nodeMapping = validateNodeMapping(safeParseJsonObject(config.nodeMapping, {}))
      if (!nodeMapping) return false
      return (
        mappingReferencesGroups(nodeMapping, groupIdSet) ||
        mappingReferencesSubscriptions(nodeMapping, subscriptionIdSet) ||
        mappingReferencesNodes(nodeMapping, nodeIdSet)
      )
    })
    .map((config) => config.name)
}

/**
 * 找出整组引用了给定分组的所有配置名（删除分组/订阅前的预警查询）
 */
export async function findConfigsReferencingGroups(groupIds: string[]): Promise<string[]> {
  return findConfigsReferencingTargets({ groupIds })
}
