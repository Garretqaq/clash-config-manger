import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { ClashGenerator } from '@/lib/clash-generator'
import { NO_VALUE_TYPES, parseRules, parseRulesList } from '@/lib/clash-rules'
import {
  parseRuleProviders,
  parseRuleProvidersMap,
  validateRuleProviders,
} from '@/lib/clash-rule-providers'
import { validateDns, type DnsConfig } from '@/lib/clash-dns'
import type { NodeMappingItem } from '@/lib/types'

// Mark as dynamic route
export const dynamic = "force-dynamic";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function safeParseJsonObject(
  raw: unknown,
  fallback: Record<string, unknown> = {}
): Record<string, unknown> {
  if (isPlainObject(raw)) return raw
  if (typeof raw !== 'string' || !raw.trim()) return fallback
  try {
    const parsed = JSON.parse(raw)
    return isPlainObject(parsed) ? parsed : fallback
  } catch {
    return fallback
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

function formatConfigResponse(config: {
  id: string
  name: string
  templateId: string
  nodeMapping: string | Record<string, unknown>
  content: string
  createdAt: Date
  updatedAt: Date
}) {
  return {
    ...config,
    nodeMapping: safeParseJsonObject(config.nodeMapping, {}),
  }
}

function validateNodeMapping(
  raw: unknown
): Record<string, NodeMappingItem[]> | null {
  if (!isPlainObject(raw)) return null
  const result: Record<string, NodeMappingItem[]> = {}

  for (const [groupName, items] of Object.entries(raw)) {
    if (!groupName.trim() || !Array.isArray(items)) return null
    const cleanItems: NodeMappingItem[] = []
    for (const item of items) {
      if (typeof item === 'string') {
        if (!item.trim()) return null
        cleanItems.push(item)
      } else if (
        isPlainObject(item) &&
        item.type === 'group' &&
        typeof item.name === 'string' &&
        item.name.trim() !== ''
      ) {
        cleanItems.push({ type: 'group', name: item.name })
      } else {
        return null
      }
    }
    result[groupName] = cleanItems
  }

  return result
}

/**
 * DFS 检测分组引用是否存在环路（DAG 校验）
 */
function detectGroupCycle(
  nodeMapping: Record<string, NodeMappingItem[]>
): string[] | null {
  const groupNames = new Set(Object.keys(nodeMapping))
  // 0 = 未访问, 1 = 访问中, 2 = 已完成
  const state = new Map<string, number>()

  const dfs = (group: string, path: string[]): string[] | null => {
    state.set(group, 1)
    const items = nodeMapping[group] ?? []
    for (const item of items) {
      if (typeof item === 'object' && item.type === 'group') {
        const target = item.name
        if (!groupNames.has(target)) continue
        const targetState = state.get(target) ?? 0
        if (targetState === 1) {
          return [...path, target]
        }
        if (targetState === 0) {
          const cycle = dfs(target, [...path, target])
          if (cycle) return cycle
        }
      }
    }
    state.set(group, 2)
    return null
  }

  for (const group of Object.keys(nodeMapping)) {
    if ((state.get(group) ?? 0) === 0) {
      const cycle = dfs(group, [group])
      if (cycle) return cycle
    }
  }
  return null
}

/**
 * 公共配置生成与校验辅助函数（供 POST 与 PUT 共用）
 */
async function buildAndValidateConfigContent(params: {
  skeletonContent: string
  nodeMapping: Record<string, NodeMappingItem[]>
  rules?: unknown
  ruleProviders?: unknown
  dns?: unknown
}): Promise<
  | { ok: true; content: string }
  | { ok: false; status: number; error: string }
> {
  const { skeletonContent, nodeMapping, rules, ruleProviders, dns } = params

  const cycle = detectGroupCycle(nodeMapping)
  if (cycle) {
    return {
      ok: false,
      status: 400,
      error: `分组引用存在循环: ${cycle.join(' -> ')}`,
    }
  }

  let validatedRules: string[] | undefined
  if (rules !== undefined) {
    if (!Array.isArray(rules) || !rules.every((r) => typeof r === 'string')) {
      return { ok: false, status: 400, error: 'rules 必须是字符串数组' }
    }
    validatedRules = rules
  }

  let validatedRuleProviders: Record<string, object> | undefined
  if (ruleProviders !== undefined) {
    if (!isPlainObject(ruleProviders)) {
      return { ok: false, status: 400, error: 'ruleProviders 必须是对象' }
    }
    for (const value of Object.values(ruleProviders)) {
      if (!isPlainObject(value)) {
        return { ok: false, status: 400, error: 'ruleProviders 每一项必须是对象' }
      }
    }
    validatedRuleProviders = ruleProviders as Record<string, object>
  }

  let validatedDns: Record<string, unknown> | undefined
  if (dns !== undefined) {
    if (!isPlainObject(dns)) {
      return { ok: false, status: 400, error: 'dns 必须是对象' }
    }
    const dnsResult = validateDns(dns as DnsConfig)
    if (!dnsResult.ok) {
      return { ok: false, status: 400, error: dnsResult.errors[0] }
    }
    validatedDns = dns
  }

  // 当传入了 rules 或 ruleProviders 时，联合校验规则完整性、provider 合法性及 RULE-SET 引用一致性
  if (validatedRules !== undefined || validatedRuleProviders !== undefined) {
    const effectiveRuleItems =
      validatedRules !== undefined
        ? parseRulesList(validatedRules)
        : parseRules(skeletonContent)

    if (validatedRules !== undefined) {
      for (let i = 0; i < effectiveRuleItems.length; i++) {
        const r = effectiveRuleItems[i]
        if (!r.type || !r.target) {
          return {
            ok: false,
            status: 400,
            error: `第 ${i + 1} 条规则缺少类型或目标`,
          }
        }
        if (!NO_VALUE_TYPES.has(r.type) && !r.value) {
          return {
            ok: false,
            status: 400,
            error: `第 ${i + 1} 条规则缺少值`,
          }
        }
      }
    }

    const effectiveProviders =
      validatedRuleProviders !== undefined
        ? parseRuleProvidersMap(validatedRuleProviders)
        : parseRuleProviders(skeletonContent)

    const rpResult = validateRuleProviders(effectiveRuleItems, effectiveProviders)
    if (!rpResult.ok) {
      return { ok: false, status: 400, error: rpResult.errors[0] }
    }
  }

  // 去重所有被选中的节点 ID 并用 Map 做 O(1) 查找
  const allNodeIds = Array.from(
    new Set(
      Object.values(nodeMapping)
        .flat()
        .filter((item): item is string => typeof item === 'string')
    )
  )

  const nodes =
    allNodeIds.length > 0
      ? await prisma.proxyNode.findMany({
          where: { id: { in: allNodeIds } },
        })
      : []

  const nodeMap = new Map(nodes.map((node) => [node.id, node]))

  const proxies = ClashGenerator.generateProxies(
    nodes.map((node) => ({
      name: node.name,
      type: node.type,
      server: node.server,
      port: node.port,
      config: safeParseJsonObject(node.config, {}),
    }))
  )

  const nodeNameMapping: Record<string, string[]> = {}
  for (const [groupName, items] of Object.entries(nodeMapping)) {
    nodeNameMapping[groupName] = items
      .map((item) => {
        if (typeof item === 'string') {
          return nodeMap.get(item)?.name
        }
        return item.name
      })
      .filter((name): name is string => Boolean(name))
  }

  try {
    const content = ClashGenerator.generate({
      template: skeletonContent,
      proxies,
      nodeMapping: nodeNameMapping,
      removeUnusedGroups: true,
      rules: validatedRules,
      ruleProviders: validatedRuleProviders,
      dns: validatedDns,
    })
    return { ok: true, content }
  } catch (error) {
    return {
      ok: false,
      status: 400,
      error: error instanceof Error ? error.message : '生成配置失败',
    }
  }
}

// GET /api/configs - 获取所有配置或单个配置
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')

    if (id) {
      const config = await prisma.config.findUnique({
        where: { id },
      })

      if (!config) {
        return NextResponse.json({ error: '配置不存在' }, { status: 404 })
      }

      return NextResponse.json(formatConfigResponse(config))
    }

    const configs = await prisma.config.findMany({
      orderBy: {
        createdAt: 'desc',
      },
    })

    return NextResponse.json(configs.map(formatConfigResponse))
  } catch (error) {
    console.error('获取配置失败:', error)
    return NextResponse.json({ error: '获取配置失败' }, { status: 500 })
  }
}

// 生成"副本"名称：剥离已有的 " 副本"/" 副本 N" 后缀得到基础名，
// 再在同基础名的副本中找最大序号并 +1
async function generateDuplicateName(
  tx: Prisma.TransactionClient,
  originalName: string
): Promise<string> {
  const baseName = originalName.replace(/\s副本(\s\d+)?$/, '')

  const existing = await tx.config.findMany({
    where: {
      name: {
        startsWith: `${baseName} 副本`,
      },
    },
    select: { name: true },
  })

  const suffixPattern = new RegExp(
    `^${baseName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} 副本(?: (\\d+))?$`
  )
  let maxN = 0
  for (const { name: existingName } of existing) {
    const match = existingName.match(suffixPattern)
    if (match) {
      maxN = Math.max(maxN, match[1] ? parseInt(match[1], 10) : 1)
    }
  }

  return maxN === 0 ? `${baseName} 副本` : `${baseName} 副本 ${maxN + 1}`
}

// POST /api/configs - 生成配置，或复制已有配置（body 携带 duplicateFromId）
export async function POST(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const body = parsedBody.data

    // 复制已有配置：直接克隆存储字段，不重新走模板生成逻辑
    if (body.duplicateFromId !== undefined) {
      if (typeof body.duplicateFromId !== 'string' || !body.duplicateFromId.trim()) {
        return NextResponse.json({ error: '无效的源配置 ID' }, { status: 400 })
      }
      const duplicateFromId = body.duplicateFromId.trim()

      const duplicated = await prisma.$transaction(async (tx) => {
        const original = await tx.config.findUnique({
          where: { id: duplicateFromId },
        })
        if (!original) return null

        const newName = await generateDuplicateName(tx, original.name)
        return tx.config.create({
          data: {
            name: newName,
            templateId: original.templateId,
            nodeMapping: original.nodeMapping,
            content: original.content,
          },
        })
      })

      if (!duplicated) {
        return NextResponse.json({ error: '配置不存在' }, { status: 404 })
      }

      return NextResponse.json(formatConfigResponse(duplicated), { status: 201 })
    }

    const { name, templateId, nodeMapping, rules, ruleProviders, dns } = body

    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: '配置名称不能为空' }, { status: 400 })
    }
    if (typeof templateId !== 'string' || !templateId.trim()) {
      return NextResponse.json({ error: '缺少模板 ID' }, { status: 400 })
    }

    const validNodeMapping = validateNodeMapping(nodeMapping)
    if (!validNodeMapping) {
      return NextResponse.json({ error: 'nodeMapping 参数格式无效' }, { status: 400 })
    }

    const template = await prisma.template.findUnique({
      where: { id: templateId.trim() },
    })

    if (!template) {
      return NextResponse.json({ error: '模板不存在' }, { status: 404 })
    }

    const buildResult = await buildAndValidateConfigContent({
      skeletonContent: template.content,
      nodeMapping: validNodeMapping,
      rules,
      ruleProviders,
      dns,
    })
    if (!buildResult.ok) {
      return NextResponse.json({ error: buildResult.error }, { status: buildResult.status })
    }

    const config = await prisma.config.create({
      data: {
        name: name.trim(),
        templateId: template.id,
        nodeMapping: JSON.stringify(validNodeMapping),
        content: buildResult.content,
      },
    })

    return NextResponse.json(formatConfigResponse(config), { status: 201 })
  } catch (error) {
    console.error('生成配置失败:', error)
    return NextResponse.json({ error: '生成配置失败' }, { status: 500 })
  }
}

// PUT /api/configs - 更新配置
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const body = parsedBody.data
    const { id, name, templateId, nodeMapping, rules, ruleProviders, dns } = body

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少配置 ID' }, { status: 400 })
    }

    if (name !== undefined && (typeof name !== 'string' || !name.trim())) {
      return NextResponse.json({ error: '配置名称不能为空' }, { status: 400 })
    }
    if (templateId !== undefined && typeof templateId !== 'string') {
      return NextResponse.json({ error: '模板 ID 格式无效' }, { status: 400 })
    }

    const existingConfig = await prisma.config.findUnique({
      where: { id: id.trim() },
    })

    if (!existingConfig) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 })
    }

    let validNodeMapping: Record<string, NodeMappingItem[]> | null
    if (nodeMapping !== undefined) {
      validNodeMapping = validateNodeMapping(nodeMapping)
    } else {
      validNodeMapping = validateNodeMapping(
        safeParseJsonObject(existingConfig.nodeMapping, {})
      )
    }
    if (!validNodeMapping) {
      return NextResponse.json({ error: 'nodeMapping 参数格式无效' }, { status: 400 })
    }

    // 遵循配置分叉/透传不变量：未显式切换 templateId 时，以 existingConfig.content 为生成骨架
    const requestedTemplateId = typeof templateId === 'string' ? templateId.trim() : ''
    const isSwitchingTemplate =
      requestedTemplateId !== '' && requestedTemplateId !== existingConfig.templateId

    let skeletonContent = existingConfig.content
    let nextTemplateId = existingConfig.templateId

    if (isSwitchingTemplate) {
      const template = await prisma.template.findUnique({
        where: { id: requestedTemplateId },
      })
      if (!template) {
        return NextResponse.json({ error: '模板不存在' }, { status: 404 })
      }
      skeletonContent = template.content
      nextTemplateId = template.id
    }

    const buildResult = await buildAndValidateConfigContent({
      skeletonContent,
      nodeMapping: validNodeMapping,
      rules,
      ruleProviders,
      dns,
    })
    if (!buildResult.ok) {
      return NextResponse.json({ error: buildResult.error }, { status: buildResult.status })
    }

    const config = await prisma.config.update({
      where: { id: existingConfig.id },
      data: {
        name: typeof name === 'string' ? name.trim() : existingConfig.name,
        templateId: nextTemplateId,
        nodeMapping: JSON.stringify(validNodeMapping),
        content: buildResult.content,
      },
    })

    return NextResponse.json(formatConfigResponse(config))
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 })
    }
    console.error('更新配置失败:', error)
    return NextResponse.json({ error: '更新配置失败' }, { status: 500 })
  }
}

// DELETE /api/configs - 删除配置
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request)
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()

    if (!id) {
      return NextResponse.json({ error: '缺少配置 ID' }, { status: 400 })
    }

    await prisma.config.delete({
      where: { id },
    })

    return NextResponse.json({ success: true })
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 })
    }
    console.error('删除配置失败:', error)
    return NextResponse.json({ error: '删除配置失败' }, { status: 500 })
  }
}
