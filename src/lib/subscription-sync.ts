import { prisma } from './db'
import { regenerateConfigContent, safeParseJsonObject, validateNodeMapping } from './config-build'
import { mappingReferencesGroups } from './node-group-references'
import { getConfigRuleProviders } from './rule-provider-service'

export interface NodeGroupResyncResult {
  affected: number
  failures: string[]
}

/**
 * 上游节点变更后，重算所有整组引用了这些分组的配置 content。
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
