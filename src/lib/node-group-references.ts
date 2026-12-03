import { prisma } from './db'
import { isNodeGroupRef, safeParseJsonObject, validateNodeMapping } from './config-build'
import type { NodeMappingItem } from './types'

/** nodeMapping 里是否有整组引用命中给定分组 */
export function mappingReferencesGroups(
  nodeMapping: Record<string, NodeMappingItem[]>,
  groupIds: Set<string>
): boolean {
  for (const items of Object.values(nodeMapping)) {
    for (const item of items) {
      if (isNodeGroupRef(item) && groupIds.has(item.id)) return true
    }
  }
  return false
}

/**
 * 找出整组引用了给定分组的所有配置名（删除分组/订阅前的预警查询）
 */
export async function findConfigsReferencingGroups(groupIds: string[]): Promise<string[]> {
  if (groupIds.length === 0) return []

  const groupIdSet = new Set(groupIds)
  const configs = await prisma.config.findMany({
    select: { name: true, nodeMapping: true },
  })

  return configs
    .filter((config) => {
      const nodeMapping = validateNodeMapping(safeParseJsonObject(config.nodeMapping, {}))
      return nodeMapping ? mappingReferencesGroups(nodeMapping, groupIdSet) : false
    })
    .map((config) => config.name)
}
