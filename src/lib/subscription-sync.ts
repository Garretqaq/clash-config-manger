import { prisma } from './db'
import { regenerateConfigContent, safeParseJsonObject, validateNodeMapping } from './config-build'
import {
  mappingReferencesGroups,
  mappingReferencesNodes,
  mappingReferencesSubscriptions,
} from './node-group-references'
import { getConfigRuleProviders } from './rule-provider-service'

export interface NodeGroupResyncResult {
  affected: number
  failures: string[]
}

/**
 * 上游节点、分组或订阅变更后，重算所有引用了目标分组、目标订阅或目标节点的配置 content。
 * 单份配置失败只记录，不阻断调用方本身。
 */
export async function regenerateConfigsReferencingTargets(
  targets: { groupIds?: string[]; subscriptionIds?: string[]; nodeIds?: string[] },
  baseUrl?: string
): Promise<NodeGroupResyncResult> {
  const groupIdSet = new Set(targets.groupIds ?? [])
  const subscriptionIdSet = new Set(targets.subscriptionIds ?? [])
  const nodeIdSet = new Set(targets.nodeIds ?? [])
  if (groupIdSet.size === 0 && subscriptionIdSet.size === 0 && nodeIdSet.size === 0) {
    return { affected: 0, failures: [] }
  }

  const configs = await prisma.config.findMany()

  let affected = 0
  const failures: string[] = []

  for (const config of configs) {
    const nodeMapping = validateNodeMapping(safeParseJsonObject(config.nodeMapping, {}))
    if (!nodeMapping) continue
    const hit =
      mappingReferencesGroups(nodeMapping, groupIdSet) ||
      mappingReferencesSubscriptions(nodeMapping, subscriptionIdSet) ||
      mappingReferencesNodes(nodeMapping, nodeIdSet)
    if (!hit) continue

    try {
      const { providers } = await getConfigRuleProviders(config)
      const content = await regenerateConfigContent({ config, providers, baseUrl })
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
 * 上游节点变更后，重算所有整组引用了这些分组的配置 content。
 */
export async function regenerateConfigsReferencingGroups(
  groupIds: string[],
  baseUrl?: string
): Promise<NodeGroupResyncResult> {
  return regenerateConfigsReferencingTargets({ groupIds }, baseUrl)
}
