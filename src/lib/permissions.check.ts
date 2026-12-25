import assert from 'node:assert'
import {
  EMPTY_PERMISSIONS,
  FULL_ADMIN_PERMISSIONS,
  MODULE_WRITE_DEPENDENCIES,
  PERMISSION_MODULES,
  PERMISSION_PRESETS,
  applyWriteDependencies,
  getDefaultLandingPath,
  getEffectivePermissions,
  getRequiredPermissionForPathname,
  hasPermission,
  normalizePermissionsInput,
  parsePermissions,
  serializePermissions,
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
    'subscriptions',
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
  assert.strictEqual(upgraded.permissions.subscriptions, 'read')
  assert.strictEqual(upgraded.permissions.templates, 'write') // 已有 write 不降级
  assert.strictEqual(upgraded.permissions['rule-sets'], 'read')
  assert.strictEqual(upgraded.permissions['proxy-gateway'], 'none')
  assert.deepStrictEqual(upgraded.autoUpgraded, ['nodes', 'subscriptions', 'rule-sets'])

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

console.log('permissions.check.ts 全部通过')
