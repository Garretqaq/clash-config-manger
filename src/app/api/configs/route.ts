import { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@prisma/client'
import { nanoid } from 'nanoid'
import { prisma } from '@/lib/db'
import { requireAuth } from '@/lib/auth'
import { getTrustedBaseUrl } from '@/lib/base-url'
import {
  canAccessOwnedResource,
  isOwnScopeOnly,
  parsePermissions,
  shouldMaskSubscriptionUrls,
} from '@/lib/permissions'
import { sanitizeProxyProvidersInYaml } from '@/lib/clash-proxy-providers'
import {
  parseRuleProvidersMap,
  serializeRuleProviders,
  type RuleProviderItem,
} from '@/lib/clash-rule-providers'
import {
  adoptConfigRuleProviders,
  adoptInlineRuleProviders,
  adoptRuleProviderItems,
  parseProviderIds,
  parseUniqueProviderIds,
  resolveRuleProviders,
  toRuleProviderItem,
} from '@/lib/rule-provider-service'
import {
  buildConfigContent,
  isPlainObject,
  safeParseJsonObject,
  validateNodeMapping,
} from '@/lib/config-build'
import type { NodeMappingItem } from '@/lib/types'

// Mark as dynamic route
export const dynamic = "force-dynamic";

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

const CONFIG_OWNER_INCLUDE = {
  owner: {
    select: { username: true },
  },
  sharedWith: {
    select: {
      userId: true,
      user: { select: { id: true, username: true } },
    },
    orderBy: { createdAt: 'asc' as const },
  },
} as const

function getSharedUserIds(
  sharedWith?: { userId: string }[] | null
): string[] {
  return Array.isArray(sharedWith) ? sharedWith.map((item) => item.userId) : []
}

function formatConfigResponse(config: {
  id: string
  name: string
  templateId: string
  nodeMapping: string | Record<string, unknown>
  ruleProviderIds?: unknown
  content: string
  ownerId?: string | null
  owner?: { username: string } | null
  sharedWith?: { userId: string; user: { id: string; username: string } }[] | null
  createdAt: Date
  updatedAt: Date
}) {
  const { owner, sharedWith, ...rest } = config
  return {
    ...rest,
    ownerId: config.ownerId ?? null,
    ownerName: owner?.username ?? null,
    sharedUsers: Array.isArray(sharedWith)
      ? sharedWith.map((item) => ({ id: item.user.id, username: item.user.username }))
      : [],
    nodeMapping: safeParseJsonObject(config.nodeMapping, {}),
    ruleProviderIds: parseProviderIds(config.ruleProviderIds),
  }
}

type ProviderResolution =
  | { ok: true; ids: string[]; items: RuleProviderItem[] }
  | { ok: false; error: string }

/**
 * 校验并解析调用方提交的规则集引用 ID（去重保序，缺失即报错）
 */
async function resolveProviderIds(raw: unknown): Promise<ProviderResolution> {
  const parsed = parseUniqueProviderIds(raw)
  if (!parsed.ok) {
    return { ok: false, error: `ruleProviderIds ${parsed.error}` }
  }
  const ids = parsed.ids
  if (ids.length === 0) return { ok: true, ids: [], items: [] }

  const rows = await resolveRuleProviders(ids)
  if (rows.length !== ids.length) {
    return { ok: false, error: 'ruleProviderIds 包含不存在的规则集' }
  }
  return { ok: true, ids, items: rows.map(toRuleProviderItem) }
}

/**
 * 把「有序库条目」转成生成器需要的 rule-providers 映射
 */
function toProvidersMap(
  items: RuleProviderItem[] | undefined,
  baseUrl?: string
): Record<string, object> | undefined {
  if (!items) return undefined
  return serializeRuleProviders(items, baseUrl ? { baseUrl } : undefined)
}

async function sanitizeConfigsForUser<T extends { content: string }>(
  configs: T[],
  user: Parameters<typeof shouldMaskSubscriptionUrls>[0],
  baseUrl: string
): Promise<T[]> {
  if (!shouldMaskSubscriptionUrls(user)) return configs
  if (!configs.some((c) => c.content.includes('proxy-providers'))) return configs

  const subscriptionsRaw = await prisma.subscription.findMany({
    select: { id: true, name: true, url: true, providerToken: true },
  })
  const subscriptions = await Promise.all(
    subscriptionsRaw.map(async (sub) => {
      if (sub.providerToken?.trim()) return sub
      const token = nanoid(32)
      await prisma.subscription.update({
        where: { id: sub.id },
        data: { providerToken: token },
      })
      return { ...sub, providerToken: token }
    })
  )

  return configs.map((config) => ({
    ...config,
    content: sanitizeProxyProvidersInYaml(config.content, subscriptions, baseUrl),
  }))
}

// GET /api/configs - 获取所有配置或单个配置
export async function GET(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'configs', level: 'read' })
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')
    const baseUrl = getTrustedBaseUrl(request)

    if (id) {
      const config = await prisma.config.findUnique({
        where: { id },
        include: CONFIG_OWNER_INCLUDE,
      })

      if (!config) {
        return NextResponse.json({ error: '配置不存在' }, { status: 404 })
      }

      if (
        !canAccessOwnedResource(
          auth.user,
          'configs',
          config.ownerId,
          getSharedUserIds(config.sharedWith)
        )
      ) {
        return NextResponse.json({ error: '无权访问他人的配置' }, { status: 403 })
      }

      // 懒迁移：旧配置的内联规则集收养进库，并返回实时定义供编辑器使用
      const resolved = await adoptConfigRuleProviders(config)
      const [sanitized] = await sanitizeConfigsForUser(
        [formatConfigResponse(config)],
        auth.user,
        baseUrl
      )

      return NextResponse.json({
        ...sanitized,
        ruleProviderIds: resolved.ids,
        ruleProviders: resolved.providers,
      })
    }

    const ownerFilter = searchParams.get('ownerId')?.trim()
    const where: Prisma.ConfigWhereInput = isOwnScopeOnly(auth.user, 'configs')
      ? {
          OR: [
            { ownerId: auth.user.id },
            { sharedWith: { some: { userId: auth.user.id } } },
          ],
        }
      : ownerFilter
        ? { ownerId: ownerFilter }
        : {}

    const configs = await prisma.config.findMany({
      where,
      include: CONFIG_OWNER_INCLUDE,
      orderBy: {
        createdAt: 'desc',
      },
    })

    const sanitizedList = await sanitizeConfigsForUser(
      configs.map(formatConfigResponse),
      auth.user,
      baseUrl
    )
    return NextResponse.json(sanitizedList)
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
  const auth = await requireAuth(request, { module: 'configs', level: 'write' })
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

      const duplicatedResult = await prisma.$transaction(async (tx) => {
        const original = await tx.config.findUnique({
          where: { id: duplicateFromId },
          include: { sharedWith: { select: { userId: true } } },
        })
        if (!original) return { status: 'not_found' as const }
        if (
          !canAccessOwnedResource(
            auth.user,
            'configs',
            original.ownerId,
            getSharedUserIds(original.sharedWith)
          )
        ) {
          return { status: 'forbidden' as const }
        }

        const newName = await generateDuplicateName(tx, original.name)
        const created = await tx.config.create({
          data: {
            name: newName,
            templateId: original.templateId,
            nodeMapping: original.nodeMapping,
            ruleProviderIds: original.ruleProviderIds,
            content: original.content,
            ownerId: auth.user.id,
          },
          include: CONFIG_OWNER_INCLUDE,
        })
        return { status: 'ok' as const, config: created }
      })

      if (duplicatedResult.status === 'not_found') {
        return NextResponse.json({ error: '配置不存在' }, { status: 404 })
      }
      if (duplicatedResult.status === 'forbidden') {
        return NextResponse.json({ error: '无权复制他人的配置' }, { status: 403 })
      }

      return NextResponse.json(formatConfigResponse(duplicatedResult.config), { status: 201 })
    }

    const {
      name,
      templateId,
      nodeMapping,
      groupMeta,
      rules,
      ruleProviders,
      ruleProviderIds,
      dns,
      general,
    } = body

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

    const baseUrl = getTrustedBaseUrl(request)

    // 规则集引用优先；旧客户端显式提交内联定义时收养进库；都未提供时收养模板中的内联定义
    let nextProviderIds: string[] = []
    let providersMap: Record<string, object> | undefined = undefined

    if (ruleProviderIds !== undefined) {
      const resolved = await resolveProviderIds(ruleProviderIds)
      if (!resolved.ok) {
        return NextResponse.json({ error: resolved.error }, { status: 400 })
      }
      nextProviderIds = resolved.ids
      providersMap = toProvidersMap(resolved.items, baseUrl)
    } else if (ruleProviders !== undefined) {
      if (!isPlainObject(ruleProviders)) {
        return NextResponse.json({ error: 'ruleProviders 必须是对象' }, { status: 400 })
      }
      const adopted = await adoptRuleProviderItems(
        parseRuleProvidersMap(ruleProviders as Record<string, unknown>)
      )
      nextProviderIds = adopted.ids
      providersMap = serializeRuleProviders(adopted.providers, { baseUrl })
    } else {
      const adopted = await adoptInlineRuleProviders(template.content)
      nextProviderIds = adopted.ids
      providersMap =
        adopted.providers.length > 0
          ? serializeRuleProviders(adopted.providers, { baseUrl })
          : undefined
    }

    const buildResult = await buildConfigContent({
      skeletonContent: template.content,
      nodeMapping: validNodeMapping,
      groupMeta,
      baseUrl,
      forceRelay: shouldMaskSubscriptionUrls(auth.user),
      rules,
      ruleProviders: providersMap,
      dns,
      general,
    })
    if (!buildResult.ok) {
      return NextResponse.json({ error: buildResult.error }, { status: buildResult.status })
    }

    const config = await prisma.config.create({
      data: {
        name: name.trim(),
        templateId: template.id,
        nodeMapping: JSON.stringify(validNodeMapping),
        ruleProviderIds: JSON.stringify(nextProviderIds),
        content: buildResult.content,
        ownerId: auth.user.id,
      },
      include: CONFIG_OWNER_INCLUDE,
    })

    return NextResponse.json(formatConfigResponse(config), { status: 201 })
  } catch (error) {
    console.error('生成配置失败:', error)
    return NextResponse.json({ error: '生成配置失败' }, { status: 500 })
  }
}

// PUT /api/configs - 更新配置
export async function PUT(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'configs', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const body = parsedBody.data
    const {
      id,
      name,
      templateId,
      nodeMapping,
      groupMeta,
      rules,
      ruleProviders,
      ruleProviderIds,
      dns,
      general,
    } = body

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
      include: {
        sharedWith: { select: { userId: true } },
        owner: { select: { role: true, maskSubscriptionUrl: true, permissions: true } },
      },
    })

    if (!existingConfig) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 })
    }

    if (
      !canAccessOwnedResource(
        auth.user,
        'configs',
        existingConfig.ownerId,
        getSharedUserIds(existingConfig.sharedWith)
      )
    ) {
      return NextResponse.json({ error: '无权修改他人的配置' }, { status: 403 })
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

    const baseUrl = getTrustedBaseUrl(request)

    // 规则集引用：显式提交的引用 > 旧客户端提交的内联定义 > 沿用已保存的引用 > 收养骨架中的内联定义
    let nextProviderIds = parseProviderIds(existingConfig.ruleProviderIds)
    let providersMap: Record<string, object> | undefined = undefined

    if (ruleProviderIds !== undefined) {
      const resolved = await resolveProviderIds(ruleProviderIds)
      if (!resolved.ok) {
        return NextResponse.json({ error: resolved.error }, { status: 400 })
      }
      nextProviderIds = resolved.ids
      providersMap = toProvidersMap(resolved.items, baseUrl)
    } else if (ruleProviders !== undefined) {
      if (!isPlainObject(ruleProviders)) {
        return NextResponse.json({ error: 'ruleProviders 必须是对象' }, { status: 400 })
      }
      const adopted = await adoptRuleProviderItems(
        parseRuleProvidersMap(ruleProviders as Record<string, unknown>)
      )
      nextProviderIds = adopted.ids
      providersMap = serializeRuleProviders(adopted.providers, { baseUrl })
    } else if (nextProviderIds.length > 0) {
      const rows = await resolveRuleProviders(nextProviderIds)
      if (rows.length > 0) {
        nextProviderIds = rows.map((row) => row.id)
        providersMap = serializeRuleProviders(rows.map(toRuleProviderItem), { baseUrl })
      } else {
        // 引用的规则集已全部删除：回退为收养 content 中的内联定义
        const adopted = await adoptInlineRuleProviders(skeletonContent)
        nextProviderIds = adopted.ids
        providersMap =
          adopted.providers.length > 0
            ? serializeRuleProviders(adopted.providers, { baseUrl })
            : undefined
      }
    } else {
      const adopted = await adoptInlineRuleProviders(skeletonContent)
      nextProviderIds = adopted.ids
      providersMap =
        adopted.providers.length > 0
          ? serializeRuleProviders(adopted.providers, { baseUrl })
          : undefined
    }

    const ownerNeedsMask = existingConfig.owner
      ? shouldMaskSubscriptionUrls({
          role: existingConfig.owner.role === 'admin' ? 'admin' : 'user',
          maskSubscriptionUrl: existingConfig.owner.maskSubscriptionUrl,
          permissions: parsePermissions(existingConfig.owner.permissions),
        })
      : false

    const buildResult = await buildConfigContent({
      skeletonContent,
      nodeMapping: validNodeMapping,
      groupMeta,
      baseUrl,
      forceRelay: shouldMaskSubscriptionUrls(auth.user) || ownerNeedsMask,
      rules,
      ruleProviders: providersMap,
      dns,
      general,
    })
    if (!buildResult.ok) {
      return NextResponse.json({ error: buildResult.error }, { status: buildResult.status })
    }

    const nextName = typeof name === 'string' ? name.trim() : existingConfig.name

    const config = await prisma.$transaction(async (tx) => {
      const updated = await tx.config.update({
        where: { id: existingConfig.id },
        data: {
          name: nextName,
          templateId: nextTemplateId,
          nodeMapping: JSON.stringify(validNodeMapping),
          ruleProviderIds: JSON.stringify(nextProviderIds),
          content: buildResult.content,
        },
        include: CONFIG_OWNER_INCLUDE,
      })

      if (nextName !== existingConfig.name) {
        await tx.shareLink.updateMany({
          where: { configId: updated.id, isDynamic: true },
          data: { configName: nextName },
        })
      }

      return updated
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

// PATCH /api/configs - 轻量重命名配置（不重建 YAML，并同步动态分享名称）
export async function PATCH(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'configs', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const parsedBody = await parseJsonBody(request)
    if (!parsedBody.ok) {
      return NextResponse.json({ error: '请求体 JSON 格式无效' }, { status: 400 })
    }
    const { id, name } = parsedBody.data

    if (typeof id !== 'string' || !id.trim()) {
      return NextResponse.json({ error: '缺少配置 ID' }, { status: 400 })
    }
    if (typeof name !== 'string' || !name.trim()) {
      return NextResponse.json({ error: '配置名称不能为空' }, { status: 400 })
    }

    const trimmedId = id.trim()
    const trimmedName = name.trim()

    const existing = await prisma.config.findUnique({
      where: { id: trimmedId },
      include: CONFIG_OWNER_INCLUDE,
    })
    if (!existing) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 })
    }

    if (
      !canAccessOwnedResource(
        auth.user,
        'configs',
        existing.ownerId,
        getSharedUserIds(existing.sharedWith)
      )
    ) {
      return NextResponse.json({ error: '无权修改他人的配置' }, { status: 403 })
    }

    if (existing.name === trimmedName) {
      return NextResponse.json(formatConfigResponse(existing))
    }

    const updated = await prisma.$transaction(async (tx) => {
      const next = await tx.config.update({
        where: { id: existing.id },
        data: { name: trimmedName },
        include: CONFIG_OWNER_INCLUDE,
      })
      await tx.shareLink.updateMany({
        where: { configId: next.id, isDynamic: true },
        data: { configName: trimmedName },
      })
      return next
    })

    return NextResponse.json(formatConfigResponse(updated))
  } catch (error) {
    if (isPrismaErrorCode(error, 'P2025')) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 })
    }
    console.error('重命名配置失败:', error)
    return NextResponse.json({ error: '重命名配置失败' }, { status: 500 })
  }
}

// DELETE /api/configs - 删除配置
export async function DELETE(request: NextRequest) {
  const auth = await requireAuth(request, { module: 'configs', level: 'write' })
  if ("response" in auth) return auth.response

  try {
    const { searchParams } = new URL(request.url)
    const id = searchParams.get('id')?.trim()

    if (!id) {
      return NextResponse.json({ error: '缺少配置 ID' }, { status: 400 })
    }

    const target = await prisma.config.findUnique({
      where: { id },
      select: {
        id: true,
        ownerId: true,
        sharedWith: { select: { userId: true } },
      },
    })
    if (!target) {
      return NextResponse.json({ error: '配置不存在' }, { status: 404 })
    }
    if (
      !canAccessOwnedResource(
        auth.user,
        'configs',
        target.ownerId,
        getSharedUserIds(target.sharedWith)
      )
    ) {
      return NextResponse.json({ error: '无权删除他人的配置' }, { status: 403 })
    }

    await prisma.config.delete({
      where: { id: target.id },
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
