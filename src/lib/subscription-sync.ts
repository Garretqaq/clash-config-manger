import { prisma } from './db'
import { isNodeGroupRef, regenerateConfigContent, safeParseJsonObject, validateNodeMapping } from './config-build'
import { getConfigRuleProviders } from './rule-provider-service'
import type { NodeMappingItem } from './types'

export interface NodeGroupResyncResult {
  affected: number
  failures: string[]
}

function mappingReferencesGroups(
  nodeMapping: Record<string, NodeMappingItem[]>,
  groupIds: Set<string>
): boolean {
  for (const items of Object.values(nodeMapping)) {
    for (const item of items) {
      if (typeof item !== 'string' && isNodeGroupRef(item) && groupIds.has(item.id)) {
        return true
      }
    }
  }
  return false
}

/**
 * 上游节点变更后，重算所有「整体引用了这些分组」的配置 content。
 * 单份配置失败只记录，不阻断同步本身。
 */
export async function regenerateConfigsReferencingGroups(
  groupIds: string[]
): Promise<NodeGroupResyncResult> {
  if (groupIds.length === 0) return { affected: 0, failures: [] }

  const groupIdSet = new Set(groupIds)
  const configs = await prisma.config.findMany()

  let affected = 0
  const failures: string[] = []

  for (const config of configs) {
    const nodeMapping = validateNodeMapping(safeParseJsonObject(config.nodeMapping, {}))
    if (!nodeMapping || !mappingReferencesGroups(nodeMapping, groupIdSet)) continue

    try {
      const { providers } = await getConfigRuleProviders(config)
      const content = await regenerateConfigContent({ config, providers })
      await prisma.config.update({
        where: { id: config.id },
        data: { content },
      })
      affected += 1
    } catch (error) {
      console.error(`重生成配置「${config.name}」失败:`, error)
      failures.push(config.name)
    }
  }

  return { affected, failures }
}

/**
 * 统计有多少份配置整体引用了给定分组（删除前的预警查询）
 */
export async function countConfigsReferencingGroups(groupIds: string[]): Promise<string[]> {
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
