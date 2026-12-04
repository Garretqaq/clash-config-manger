import assert from 'node:assert'
import {
  buildProxyRuntimeConfig,
  exitGroupTag,
  exitNodeTag,
  hopGroupTag,
  hopNodeTag,
  parseJsonHops,
  parseJsonStringArray,
  type RuntimeChannel,
  type RuntimeNode,
} from './config-builder'
import {
  CHANNEL_USERNAME_REGEX,
  findPortConflicts,
  validateGatewaySettingsInput,
  validateProxyChannelInput,
} from './validator'
import type { ProxyGatewaySettings } from '../types'

const node = (id: string, name: string, type = 'ss'): RuntimeNode => ({
  id,
  name,
  type,
  server: '1.1.1.1',
  port: 443,
  config: { cipher: 'aes-128-gcm', password: 'x' },
})

const nodes = [
  node('n1', '香港 01'),
  node('n2', '香港 02'),
  node('n3', '日本 01'),
  node('n4', '美国 01'),
]

const baseChannel: RuntimeChannel = {
  id: 'c1',
  name: 'Shared',
  enabled: true,
  accessMode: 'gateway',
  username: 'hk',
  password: 'pw',
  listenAddress: '0.0.0.0',
  listenPort: null,
  protocol: 'mixed',
  strategy: 'manual',
  loadBalanceStrategy: 'round-robin',
  hashKey: '',
  nodeIds: ['n1', 'n2'],
  groupIds: [],
  filter: '',
  excludeFilter: '',
  blockedNodeIds: [],
  chainHops: [],
  probeUrl: 'https://www.gstatic.com/generate_204',
  probeInterval: 300,
  activeNodeId: 'n2',
}

const gateway: ProxyGatewaySettings = {
  enabled: true,
  listenAddress: '0.0.0.0',
  listenPort: 10808,
  protocol: 'mixed',
}

// ---------- 共享网关：多账号 + IN-USER + manual select ----------
{
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [baseChannel],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 'secret',
  })
  assert.deepStrictEqual(result.errors, [])
  assert.strictEqual(result.channels.length, 1)

  const config = result.config as Record<string, unknown>
  const listeners = config.listeners as Array<Record<string, unknown>>
  assert.strictEqual(listeners.length, 1)
  assert.strictEqual(listeners[0].name, 'gateway')
  assert.strictEqual(listeners[0].type, 'mixed')
  assert.strictEqual(listeners[0].port, 10808)
  assert.deepStrictEqual(listeners[0].users, [{ username: 'hk', password: 'pw' }])

  const rules = config.rules as string[]
  assert.deepStrictEqual(rules, [`IN-USER,hk,${exitGroupTag('c1')}`, 'MATCH,REJECT'])

  const groups = config['proxy-groups'] as Array<Record<string, unknown>>
  assert.deepStrictEqual(groups[0], {
    name: exitGroupTag('c1'),
    proxies: [exitNodeTag('c1', 'n1'), exitNodeTag('c1', 'n2')],
    type: 'select',
  })

  const proxies = config.proxies as Array<Record<string, unknown>>
  assert.strictEqual(proxies.length, 2)
  assert.strictEqual(proxies[0].name, exitNodeTag('c1', 'n1'))
  assert.strictEqual(proxies[0].type, 'ss')
  assert.strictEqual(proxies[0]['dialer-proxy'], undefined)

  assert.strictEqual(result.channels[0].activeTag, exitNodeTag('c1', 'n2'))
}

// ---------- 独立端口：socks5 映射为 socks，proxy 直连策略组 ----------
{
  const standalone: RuntimeChannel = {
    ...baseChannel,
    id: 'c2',
    accessMode: 'standalone',
    username: '',
    password: '',
    listenAddress: '127.0.0.1',
    listenPort: 18080,
    protocol: 'socks5',
  }
  const result = buildProxyRuntimeConfig({
    gateway: { ...gateway, enabled: false },
    channels: [standalone],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.deepStrictEqual(result.errors, [])
  const listeners = (result.config as Record<string, unknown>).listeners as Array<
    Record<string, unknown>
  >
  assert.strictEqual(listeners.length, 1)
  assert.strictEqual(listeners[0].type, 'socks')
  assert.strictEqual(listeners[0].proxy, exitGroupTag('c2'))
  assert.strictEqual(listeners[0].port, 18080)
  assert.strictEqual(listeners[0].udp, true)
  assert.strictEqual(listeners[0].users, undefined)
  assert.deepStrictEqual((result.config as Record<string, unknown>).rules, ['MATCH,REJECT'])
}

// ---------- 分组展开 + 正则 + 拉黑 + 去重 ----------
{
  const channel: RuntimeChannel = {
    ...baseChannel,
    nodeIds: ['n4'],
    groupIds: ['g1'],
    filter: '香港|美国',
    excludeFilter: '02',
    blockedNodeIds: ['n1'],
  }
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [channel],
    nodes,
    groups: [{ id: 'g1', name: 'HK', nodeIds: ['n1', 'n2', 'n3'] }],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.deepStrictEqual(result.errors, [])
  // n4 美国 01 命中；n1 拉黑；n2 被排除；n3 日本不命中
  assert.deepStrictEqual(
    result.channels[0].nodes.map((item) => item.nodeId),
    ['n4']
  )
}

// 同节点既显式又来自分组时按首次出现去重
{
  const channel: RuntimeChannel = { ...baseChannel, nodeIds: ['n2'], groupIds: ['g1'] }
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [channel],
    nodes,
    groups: [{ id: 'g1', name: 'HK', nodeIds: ['n1', 'n2'] }],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.deepStrictEqual(
    result.channels[0].nodes.map((item) => item.nodeId),
    ['n2', 'n1']
  )
}

// ---------- 前置跳板链：逐跳 dialer-proxy ----------
{
  const channel: RuntimeChannel = {
    ...baseChannel,
    id: 'c3',
    chainHops: [{ nodeId: 'n3' }, { groupId: 'g1', filter: '香港' }],
  }
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [channel],
    nodes,
    groups: [{ id: 'g1', name: 'HK', nodeIds: ['n1', 'n2'] }],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.deepStrictEqual(result.errors, [])
  const config = result.config as Record<string, unknown>
  const proxies = config.proxies as Array<Record<string, unknown>>
  const hop0 = hopNodeTag('c3', 0, 'n3')
  const hop1a = hopNodeTag('c3', 1, 'n1')
  const hop1b = hopNodeTag('c3', 1, 'n2')
  const exit1 = exitNodeTag('c3', 'n1')

  const byName = new Map(proxies.map((p) => [p.name, p]))
  assert.strictEqual(byName.get(hop0)?.['dialer-proxy'], undefined)
  assert.strictEqual(byName.get(hop1a)?.['dialer-proxy'], hopGroupTag('c3', 0))
  assert.strictEqual(byName.get(hop1b)?.['dialer-proxy'], hopGroupTag('c3', 0))
  assert.strictEqual(byName.get(exit1)?.['dialer-proxy'], hopGroupTag('c3', 1))

  const groups = config['proxy-groups'] as Array<Record<string, unknown>>
  const groupNames = groups.map((g) => g.name)
  assert.ok(groupNames.includes(hopGroupTag('c3', 0)))
  assert.ok(groupNames.includes(hopGroupTag('c3', 1)))
  assert.ok(groupNames.includes(exitGroupTag('c3')))
}

// 跳点无可用节点：整条通道跳过
{
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, chainHops: [{ nodeId: 'missing' }] }],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.strictEqual(result.channels.length, 0)
  assert.strictEqual(result.errors.length, 1)
  assert.match(result.errors[0].error, /跳板链/)
}

// ---------- 策略映射 ----------
for (const [strategy, expectedType] of [
  ['failover', 'fallback'],
  ['least-latency', 'url-test'],
  ['load-balance', 'load-balance'],
] as const) {
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, strategy, loadBalanceStrategy: 'consistent-hashing', hashKey: 'in-user' }],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  const group = (result.config['proxy-groups'] as Array<Record<string, unknown>>)[0]
  assert.strictEqual(group.type, expectedType)
  assert.strictEqual(group.url, baseChannel.probeUrl)
  if (strategy === 'load-balance') {
    assert.strictEqual(group.strategy, 'consistent-hashing')
    assert.deepStrictEqual(group['hash-key'], ['in-user'])
  }
}

// 没有节点：跳过且报错
{
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, nodeIds: [], groupIds: [] }],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.strictEqual(result.channels.length, 0)
  assert.match(result.errors[0].error, /没有可用节点/)
}

// 网关缺密码：跳过
{
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, password: '' }],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.strictEqual(result.channels.length, 0)
  assert.match(result.errors[0].error, /账号或密码/)
}

// ---------- JSON 字段解析 ----------
assert.deepStrictEqual(parseJsonStringArray('["a","b",3]'), ['a', 'b'])
assert.deepStrictEqual(parseJsonStringArray('bad'), [])
assert.deepStrictEqual(parseJsonHops('[{"nodeId":"n1"},{"groupId":"g1","filter":"HK"}]'), [
  { nodeId: 'n1' },
  { groupId: 'g1', filter: 'HK' },
])
assert.deepStrictEqual(parseJsonHops('null'), [])

// ---------- 校验器 ----------
assert.ok(CHANNEL_USERNAME_REGEX.test('hk-01.a_b'))
assert.ok(!CHANNEL_USERNAME_REGEX.test('hk,01'))
assert.ok(!CHANNEL_USERNAME_REGEX.test('香港'))

const validInput = {
  name: 'HK',
  accessMode: 'gateway',
  username: 'hk',
  password: 'pw',
  strategy: 'manual',
  nodeIds: ['n1'],
}
const validated = validateProxyChannelInput(validInput, { requirePassword: true })
assert.ok(validated.ok)
if (validated.ok) {
  assert.strictEqual(validated.value.probeInterval, 300)
  assert.strictEqual(validated.value.protocol, 'mixed')
  assert.deepStrictEqual(validated.value.nodeIds, ['n1'])
}

const badRegex = validateProxyChannelInput({ ...validInput, filter: '[' }, { requirePassword: true })
assert.ok(!badRegex.ok)

const badUsername = validateProxyChannelInput(
  { ...validInput, username: 'a,b' },
  { requirePassword: true }
)
assert.ok(!badUsername.ok)

const noPassword = validateProxyChannelInput(
  { ...validInput, password: '' },
  { requirePassword: true }
)
assert.ok(!noPassword.ok)

const noPort = validateProxyChannelInput(
  { ...validInput, accessMode: 'standalone' },
  { requirePassword: true }
)
assert.ok(!noPort.ok)

const goodStandalone = validateProxyChannelInput(
  { ...validInput, accessMode: 'standalone', username: '', password: '', listenPort: 18080 },
  { requirePassword: false }
)
assert.ok(goodStandalone.ok)
if (goodStandalone.ok) assert.strictEqual(goodStandalone.value.listenPort, 18080)

const badGateway = validateGatewaySettingsInput({
  enabled: true,
  listenAddress: '0.0.0.0',
  listenPort: 70000,
  protocol: 'mixed',
})
assert.ok(!badGateway.ok)
const goodGateway = validateGatewaySettingsInput({
  enabled: true,
  listenAddress: '0.0.0.0',
  listenPort: 10808,
  protocol: 'mixed',
})
assert.ok(goodGateway.ok)

const conflicts = findPortConflicts(
  { listenPort: 10808, enabled: true },
  [
    { name: 'A', enabled: true, listenPort: 10809, accessMode: 'standalone' },
    { name: 'B', enabled: true, listenPort: 10809, accessMode: 'standalone' },
    { name: 'C', enabled: true, listenPort: 3000, accessMode: 'standalone' },
    { name: 'D', enabled: false, listenPort: 10808, accessMode: 'standalone' },
  ],
  3000
)
assert.strictEqual(conflicts.length, 2)

console.log('proxy-runtime config-builder.check passed')
