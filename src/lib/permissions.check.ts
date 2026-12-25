import assert from 'node:assert'
import {
  DEFAULT_ALL_SCOPES,
  DEFAULT_OWN_SCOPES,
  EMPTY_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
  MODULE_WRITE_DEPENDENCIES,
  PERMISSION_MODULES,
  PERMISSION_PRESETS,
  SCOPED_MODULES,
  applyWriteDependencies,
  canAccessOwnedResource,
  formatPermissionSummary,
  getDefaultLandingPath,
  getEffectivePermissions,
  getEffectiveScopes,
  getRequiredPermissionForPathname,
  getResourceScope,
  hasPermission,
  isOwnScopeOnly,
  isScopedModule,
  maskUrlText,
  normalizePermissionsInput,
  normalizeScopesInput,
  parsePermissions,
  parseScopes,
  serializePermissions,
  serializeScopes,
  shouldMaskSubscriptionUrls,
} from './permissions'

// 1. 模块列表与默认权限常量
assert.deepStrictEqual(
  PERMISSION_MODULES.map((m) => m.key),
  ['nodes', 'subscriptions', 'configs', 'shares', 'templates', 'rule-sets', 'proxy-gateway']
)

for (const mod of PERMISSION_MODULES) {
  assert.strictEqual(EMPTY_PERMISSIONS[mod.key], 'none')
  assert.strictEqual(FULL_ADMIN_PERMISSIONS[mod.key], 'write')
}

// 2. 序列化与反序列化（含异常 JSON 与非法值兜底）
{
  const serialized = serializePermissions({
    ...EMPTY_PERMISSIONS,
    configs: 'write',
    nodes: 'read',
  })
  const parsed = parsePermissions(serialized)
  assert.strictEqual(parsed.configs, 'write')
  assert.strictEqual(parsed.nodes, 'read')
  assert.strictEqual(parsed.shares, 'none')
  assert.strictEqual(parsed['proxy-gateway'], 'none')

  assert.deepStrictEqual(parsePermissions(''), EMPTY_PERMISSIONS)
  assert.deepStrictEqual(parsePermissions('{bad json'), EMPTY_PERMISSIONS)
  assert.deepStrictEqual(parsePermissions('[]'), EMPTY_PERMISSIONS)
  assert.deepStrictEqual(
    parsePermissions(JSON.stringify({ nodes: 'admin', configs: 'write', extra: 'write' })),
    { ...EMPTY_PERMISSIONS, configs: 'write' }
  )
}

// 3. normalizePermissionsInput
{
  const res = normalizePermissionsInput({ nodes: 'read', shares: 'write', 'proxy-gateway': 'invalid' })
  assert.strictEqual(res.nodes, 'read')
  assert.strictEqual(res.shares, 'write')
  assert.strictEqual(res['proxy-gateway'], 'none')
  assert.strictEqual(res.configs, 'none')
  assert.deepStrictEqual(normalizePermissionsInput(null), EMPTY_PERMISSIONS)
}

// 4. getEffectivePermissions & hasPermission
{
  const adminUser = { role: 'admin' as const, permissions: EMPTY_PERMISSIONS }
  assert.deepStrictEqual(getEffectivePermissions('admin', EMPTY_PERMISSIONS), FULL_ADMIN_PERMISSIONS)
  assert.strictEqual(hasPermission(adminUser, 'nodes', 'write'), true)
  assert.strictEqual(hasPermission(adminUser, 'proxy-gateway', 'write'), true)

  const subUser = {
    role: 'user' as const,
    permissions: { ...EMPTY_PERMISSIONS, configs: 'read' as const, shares: 'write' as const },
  }
  assert.strictEqual(hasPermission(subUser, 'configs', 'read'), true)
  assert.strictEqual(hasPermission(subUser, 'configs', 'write'), false)
  assert.strictEqual(hasPermission(subUser, 'shares', 'read'), true)
  assert.strictEqual(hasPermission(subUser, 'shares', 'write'), true)
  assert.strictEqual(hasPermission(subUser, 'nodes', 'read'), false)
  assert.strictEqual(hasPermission(null, 'nodes', 'read'), false)
}

// 5. 跨模块写依赖自动补齐只读
{
  assert.deepStrictEqual(MODULE_WRITE_DEPENDENCIES.configs, [
    'nodes',
    'templates',
    'rule-sets',
  ])
  assert.deepStrictEqual(MODULE_WRITE_DEPENDENCIES['proxy-gateway'], ['nodes'])
  assert.strictEqual(MODULE_WRITE_DEPENDENCIES.subscriptions, undefined)
  assert.strictEqual(MODULE_WRITE_DEPENDENCIES['rule-sets'], undefined)

  const base = { ...EMPTY_PERMISSIONS, templates: 'write' as const }
  const upgraded = applyWriteDependencies(base, 'configs', 'write')
  assert.strictEqual(upgraded.permissions.configs, 'write')
  assert.strictEqual(upgraded.permissions.nodes, 'read')
  assert.strictEqual(upgraded.permissions.subscriptions, 'none')
  assert.strictEqual(upgraded.permissions.templates, 'write') // 已有 write 不降级
  assert.strictEqual(upgraded.permissions['rule-sets'], 'read')
  assert.strictEqual(upgraded.permissions['proxy-gateway'], 'none')
  assert.deepStrictEqual(upgraded.autoUpgraded, ['nodes', 'rule-sets'])

  const gw = applyWriteDependencies(EMPTY_PERMISSIONS, 'proxy-gateway', 'write')
  assert.strictEqual(gw.permissions['proxy-gateway'], 'write')
  assert.strictEqual(gw.permissions.nodes, 'read')
  assert.deepStrictEqual(gw.autoUpgraded, ['nodes'])

  const readOnly = applyWriteDependencies(EMPTY_PERMISSIONS, 'configs', 'read')
  assert.strictEqual(readOnly.permissions.configs, 'read')
  assert.strictEqual(readOnly.permissions.nodes, 'none')
  assert.deepStrictEqual(readOnly.autoUpgraded, [])
}

// 6. 快捷预设
{
  const presetMap = Object.fromEntries(PERMISSION_PRESETS.map((p) => [p.id, p.permissions]))
  assert.strictEqual(presetMap.full_business.nodes, 'write')
  assert.strictEqual(presetMap.full_business['proxy-gateway'], 'write')
  assert.strictEqual(presetMap.configs_and_shares.configs, 'write')
  assert.strictEqual(presetMap.configs_and_shares.shares, 'write')
  assert.strictEqual(presetMap.configs_and_shares.nodes, 'read')
  assert.strictEqual(presetMap.configs_and_shares.subscriptions, 'none')
  assert.strictEqual(presetMap.configs_and_shares['proxy-gateway'], 'none')
  assert.strictEqual(presetMap.proxy_gateway_read['proxy-gateway'], 'read')
  assert.strictEqual(presetMap.proxy_gateway_read.nodes, 'none')
  assert.strictEqual(presetMap.readonly_all.nodes, 'read')
  assert.strictEqual(presetMap.readonly_all['proxy-gateway'], 'read')
}

// 7. 默认落地页与路径权限解析
{
  assert.strictEqual(getDefaultLandingPath(null), '/settings')
  assert.strictEqual(
    getDefaultLandingPath({ role: 'admin', permissions: EMPTY_PERMISSIONS }),
    '/nodes'
  )
  assert.strictEqual(
    getDefaultLandingPath({
      role: 'user',
      permissions: { ...EMPTY_PERMISSIONS, 'proxy-gateway': 'read' },
    }),
    '/proxy-gateway'
  )
  assert.strictEqual(
    getDefaultLandingPath({
      role: 'user',
      permissions: { ...EMPTY_PERMISSIONS, configs: 'read' },
    }),
    '/generated-configs'
  )
  assert.strictEqual(
    getDefaultLandingPath({ role: 'user', permissions: EMPTY_PERMISSIONS }),
    '/settings'
  )

  assert.deepStrictEqual(getRequiredPermissionForPathname('/nodes'), { module: 'nodes', level: 'read' })
  assert.deepStrictEqual(getRequiredPermissionForPathname('/subscriptions'), {
    module: 'subscriptions',
    level: 'read',
  })
  assert.deepStrictEqual(getRequiredPermissionForPathname('/generated-configs'), {
    module: 'configs',
    level: 'read',
  })
  assert.deepStrictEqual(getRequiredPermissionForPathname('/configs'), {
    module: 'configs',
    level: 'write',
  })
  assert.deepStrictEqual(getRequiredPermissionForPathname('/configs/edit/abc123'), {
    module: 'configs',
    level: 'write',
  })
  assert.deepStrictEqual(getRequiredPermissionForPathname('/shares'), {
    module: 'shares',
    level: 'read',
  })
  assert.deepStrictEqual(getRequiredPermissionForPathname('/templates'), {
    module: 'templates',
    level: 'read',
  })
  assert.deepStrictEqual(getRequiredPermissionForPathname('/rule-sets'), {
    module: 'rule-sets',
    level: 'read',
  })
  assert.deepStrictEqual(getRequiredPermissionForPathname('/proxy-gateway'), {
    module: 'proxy-gateway',
    level: 'read',
  })
  assert.strictEqual(getRequiredPermissionForPathname('/settings'), null)
  assert.strictEqual(getRequiredPermissionForPathname('/unknown'), null)
}

// 8. 数据范围（scopes）与归属访问判定
{
  assert.deepStrictEqual(SCOPED_MODULES, ['configs', 'shares'])
  assert.strictEqual(isScopedModule('configs'), true)
  assert.strictEqual(isScopedModule('shares'), true)
  assert.strictEqual(isScopedModule('nodes'), false)

  assert.deepStrictEqual(DEFAULT_ALL_SCOPES, { configs: 'all', shares: 'all' })
  assert.deepStrictEqual(DEFAULT_OWN_SCOPES, { configs: 'own', shares: 'own' })

  // 存量空 JSON / 非法 JSON 默认回落为 all（兼容已有账号）
  assert.deepStrictEqual(parseScopes(''), DEFAULT_ALL_SCOPES)
  assert.deepStrictEqual(parseScopes('{}'), DEFAULT_ALL_SCOPES)
  assert.deepStrictEqual(parseScopes('{bad'), DEFAULT_ALL_SCOPES)
  assert.deepStrictEqual(
    parseScopes(serializeScopes({ configs: 'own', shares: 'all' })),
    { configs: 'own', shares: 'all' }
  )
  assert.deepStrictEqual(
    normalizeScopesInput({ configs: 'own', shares: 'invalid', nodes: 'own' }, 'all'),
    { configs: 'own', shares: 'all' }
  )
  assert.deepStrictEqual(normalizeScopesInput(undefined, 'own'), DEFAULT_OWN_SCOPES)
  assert.deepStrictEqual(
    normalizeScopesInput({ configs: 'all' }, 'own'),
    { configs: 'all', shares: 'own' }
  )

  // 管理员恒为 all
  assert.deepStrictEqual(getEffectiveScopes('admin', DEFAULT_OWN_SCOPES), DEFAULT_ALL_SCOPES)
  const admin = { id: 'admin1', role: 'admin' as const, scopes: DEFAULT_OWN_SCOPES }
  assert.strictEqual(getResourceScope(admin, 'configs'), 'all')
  assert.strictEqual(isOwnScopeOnly(admin, 'configs'), false)
  assert.strictEqual(canAccessOwnedResource(admin, 'configs', 'other'), true)
  assert.strictEqual(canAccessOwnedResource(admin, 'configs', null), true)

  // 子账号 own 范围仅能访问自己的记录（null/undefined/他人均拒绝）
  const ownUser = { id: 'u1', role: 'user' as const, scopes: { configs: 'own' as const, shares: 'all' as const } }
  assert.strictEqual(isOwnScopeOnly(ownUser, 'configs'), true)
  assert.strictEqual(isOwnScopeOnly(ownUser, 'shares'), false)
  assert.strictEqual(canAccessOwnedResource(ownUser, 'configs', 'u1'), true)
  assert.strictEqual(canAccessOwnedResource(ownUser, 'configs', 'u2'), false)
  assert.strictEqual(canAccessOwnedResource(ownUser, 'configs', 'u2', ['u1', 'u3']), true)
  assert.strictEqual(canAccessOwnedResource(ownUser, 'configs', 'u2', ['u3']), false)
  assert.strictEqual(canAccessOwnedResource(ownUser, 'configs', null, ['u1']), true)
  assert.strictEqual(canAccessOwnedResource(ownUser, 'configs', null), false)
  assert.strictEqual(canAccessOwnedResource(ownUser, 'configs', undefined), false)
  assert.strictEqual(canAccessOwnedResource(ownUser, 'shares', 'u2'), true)
  assert.strictEqual(canAccessOwnedResource(null, 'configs', 'u1'), false)

  // 预设同步包含 scopes
  const presetById = Object.fromEntries(PERMISSION_PRESETS.map((p) => [p.id, p]))
  assert.deepStrictEqual(presetById.full_business.scopes, DEFAULT_ALL_SCOPES)
  assert.deepStrictEqual(presetById.configs_and_shares.scopes, DEFAULT_OWN_SCOPES)
  assert.deepStrictEqual(presetById.readonly_all.scopes, DEFAULT_ALL_SCOPES)

  // 权限概要展示 own 范围提示
  assert.strictEqual(
    formatPermissionSummary(
      'user',
      { ...EMPTY_PERMISSIONS, configs: 'write', shares: 'write' },
      { configs: 'own', shares: 'own' }
    ),
    '2 项可管理（配置/分享仅自己）'
  )
  assert.strictEqual(
    formatPermissionSummary(
      'user',
      { ...EMPTY_PERMISSIONS, configs: 'write', shares: 'write' },
      { configs: 'own', shares: 'all' }
    ),
    '2 项可管理（配置仅自己）'
  )
  assert.strictEqual(
    formatPermissionSummary(
      'user',
      { ...EMPTY_PERMISSIONS, configs: 'write', shares: 'write' },
      DEFAULT_ALL_SCOPES
    ),
    '2 项可管理'
  )
  assert.strictEqual(
    formatPermissionSummary(
      'user',
      { ...EMPTY_PERMISSIONS, configs: 'write', shares: 'write' },
      DEFAULT_OWN_SCOPES,
      true
    ),
    '2 项可管理（配置/分享仅自己，脱敏链接）'
  )
}

// 9. 脱敏机场链接判定与 URL 掩码
{
  assert.strictEqual(
    shouldMaskSubscriptionUrls({
      role: 'admin',
      maskSubscriptionUrl: true,
      permissions: EMPTY_PERMISSIONS,
    }),
    false
  )
  assert.strictEqual(
    shouldMaskSubscriptionUrls({
      role: 'user',
      maskSubscriptionUrl: false,
      permissions: { ...EMPTY_PERMISSIONS, subscriptions: 'none', configs: 'write' },
    }),
    true
  )
  assert.strictEqual(
    shouldMaskSubscriptionUrls({
      role: 'user',
      maskSubscriptionUrl: true,
      permissions: { ...EMPTY_PERMISSIONS, subscriptions: 'read' },
    }),
    true
  )
  assert.strictEqual(
    shouldMaskSubscriptionUrls({
      role: 'user',
      maskSubscriptionUrl: false,
      permissions: { ...EMPTY_PERMISSIONS, subscriptions: 'read' },
    }),
    false
  )
  assert.strictEqual(maskUrlText(''), '')
  const masked = maskUrlText('https://airport.example.com/api/v1/client/subscribe?token=secret123')
  assert.ok(masked.startsWith('https://'))
  assert.ok(!masked.includes('secret123'))
  assert.ok(!masked.includes('subscribe'))
  assert.strictEqual(maskUrlText('not-a-url'), '••••')
}

console.log('permissions.check.ts 全部通过')
