export type PermissionModule =
  | 'nodes'
  | 'subscriptions'
  | 'configs'
  | 'shares'
  | 'templates'
  | 'rule-sets'
  | 'proxy-gateway'

export type ScopedModule = 'configs' | 'shares'

export type ResourceScope = 'all' | 'own'

export type ModuleScopes = Record<ScopedModule, ResourceScope>

export type PermissionLevel = 'none' | 'read' | 'write'

export type UserRole = 'admin' | 'user'

export type ModulePermissions = Record<PermissionModule, PermissionLevel>

export interface PermissionModuleMeta {
  key: PermissionModule
  label: string
  description: string
  href: string
}

export interface PermissionPreset {
  id: string
  label: string
  description: string
  permissions: ModulePermissions
  scopes: ModuleScopes
  maskSubscriptionUrl: boolean
}

export interface PermissionRequirement {
  module: PermissionModule
  level: 'read' | 'write'
}

export const PERMISSION_MODULES: readonly PermissionModuleMeta[] = [
  {
    key: 'nodes',
    label: '节点管理',
    description: '查看与维护代理节点、分组及连通性测试',
    href: '/nodes',
  },
  {
    key: 'subscriptions',
    label: '订阅管理',
    description: '查看与维护机场订阅、拉取代理及同步任务',
    href: '/subscriptions',
  },
  {
    key: 'configs',
    label: '配置管理',
    description: '查看、下载与生成/编辑 Clash 配置',
    href: '/generated-configs',
  },
  {
    key: 'shares',
    label: '分享管理',
    description: '查看、创建、编辑与删除配置分享链接',
    href: '/shares',
  },
  {
    key: 'templates',
    label: '模板管理',
    description: '查看与维护配置生成使用的 YAML 模板',
    href: '/templates',
  },
  {
    key: 'rule-sets',
    label: '规则集管理',
    description: '查看与维护规则集库、托管规则集与规则片段',
    href: '/rule-sets',
  },
  {
    key: 'proxy-gateway',
    label: '代理网关',
    description: '查看通道凭据与监控，管理网关启停及代理通道',
    href: '/proxy-gateway',
  },
] as const

const MODULE_KEY_SET = new Set<string>(PERMISSION_MODULES.map((m) => m.key))

export const SCOPED_MODULES: readonly ScopedModule[] = ['configs', 'shares'] as const

export const DEFAULT_ALL_SCOPES: ModuleScopes = {
  configs: 'all',
  shares: 'all',
}

export const DEFAULT_OWN_SCOPES: ModuleScopes = {
  configs: 'own',
  shares: 'own',
}

export const EMPTY_PERMISSIONS: ModulePermissions = {
  nodes: 'none',
  subscriptions: 'none',
  configs: 'none',
  shares: 'none',
  templates: 'none',
  'rule-sets': 'none',
  'proxy-gateway': 'none',
}

export const FULL_ADMIN_PERMISSIONS: ModulePermissions = {
  nodes: 'write',
  subscriptions: 'write',
  configs: 'write',
  shares: 'write',
  templates: 'write',
  'rule-sets': 'write',
  'proxy-gateway': 'write',
}

/**
 * 写权限依赖的上游只读模块。
 * 注意：不自动为 subscriptions / rule-sets 补齐 proxy-gateway:read，
 * 避免意外暴露代理通道凭据，改由表单提示由管理员决定。
 */
export const MODULE_WRITE_DEPENDENCIES: Partial<Record<PermissionModule, readonly PermissionModule[]>> = {
  configs: ['nodes', 'templates', 'rule-sets'],
  'proxy-gateway': ['nodes'],
}

export const PERMISSION_PRESETS: readonly PermissionPreset[] = [
  {
    id: 'full_business',
    label: '全业务可管理',
    description: '全部 7 个业务模块均可管理（配置与分享为全部范围），不含系统设置与账号管理',
    permissions: { ...FULL_ADMIN_PERMISSIONS },
    scopes: { ...DEFAULT_ALL_SCOPES },
    maskSubscriptionUrl: false,
  },
  {
    id: 'configs_and_shares',
    label: '配置与分享',
    description: '仅管理自己的配置与分享，隐藏订阅菜单并脱敏机场链接',
    permissions: {
      nodes: 'read',
      subscriptions: 'none',
      configs: 'write',
      shares: 'write',
      templates: 'read',
      'rule-sets': 'read',
      'proxy-gateway': 'none',
    },
    scopes: { ...DEFAULT_OWN_SCOPES },
    maskSubscriptionUrl: true,
  },
  {
    id: 'proxy_gateway_read',
    label: '仅用代理网关',
    description: '仅可查看代理网关运行状态与复制通道连接凭据',
    permissions: {
      ...EMPTY_PERMISSIONS,
      'proxy-gateway': 'read',
    },
    scopes: { ...DEFAULT_OWN_SCOPES },
    maskSubscriptionUrl: true,
  },
  {
    id: 'readonly_all',
    label: '全站只读',
    description: '可查看全部业务模块，不能修改或触发探测/同步/启停',
    permissions: {
      nodes: 'read',
      subscriptions: 'read',
      configs: 'read',
      shares: 'read',
      templates: 'read',
      'rule-sets': 'read',
      'proxy-gateway': 'read',
    },
    scopes: { ...DEFAULT_ALL_SCOPES },
    maskSubscriptionUrl: false,
  },
]

function isValidLevel(value: unknown): value is PermissionLevel {
  return value === 'none' || value === 'read' || value === 'write'
}

function isValidScope(value: unknown): value is ResourceScope {
  return value === 'all' || value === 'own'
}

export function isScopedModule(mod: PermissionModule): mod is ScopedModule {
  return mod === 'configs' || mod === 'shares'
}

export function normalizeScopesInput(
  raw: unknown,
  fallback: ResourceScope = 'all'
): ModuleScopes {
  const result: ModuleScopes = {
    configs: fallback,
    shares: fallback,
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return result
  }
  const record = raw as Record<string, unknown>
  for (const mod of SCOPED_MODULES) {
    if (isValidScope(record[mod])) {
      result[mod] = record[mod]
    }
  }
  return result
}

export function parseScopes(raw: string | null | undefined): ModuleScopes {
  if (!raw || typeof raw !== 'string') {
    return { ...DEFAULT_ALL_SCOPES }
  }
  try {
    // 存量未设置 scopes 的账号默认回落为 all，避免升级后既有子账号突然看不到原数据
    return normalizeScopesInput(JSON.parse(raw), 'all')
  } catch {
    return { ...DEFAULT_ALL_SCOPES }
  }
}

export function serializeScopes(scopes: ModuleScopes): string {
  return JSON.stringify(normalizeScopesInput(scopes, 'all'))
}

export function getEffectiveScopes(
  role: UserRole,
  scopes: ModuleScopes | null | undefined
): ModuleScopes {
  if (role === 'admin') {
    return { ...DEFAULT_ALL_SCOPES }
  }
  return normalizeScopesInput(scopes, 'all')
}

export function getResourceScope(
  user: { role: UserRole; scopes?: ModuleScopes | null } | null | undefined,
  mod: ScopedModule
): ResourceScope {
  if (!user || user.role === 'admin') return 'all'
  const val = user.scopes?.[mod]
  return isValidScope(val) ? val : 'all'
}

export function isOwnScopeOnly(
  user: { role: UserRole; scopes?: ModuleScopes | null } | null | undefined,
  mod: ScopedModule
): boolean {
  return Boolean(user && user.role !== 'admin' && getResourceScope(user, mod) === 'own')
}

export function canAccessOwnedResource(
  user: { id: string; role: UserRole; scopes?: ModuleScopes | null } | null | undefined,
  mod: ScopedModule,
  ownerId: string | null | undefined,
  sharedUserIds?: readonly string[] | null
): boolean {
  if (!user) return false
  if (user.role === 'admin') return true
  if (getResourceScope(user, mod) === 'all') return true
  if (Boolean(ownerId) && ownerId === user.id) return true
  if (Array.isArray(sharedUserIds) && sharedUserIds.includes(user.id)) return true
  return false
}

export function getModuleLabel(mod: PermissionModule): string {
  return PERMISSION_MODULES.find((item) => item.key === mod)?.label ?? mod
}

export function normalizePermissionsInput(raw: unknown): ModulePermissions {
  const result: ModulePermissions = { ...EMPTY_PERMISSIONS }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return result
  }

  const record = raw as Record<string, unknown>
  for (const key of Object.keys(record)) {
    if (!MODULE_KEY_SET.has(key)) continue
    const value = record[key]
    if (isValidLevel(value)) {
      result[key as PermissionModule] = value
    }
  }
  return result
}

export function parsePermissions(raw: string | null | undefined): ModulePermissions {
  if (!raw || typeof raw !== 'string') {
    return { ...EMPTY_PERMISSIONS }
  }
  try {
    return normalizePermissionsInput(JSON.parse(raw))
  } catch {
    return { ...EMPTY_PERMISSIONS }
  }
}

export function serializePermissions(permissions: ModulePermissions): string {
  return JSON.stringify(normalizePermissionsInput(permissions))
}

export function getEffectivePermissions(
  role: UserRole,
  permissions: ModulePermissions | null | undefined
): ModulePermissions {
  if (role === 'admin') {
    return { ...FULL_ADMIN_PERMISSIONS }
  }
  return normalizePermissionsInput(permissions)
}

export function hasPermission(
  user: { role: UserRole; permissions: ModulePermissions } | null | undefined,
  mod: PermissionModule,
  required: 'read' | 'write'
): boolean {
  if (!user) return false
  if (user.role === 'admin') return true
  const level = user.permissions?.[mod] ?? 'none'
  if (required === 'read') {
    return level === 'read' || level === 'write'
  }
  return level === 'write'
}

export function applyWriteDependencies(
  current: ModulePermissions,
  mod: PermissionModule,
  nextLevel: PermissionLevel
): { permissions: ModulePermissions; autoUpgraded: PermissionModule[] } {
  const permissions: ModulePermissions = {
    ...normalizePermissionsInput(current),
    [mod]: nextLevel,
  }
  const autoUpgraded: PermissionModule[] = []

  if (nextLevel === 'write') {
    const deps = MODULE_WRITE_DEPENDENCIES[mod] ?? []
    for (const dep of deps) {
      if (permissions[dep] === 'none') {
        permissions[dep] = 'read'
        autoUpgraded.push(dep)
      }
    }
  }

  return { permissions, autoUpgraded }
}

export function getDefaultLandingPath(
  user: { role: UserRole; permissions: ModulePermissions } | null | undefined
): string {
  if (!user) return '/settings'
  if (user.role === 'admin') return '/nodes'
  for (const mod of PERMISSION_MODULES) {
    if (hasPermission(user, mod.key, 'read')) {
      return mod.href
    }
  }
  return '/settings'
}

export function getRequiredPermissionForPathname(pathname: string): PermissionRequirement | null {
  const normalized = pathname.split('?')[0].split('#')[0]
  if (normalized === '/nodes' || normalized.startsWith('/nodes/')) {
    return { module: 'nodes', level: 'read' }
  }
  if (normalized === '/subscriptions' || normalized.startsWith('/subscriptions/')) {
    return { module: 'subscriptions', level: 'read' }
  }
  if (normalized === '/generated-configs' || normalized.startsWith('/generated-configs/')) {
    return { module: 'configs', level: 'read' }
  }
  if (normalized === '/configs' || normalized.startsWith('/configs/')) {
    return { module: 'configs', level: 'write' }
  }
  if (normalized === '/shares' || normalized.startsWith('/shares/')) {
    return { module: 'shares', level: 'read' }
  }
  if (normalized === '/templates' || normalized.startsWith('/templates/')) {
    return { module: 'templates', level: 'read' }
  }
  if (normalized === '/rule-sets' || normalized.startsWith('/rule-sets/')) {
    return { module: 'rule-sets', level: 'read' }
  }
  if (normalized === '/proxy-gateway' || normalized.startsWith('/proxy-gateway/')) {
    return { module: 'proxy-gateway', level: 'read' }
  }
  return null
}

export function shouldMaskSubscriptionUrls(
  user:
    | {
        role: UserRole
        maskSubscriptionUrl?: boolean
        permissions?: ModulePermissions | null
      }
    | null
    | undefined
): boolean {
  if (!user) return true
  if (user.role === 'admin') return false
  if (user.maskSubscriptionUrl === true) return true
  if (user.permissions && user.permissions.subscriptions === 'none') return true
  return false
}

export function maskUrlText(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (!trimmed) return ''
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname
    let maskedHost = '***'
    if (host.includes('.')) {
      const parts = host.split('.')
      const tld = parts.pop() ?? ''
      const label = parts.join('.')
      const maskedLabel =
        label.length <= 2 ? `${label[0] ?? '*'}***` : `${label[0]}***${label[label.length - 1]}`
      maskedHost = `${maskedLabel}.${tld}`
    } else if (host.length > 0) {
      maskedHost = `${host[0]}***`
    }
    return `${parsed.protocol}//${maskedHost}/••••`
  } catch {
    return '••••'
  }
}

export function formatPermissionSummary(
  role: UserRole,
  permissions: ModulePermissions,
  scopes?: ModuleScopes | null,
  maskSubscriptionUrl?: boolean
): string {
  if (role === 'admin') return '全部权限（唯一管理员）'
  const writeCount = PERMISSION_MODULES.filter((m) => permissions[m.key] === 'write').length
  const readCount = PERMISSION_MODULES.filter((m) => permissions[m.key] === 'read').length
  if (writeCount === 0 && readCount === 0) return '仅系统设置（无业务权限）'
  const parts: string[] = []
  if (writeCount > 0) parts.push(`${writeCount} 项可管理`)
  if (readCount > 0) parts.push(`${readCount} 项只读`)

  const notes: string[] = []
  const ownLabels: string[] = []
  if (permissions.configs !== 'none' && scopes?.configs === 'own') {
    ownLabels.push('配置')
  }
  if (permissions.shares !== 'none' && scopes?.shares === 'own') {
    ownLabels.push('分享')
  }
  if (ownLabels.length > 0) {
    notes.push(`${ownLabels.join('/')}仅自己`)
  }
  if (
    maskSubscriptionUrl &&
    (permissions.configs !== 'none' || permissions.subscriptions !== 'none')
  ) {
    notes.push('脱敏链接')
  }
  const base = parts.join(' · ')
  return notes.length > 0 ? `${base}（${notes.join('，')}）` : base
}
