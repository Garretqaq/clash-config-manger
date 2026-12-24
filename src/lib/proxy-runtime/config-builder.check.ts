import assert from 'node:assert'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { deflateRawSync, gzipSync } from 'node:zlib'
import {
  buildProxyRuntimeConfig,
  channelMatchKey,
  connectionMatchKey,
  exitGroupTag,
  exitNodeTag,
  hopGroupTag,
  hopNodeTag,
  internalFetchNodeTag,
  internalFetchUsername,
  parseJsonHops,
  parseJsonStringArray,
  parseNodeConfig,
  type RuntimeChannel,
  type RuntimeNode,
} from './config-builder'
import { compareMihomoVersions, extractBinaryFromArchive, selectReleaseAsset } from './binary'
import {
  parseProcStatusVmRss,
  parsePsRssOutput,
  parseWindowsTasklistRss,
  readProcessRssBytes,
} from './process-memory'
import { TrafficTracker } from './traffic'
import { requestViaTunnel } from './probe'
import {
  CHANNEL_USERNAME_REGEX,
  findPortConflicts,
  validateGatewaySettingsInput,
  validateProxyChannelInput,
} from './validator'
import { PROXY_DIRECT_NODE_ID, type ProxyGatewaySettings } from '../types'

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

// ---------- 本机直连出口：direct 出站、可单独使用、不受正则与跳板链影响 ----------
{
  const onlyDirect = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, nodeIds: [PROXY_DIRECT_NODE_ID], activeNodeId: PROXY_DIRECT_NODE_ID }],
    nodes: [],
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.deepStrictEqual(onlyDirect.errors, [])
  const directTag = exitNodeTag('c1', PROXY_DIRECT_NODE_ID)
  assert.deepStrictEqual((onlyDirect.config.proxies as unknown[])[0], {
    name: directTag,
    type: 'direct',
    udp: true,
  })
  assert.strictEqual(onlyDirect.channels[0].activeTag, directTag)
  assert.strictEqual(onlyDirect.channels[0].nodes[0].nodeName, '本机直连')

  const mixed = buildProxyRuntimeConfig({
    gateway,
    channels: [
      {
        ...baseChannel,
        strategy: 'failover',
        nodeIds: ['n1', PROXY_DIRECT_NODE_ID],
        filter: '日本',
        chainHops: [{ nodeId: 'n4' }],
      },
    ],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.deepStrictEqual(mixed.errors, [])
  const groups = mixed.config['proxy-groups'] as Array<Record<string, unknown>>
  const exit = groups.find((group) => group.name === exitGroupTag('c1'))!
  // n1 被正则「日本」筛掉，直连不受影响
  assert.deepStrictEqual(exit.proxies, [directTag])
  const directEntry = (mixed.config.proxies as Array<Record<string, unknown>>).find(
    (item) => item.name === directTag
  )!
  assert.strictEqual(directEntry['dialer-proxy'], undefined)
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

// 跳点无可用节点（含第 2 跳断裂）：整条通道跳过且不向全局 proxies / proxy-groups / listeners 泄漏脏条目
{
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, chainHops: [{ nodeId: 'n3' }, { nodeId: 'missing' }] }],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.strictEqual(result.channels.length, 0)
  assert.strictEqual(result.errors.length, 1)
  assert.match(result.errors[0].error, /跳板链/)
  assert.deepStrictEqual(result.config.proxies, [])
  assert.deepStrictEqual(result.config['proxy-groups'], [])
  assert.strictEqual(result.config.listeners, undefined)
  assert.deepStrictEqual(result.config.rules, ['MATCH,REJECT'])
}

// ---------- 策略映射（hash-key 为标量，round-robin 自动忽略） ----------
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
    assert.strictEqual(group['hash-key'], 'in-user')
  }
}

{
  const result = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, strategy: 'load-balance', loadBalanceStrategy: 'round-robin', hashKey: 'in-user' }],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  const group = (result.config['proxy-groups'] as Array<Record<string, unknown>>)[0]
  assert.strictEqual(group['hash-key'], undefined)
}

// 共享网关关闭时跳过网关通道，独立端口通道仍正常生成
{
  const result = buildProxyRuntimeConfig({
    gateway: { ...gateway, enabled: false },
    channels: [
      baseChannel,
      {
        ...baseChannel,
        id: 'c_std',
        accessMode: 'standalone',
        username: '',
        password: '',
        listenAddress: '127.0.0.1',
        listenPort: 18081,
      },
    ],
    nodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.deepStrictEqual(result.errors, [])
  assert.strictEqual(result.channels.length, 1)
  assert.strictEqual(result.channels[0].channelId, 'c_std')
}

// 共享网关开启但所有网关通道均无效/不存在时，不产生无认证监听器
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
  assert.strictEqual(result.config.listeners, undefined)
  assert.match(result.errors[0].error, /账号或密码/)
}

// gost-relay 过滤、外部 dialer-proxy 剥离与 tailscale 空 server/port 清理
{
  const specialNodes: RuntimeNode[] = [
    {
      id: 'gost1',
      name: 'GOST',
      type: 'gost-relay',
      server: '1.1.1.1',
      port: 1080,
      config: {},
    },
    {
      id: 'ss_dirty',
      name: 'SS Dirty',
      type: 'ss',
      server: '2.2.2.2',
      port: 443,
      config: { cipher: 'aes-128-gcm', password: 'x', 'dialer-proxy': 'NonExistentGroup' },
    },
    {
      id: 'ts1',
      name: 'Tailscale',
      type: 'tailscale',
      server: '',
      port: 0,
      config: { auth_key: 'tskey-xxx' },
    },
  ]

  const onlyUnsupported = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, nodeIds: ['gost1'] }],
    nodes: specialNodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.strictEqual(onlyUnsupported.channels.length, 0)
  assert.match(onlyUnsupported.errors[0].error, /不支持由 Mihomo 代理/)

  const cleaned = buildProxyRuntimeConfig({
    gateway,
    channels: [{ ...baseChannel, nodeIds: ['gost1', 'ss_dirty', 'ts1'], activeNodeId: null }],
    nodes: specialNodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 's',
  })
  assert.deepStrictEqual(cleaned.errors, [])
  const proxies = cleaned.config.proxies as Array<Record<string, unknown>>
  assert.strictEqual(proxies.length, 2)
  assert.strictEqual(proxies[0]['dialer-proxy'], undefined)
  assert.strictEqual(proxies[1].type, 'tailscale')
  assert.strictEqual(proxies[1].server, undefined)
  assert.strictEqual(proxies[1].port, undefined)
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
if (goodStandalone.ok) {
  assert.strictEqual(goodStandalone.value.listenPort, 18080)
  assert.strictEqual(goodStandalone.value.password, '')
  assert.strictEqual(goodStandalone.value.activeNodeId, undefined)
}

// 未传 activeNodeId 时保持 undefined（更新不误清空）；显式传入时正常解析
{
  const withActive = validateProxyChannelInput(
    { ...validInput, activeNodeId: 'n2' },
    { requirePassword: false }
  )
  assert.ok(withActive.ok && withActive.value.activeNodeId === 'n2')
}

// 独立端口填了账号但新建缺少密码应报错
{
  const standaloneMissingPw = validateProxyChannelInput(
    { ...validInput, accessMode: 'standalone', username: 'user1', password: '', listenPort: 18080 },
    { requirePassword: true }
  )
  assert.ok(!standaloneMissingPw.ok)
}

// hash-key 校验：round-robin 拒绝、非法值拒绝、manual 自动清空
{
  const rrWithHashKey = validateProxyChannelInput(
    { ...validInput, strategy: 'load-balance', loadBalanceStrategy: 'round-robin', hashKey: 'in-user' },
    { requirePassword: true }
  )
  assert.ok(!rrWithHashKey.ok)

  const invalidHashKey = validateProxyChannelInput(
    { ...validInput, strategy: 'load-balance', loadBalanceStrategy: 'consistent-hashing', hashKey: 'dst-ip' },
    { requirePassword: true }
  )
  assert.ok(!invalidHashKey.ok)

  const validHashKey = validateProxyChannelInput(
    { ...validInput, strategy: 'load-balance', loadBalanceStrategy: 'sticky-sessions', hashKey: 'in-user' },
    { requirePassword: true }
  )
  assert.ok(validHashKey.ok && validHashKey.value.hashKey === 'in-user')

  const manualClearsHashKey = validateProxyChannelInput(
    { ...validInput, strategy: 'manual', hashKey: 'in-user' },
    { requirePassword: true }
  )
  assert.ok(manualClearsHashKey.ok && manualClearsHashKey.value.hashKey === '')
}

// ---------- MySQL/SQLite config 兼容与连接匹配键 ----------
assert.deepStrictEqual(parseNodeConfig({ cipher: 'aes-128-gcm' }), { cipher: 'aes-128-gcm' })
assert.deepStrictEqual(parseNodeConfig('{"cipher":"aes-128-gcm"}'), { cipher: 'aes-128-gcm' })
assert.deepStrictEqual(parseNodeConfig('invalid'), {})

assert.strictEqual(
  channelMatchKey({ accessMode: 'gateway', username: 'hk', listenerName: null }),
  'gateway:hk'
)
assert.strictEqual(
  channelMatchKey({ accessMode: 'standalone', username: 'user1', listenerName: 'c_std' }),
  'standalone:c_std'
)
assert.strictEqual(
  connectionMatchKey({ inboundName: 'gateway', inboundUser: 'hk' }),
  'gateway:hk'
)
assert.strictEqual(
  connectionMatchKey({ inboundName: 'c_std', inboundUser: 'user1' }),
  'standalone:c_std'
)

// ---------- 二进制挑选与解压 ----------
{
  const mockAssets = [
    { name: 'mihomo-linux-amd64-v1.19.2.gz', browser_download_url: 'https://example.com/v3.gz' },
    { name: 'mihomo-linux-amd64-compatible-v1.19.2.gz', browser_download_url: 'https://example.com/compat.gz' },
    { name: 'mihomo-windows-amd64-v1.19.2.zip', browser_download_url: 'https://example.com/win.zip' },
    { name: 'mihomo-windows-amd64-compatible-v1.19.2.zip', browser_download_url: 'https://example.com/win-compat.zip' },
  ]
  assert.strictEqual(
    selectReleaseAsset(mockAssets, 'linux', 'amd64')?.name,
    'mihomo-linux-amd64-compatible-v1.19.2.gz'
  )
  assert.strictEqual(
    selectReleaseAsset(mockAssets, 'windows', 'amd64')?.name,
    'mihomo-windows-amd64-compatible-v1.19.2.zip'
  )

  const sample = Buffer.from('mihomo-binary-payload')
  assert.deepStrictEqual(
    extractBinaryFromArchive(gzipSync(sample), 'mihomo-linux-amd64-compatible-v1.19.2.gz'),
    sample
  )

  // 构造最小有效 Deflate 单文件 ZIP 验证 extractBinaryFromArchive
  const fileName = Buffer.from('mihomo.exe', 'utf8')
  const compressed = deflateRawSync(sample)
  const lfh = Buffer.alloc(30)
  lfh.writeUInt32LE(0x04034b50, 0)
  lfh.writeUInt16LE(20, 4)
  lfh.writeUInt16LE(8, 8)
  lfh.writeUInt32LE(compressed.length, 18)
  lfh.writeUInt32LE(sample.length, 22)
  lfh.writeUInt16LE(fileName.length, 26)
  const cdOffset = lfh.length + fileName.length + compressed.length
  const cdh = Buffer.alloc(46)
  cdh.writeUInt32LE(0x02014b50, 0)
  cdh.writeUInt16LE(20, 4)
  cdh.writeUInt16LE(20, 6)
  cdh.writeUInt16LE(8, 10)
  cdh.writeUInt32LE(compressed.length, 20)
  cdh.writeUInt32LE(sample.length, 24)
  cdh.writeUInt16LE(fileName.length, 28)
  const cdSize = cdh.length + fileName.length
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)
  eocd.writeUInt16LE(1, 8)
  eocd.writeUInt16LE(1, 10)
  eocd.writeUInt32LE(cdSize, 12)
  eocd.writeUInt32LE(cdOffset, 16)
  const zipArchive = Buffer.concat([lfh, fileName, compressed, cdh, fileName, eocd])
  assert.deepStrictEqual(
    extractBinaryFromArchive(zipArchive, 'mihomo-windows-amd64-compatible-v1.19.2.zip'),
    sample
  )

  assert.ok(compareMihomoVersions('v1.19.34', 'v1.19.2') > 0)
  assert.ok(compareMihomoVersions('v1.20.0', 'v1.19.34') > 0)
  assert.strictEqual(compareMihomoVersions('v1.19.34', 'v1.19.34'), 0)
  assert.ok(compareMihomoVersions('v1.19.34', 'v1.19.34-alpha') > 0)
  assert.ok(compareMihomoVersions('v1.19.34', null) > 0)
  assert.strictEqual(compareMihomoVersions(null, null), 0)

  const latestAssets = [
    { name: 'mihomo-linux-amd64-v1-v1.19.34.gz', browser_download_url: 'https://example.com/v1.gz' },
    { name: 'mihomo-linux-amd64-compatible-v1.19.34.gz', browser_download_url: 'https://example.com/compat.gz' },
    { name: 'mihomo-linux-arm64-v1.19.34.gz', browser_download_url: 'https://example.com/linux-arm64.gz' },
    { name: 'mihomo-darwin-arm64-go124-v1.19.34.gz', browser_download_url: 'https://example.com/darwin-go124.gz' },
    { name: 'mihomo-darwin-arm64-v1.19.34.gz', browser_download_url: 'https://example.com/darwin-arm64.gz' },
  ]
  assert.strictEqual(
    selectReleaseAsset(latestAssets, 'linux', 'amd64')?.name,
    'mihomo-linux-amd64-compatible-v1.19.34.gz'
  )
  assert.strictEqual(
    selectReleaseAsset(latestAssets, 'linux', 'arm64')?.name,
    'mihomo-linux-arm64-v1.19.34.gz'
  )
  assert.strictEqual(
    selectReleaseAsset(latestAssets, 'darwin', 'arm64')?.name,
    'mihomo-darwin-arm64-v1.19.34.gz'
  )
}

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

function startTestSocks5Server(
  expectedUser: string,
  expectedPass: string,
  onConnect?: () => void
): net.Server {
  return net.createServer((clientSocket) => {
    let stage: 'greeting' | 'auth' | 'connect' | 'piping' = 'greeting'
    let buf = Buffer.alloc(0)
    let upstreamSocket: net.Socket | null = null

    const onData = (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk])
      while (stage !== 'piping') {
        if (stage === 'greeting') {
          if (buf.length < 2) return
          const nmethods = buf[1]
          if (buf.length < 2 + nmethods) return
          const methods = buf.subarray(2, 2 + nmethods)
          buf = buf.subarray(2 + nmethods)
          if (!methods.includes(0x02)) {
            clientSocket.end(Buffer.from([0x05, 0xff]))
            return
          }
          clientSocket.write(Buffer.from([0x05, 0x02]))
          stage = 'auth'
          continue
        }
        if (stage === 'auth') {
          if (buf.length < 2) return
          const ulen = buf[1]
          if (buf.length < 3 + ulen) return
          const plen = buf[2 + ulen]
          if (buf.length < 3 + ulen + plen) return
          const user = buf.subarray(2, 2 + ulen).toString('utf8')
          const pass = buf.subarray(3 + ulen, 3 + ulen + plen).toString('utf8')
          buf = buf.subarray(3 + ulen + plen)
          if (user !== expectedUser || pass !== expectedPass) {
            clientSocket.end(Buffer.from([0x01, 0x01]))
            return
          }
          clientSocket.write(Buffer.from([0x01, 0x00]))
          stage = 'connect'
          continue
        }
        if (stage === 'connect') {
          if (buf.length < 4) return
          const atyp = buf[3]
          let host = ''
          let addrEnd = 4
          if (atyp === 0x01) {
            addrEnd = 8
            if (buf.length < addrEnd + 2) return
            host = `${buf[4]}.${buf[5]}.${buf[6]}.${buf[7]}`
          } else if (atyp === 0x03) {
            if (buf.length < 5) return
            const len = buf[4]
            addrEnd = 5 + len
            if (buf.length < addrEnd + 2) return
            host = buf.subarray(5, addrEnd).toString('utf8')
          } else {
            clientSocket.end(Buffer.from([0x05, 0x08, 0x00, 0x01, 0, 0, 0, 0, 0, 0]))
            return
          }
          const targetPort = buf.readUInt16BE(addrEnd)
          const remaining = buf.subarray(addrEnd + 2)
          buf = Buffer.alloc(0)
          stage = 'piping'
          clientSocket.off('data', onData)
          clientSocket.pause()

          upstreamSocket = net.connect(targetPort, host, () => {
            onConnect?.()
            clientSocket.write(Buffer.from([0x05, 0x00, 0x00, 0x01, 127, 0, 0, 1, 0, 0]))
            if (remaining.length > 0) upstreamSocket!.write(remaining)
            clientSocket.pipe(upstreamSocket!)
            upstreamSocket!.pipe(clientSocket)
          })
          upstreamSocket.on('error', () => clientSocket.destroy())
          upstreamSocket.on('close', () => clientSocket.destroy())
          return
        }
      }
    }

    clientSocket.on('data', onData)
    clientSocket.on('error', () => upstreamSocket?.destroy())
    clientSocket.on('close', () => upstreamSocket?.destroy())
  })
}

// ---------- requestViaTunnel 对 HTTP/HTTPS 与 SOCKS5 隧道的端到端解码 ----------
async function runAsyncChecks() {
  const selfRss = await readProcessRssBytes(process.pid)
  assert.ok(typeof selfRss === 'number' && selfRss > 1_000_000, `expected selfRss > 1MB, got ${selfRss}`)
  assert.strictEqual(await readProcessRssBytes(null), null)
  assert.strictEqual(await readProcessRssBytes(0), null)
  assert.strictEqual(await readProcessRssBytes(-1), null)

  const upstream = http.createServer((_req, res) => {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Transfer-Encoding': 'chunked',
    })
    res.write('{"ip":"203.0.113.9",')
    setTimeout(() => res.end('"country":"JP"}'), 15)
  })
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve))
  const upstreamPort = (upstream.address() as net.AddressInfo).port

  const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ccm-https-probe-'))
  const keyPath = path.join(certDir, 'key.pem')
  const certPath = path.join(certDir, 'cert.pem')
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-days',
      '1',
      '-nodes',
      '-subj',
      '/CN=127.0.0.1',
    ],
    { stdio: 'ignore' }
  )

  const httpsUpstream = https.createServer(
    {
      key: fs.readFileSync(keyPath),
      cert: fs.readFileSync(certPath),
    },
    (req, res) => {
      if (req.url === '/generate_204') {
        res.writeHead(204)
        res.end()
        return
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Transfer-Encoding': 'chunked',
      })
      res.write('{"ip":"198.51.100.7",')
      setTimeout(() => res.end('"country":"US"}'), 15)
    }
  )
  await new Promise<void>((resolve) => httpsUpstream.listen(0, '127.0.0.1', resolve))
  const httpsPort = (httpsUpstream.address() as net.AddressInfo).port

  let httpConnectCount = 0
  let socksConnectCount = 0

  const openSockets = new Set<net.Socket>()
  const trackSocket = (socket: net.Socket) => {
    openSockets.add(socket)
    socket.once('close', () => openSockets.delete(socket))
  }

  const proxyServer = http.createServer()
  proxyServer.on('connect', (req, clientSocket, head) => {
    httpConnectCount += 1
    trackSocket(clientSocket as net.Socket)
    const [host, portStr] = (req.url || '').split(':')
    const serverSocket = net.connect(Number(portStr), host, () => {
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      if (head.length > 0) serverSocket.write(head)
      serverSocket.pipe(clientSocket)
      clientSocket.pipe(serverSocket)
    })
    trackSocket(serverSocket)
    serverSocket.on('error', () => clientSocket.destroy())
    serverSocket.on('close', () => clientSocket.destroy())
    clientSocket.on('error', () => serverSocket.destroy())
    clientSocket.on('close', () => serverSocket.destroy())
  })
  await new Promise<void>((resolve) => proxyServer.listen(0, '127.0.0.1', resolve))
  const proxyPort = (proxyServer.address() as net.AddressInfo).port

  const socksServer = startTestSocks5Server('probe-user', 'probe-pass', () => {
    socksConnectCount += 1
  })
  socksServer.on('connection', trackSocket)
  await new Promise<void>((resolve) => socksServer.listen(0, '127.0.0.1', resolve))
  const socksPort = (socksServer.address() as net.AddressInfo).port

  try {
    const res = await requestViaTunnel(
      { type: 'http', host: '127.0.0.1', port: proxyPort },
      `http://127.0.0.1:${upstreamPort}/geoip`,
      { timeoutMs: 5000 }
    )
    assert.strictEqual(res.status, 200)
    assert.deepStrictEqual(JSON.parse(res.body), { ip: '203.0.113.9', country: 'JP' })

    const https204ViaHttp = await requestViaTunnel(
      { type: 'http', host: '127.0.0.1', port: proxyPort },
      `https://127.0.0.1:${httpsPort}/generate_204`,
      { timeoutMs: 5000, rejectUnauthorized: false }
    )
    assert.strictEqual(https204ViaHttp.status, 204)
    assert.strictEqual(https204ViaHttp.body, '')

    const https204ViaSocks = await requestViaTunnel(
      { type: 'socks5', host: '127.0.0.1', port: socksPort, username: 'probe-user', password: 'probe-pass' },
      `https://127.0.0.1:${httpsPort}/generate_204`,
      { timeoutMs: 5000, rejectUnauthorized: false }
    )
    assert.strictEqual(https204ViaSocks.status, 204)
    assert.strictEqual(https204ViaSocks.body, '')

    const httpsJsonViaSocks = await requestViaTunnel(
      { type: 'socks5', host: '127.0.0.1', port: socksPort, username: 'probe-user', password: 'probe-pass' },
      `https://127.0.0.1:${httpsPort}/geoip`,
      { timeoutMs: 5000, rejectUnauthorized: false }
    )
    assert.strictEqual(httpsJsonViaSocks.status, 200)
    assert.deepStrictEqual(JSON.parse(httpsJsonViaSocks.body), { ip: '198.51.100.7', country: 'US' })

    assert.strictEqual(httpConnectCount, 2)
    assert.strictEqual(socksConnectCount, 2)
  } finally {
    openSockets.forEach((socket) => socket.destroy())
    proxyServer.closeAllConnections?.()
    httpsUpstream.closeAllConnections?.()
    upstream.closeAllConnections?.()
    await Promise.all([
      new Promise<void>((resolve) => socksServer.close(() => resolve())),
      new Promise<void>((resolve) => proxyServer.close(() => resolve())),
      new Promise<void>((resolve) => httpsUpstream.close(() => resolve())),
      new Promise<void>((resolve) => upstream.close(() => resolve())),
    ])
    fs.rmSync(certDir, { recursive: true, force: true })
  }
}

// ---------- TrafficTracker 累计流量与实时速率 ----------
{
  const tracker = new TrafficTracker()

  // 1. 首次采样：累计值正确、速率必须为 0，且记录协议数/内存/第 1 条历史与通道历史
  const s1 = tracker.update(10_000, {
    uploadTotal: 1024,
    downloadTotal: 2048,
    memory: 12_000_000,
    connections: [
      {
        id: 'c1',
        upload: 1024,
        download: 2048,
        metadata: { network: 'tcp', inboundName: 'gateway', inboundUser: 'u1' },
      },
      {
        id: 'c2',
        upload: 0,
        download: 0,
        metadata: { network: 'udp', inboundName: 'gateway', inboundUser: 'u1' },
      },
    ],
  })
  assert.strictEqual(s1.uploadTotal, 1024)
  assert.strictEqual(s1.downloadTotal, 2048)
  assert.strictEqual(s1.uploadSpeed, 0)
  assert.strictEqual(s1.downloadSpeed, 0)
  assert.strictEqual(s1.memory, 12_000_000)
  assert.strictEqual(s1.tcpConnections, 1)
  assert.strictEqual(s1.udpConnections, 1)
  assert.strictEqual(s1.history.length, 1)
  assert.strictEqual(s1.channelHistory.length, 1)
  assert.deepStrictEqual(s1.channelHistory[0].get('gateway:u1'), {
    uploadSpeed: 0,
    downloadSpeed: 0,
    connections: 2,
  })
  assert.strictEqual(s1.channelHistory[0].get('gateway:u2'), undefined)
  assert.deepStrictEqual(s1.channels.get('gateway:u1'), {
    connections: 2,
    tcpConnections: 1,
    udpConnections: 1,
    upload: 1024,
    download: 2048,
    uploadSpeed: 0,
    downloadSpeed: 0,
    peakUploadSpeed: 0,
    peakUploadAt: null,
    peakDownloadSpeed: 0,
    peakDownloadAt: null,
  })

  // 2. 正常增量采样（+3000ms）：累计递增，速率为 Δbytes / 3s，峰值与通道历史同步更新
  const t2Iso = new Date(13_000).toISOString()
  const s2 = tracker.update(13_000, {
    uploadTotal: 4096,
    downloadTotal: 8192,
    memory: 15_000_000,
    connections: [
      { id: 'c1', upload: 4096, download: 8192, metadata: { network: 'tcp', inboundName: 'gateway', inboundUser: 'u1' } },
    ],
  })
  assert.strictEqual(s2.uploadTotal, 4096)
  assert.strictEqual(s2.downloadTotal, 8192)
  assert.strictEqual(s2.uploadSpeed, 1024)
  assert.strictEqual(s2.downloadSpeed, 2048)
  assert.strictEqual(s2.peakUploadSpeed, 1024)
  assert.strictEqual(s2.peakDownloadSpeed, 2048)
  assert.strictEqual(s2.history.length, 2)
  assert.strictEqual(s2.channelHistory.length, 2)
  assert.deepStrictEqual(s2.channelHistory[1].get('gateway:u1'), {
    uploadSpeed: 1024,
    downloadSpeed: 2048,
    connections: 1,
  })
  assert.deepStrictEqual(s2.channels.get('gateway:u1'), {
    connections: 1,
    tcpConnections: 1,
    udpConnections: 0,
    upload: 4096,
    download: 8192,
    uploadSpeed: 1024,
    downloadSpeed: 2048,
    peakUploadSpeed: 1024,
    peakUploadAt: t2Iso,
    peakDownloadSpeed: 2048,
    peakDownloadAt: t2Iso,
  })

  // 3. 短时间重复轮询（+200ms < 1000ms）：累计即时更新，速率保持上次有效值，不追加重复历史点
  const s3 = tracker.update(13_200, {
    uploadTotal: 5096,
    downloadTotal: 9192,
    connections: [
      { id: 'c1', upload: 5096, download: 9192, metadata: { network: 'tcp', inboundName: 'gateway', inboundUser: 'u1' } },
    ],
  })
  assert.strictEqual(s3.uploadTotal, 5096)
  assert.strictEqual(s3.downloadTotal, 9192)
  assert.strictEqual(s3.uploadSpeed, 1024)
  assert.strictEqual(s3.downloadSpeed, 2048)
  assert.strictEqual(s3.history.length, 2)
  assert.strictEqual(s3.channelHistory.length, 2)
  assert.strictEqual(s3.channels.get('gateway:u1')?.upload, 5096)
  assert.strictEqual(s3.channels.get('gateway:u1')?.uploadSpeed, 1024)

  // 4. 活跃连接关闭后与多通道并发：累计流量保持不回落，关闭当轮有速率仍入通道历史，多通道独立统计协议/速率/峰值
  const t4Iso = new Date(16_000).toISOString()
  const s4 = tracker.update(16_000, {
    uploadTotal: 5696,
    downloadTotal: 10_692,
    connections: [
      { id: 'c3', upload: 600, download: 1500, metadata: { network: 'udp', inboundName: 'gateway', inboundUser: 'u2' } },
    ],
  })
  assert.strictEqual(s4.uploadTotal, 5696)
  assert.strictEqual(s4.downloadTotal, 10_692)
  assert.strictEqual(s4.uploadSpeed, 533)
  assert.strictEqual(s4.downloadSpeed, 833)
  assert.strictEqual(s4.peakUploadSpeed, 1024)
  assert.strictEqual(s4.peakDownloadSpeed, 2048)
  assert.strictEqual(s4.history.length, 3)
  assert.strictEqual(s4.channelHistory.length, 3)
  assert.deepStrictEqual(s4.channelHistory[2].get('gateway:u1'), {
    uploadSpeed: 333,
    downloadSpeed: 333,
    connections: 0,
  })
  assert.deepStrictEqual(s4.channelHistory[2].get('gateway:u2'), {
    uploadSpeed: 200,
    downloadSpeed: 500,
    connections: 1,
  })
  assert.deepStrictEqual(s4.channels.get('gateway:u1'), {
    connections: 0,
    tcpConnections: 0,
    udpConnections: 0,
    upload: 5096,
    download: 9192,
    uploadSpeed: 333,
    downloadSpeed: 333,
    peakUploadSpeed: 1024,
    peakUploadAt: t2Iso,
    peakDownloadSpeed: 2048,
    peakDownloadAt: t2Iso,
  })
  assert.deepStrictEqual(s4.channels.get('gateway:u2'), {
    connections: 1,
    tcpConnections: 0,
    udpConnections: 1,
    upload: 600,
    download: 1500,
    uploadSpeed: 200,
    downloadSpeed: 500,
    peakUploadSpeed: 200,
    peakUploadAt: t4Iso,
    peakDownloadSpeed: 500,
    peakDownloadAt: t4Iso,
  })

  const s4Idle = tracker.update(19_000, {
    uploadTotal: 5696,
    downloadTotal: 10_692,
    connections: [],
  })
  assert.strictEqual(s4Idle.uploadTotal, 5696)
  assert.strictEqual(s4Idle.downloadTotal, 10_692)
  assert.strictEqual(s4Idle.uploadSpeed, 0)
  assert.strictEqual(s4Idle.downloadSpeed, 0)
  assert.strictEqual(s4Idle.peakUploadSpeed, 1024)
  assert.strictEqual(s4Idle.peakDownloadSpeed, 2048)
  assert.strictEqual(s4Idle.channelHistory[3].get('gateway:u1'), undefined)
  assert.strictEqual(s4Idle.channelHistory[3].get('gateway:u2'), undefined)
  assert.deepStrictEqual(s4Idle.channels.get('gateway:u1'), {
    connections: 0,
    tcpConnections: 0,
    udpConnections: 0,
    upload: 5096,
    download: 9192,
    uploadSpeed: 0,
    downloadSpeed: 0,
    peakUploadSpeed: 1024,
    peakUploadAt: t2Iso,
    peakDownloadSpeed: 2048,
    peakDownloadAt: t2Iso,
  })
  assert.deepStrictEqual(s4Idle.channels.get('gateway:u2'), {
    connections: 0,
    tcpConnections: 0,
    udpConnections: 0,
    upload: 600,
    download: 1500,
    uploadSpeed: 0,
    downloadSpeed: 0,
    peakUploadSpeed: 200,
    peakUploadAt: t4Iso,
    peakDownloadSpeed: 500,
    peakDownloadAt: t4Iso,
  })

  // 5. 环形历史点上限验证（> 60 次采样保持最多 60 条，channelHistory 与 history 对齐）
  let lastSnap = s4Idle
  for (let i = 1; i <= 70; i += 1) {
    lastSnap = tracker.update(19_000 + i * 3_000, {
      uploadTotal: 5696,
      downloadTotal: 10_692,
      connections: [],
    })
  }
  assert.strictEqual(lastSnap.history.length, 60)
  assert.strictEqual(lastSnap.channelHistory.length, 60)

  // 6. reset() 后计数、速率、峰值与历史全部清零
  tracker.reset()
  const s5 = tracker.update(300_000, {
    uploadTotal: 0,
    downloadTotal: 0,
    connections: [],
  })
  assert.strictEqual(s5.uploadTotal, 0)
  assert.strictEqual(s5.downloadTotal, 0)
  assert.strictEqual(s5.uploadSpeed, 0)
  assert.strictEqual(s5.downloadSpeed, 0)
  assert.strictEqual(s5.peakUploadSpeed, 0)
  assert.strictEqual(s5.peakDownloadSpeed, 0)
  assert.strictEqual(s5.peakUploadAt, null)
  assert.strictEqual(s5.history.length, 1)
  assert.strictEqual(s5.channelHistory.length, 1)
  assert.strictEqual(s5.channels.get('gateway:u1'), undefined)
  assert.strictEqual(s5.channels.get('gateway:u2'), undefined)
}

// ---------- process-memory 各平台 RSS 输出解析 ----------
{
  const procStatusSample = [
    'Name:\tmihomo',
    'State:\tS (sleeping)',
    'Pid:\t172',
    'VmSize:\t  123456 kB',
    'VmRSS:\t   24576 kB',
    'Threads:\t8',
  ].join('\n')
  assert.strictEqual(parseProcStatusVmRss(procStatusSample), 24576 * 1024)
  assert.strictEqual(parseProcStatusVmRss('Name:\tmihomo\nVmRSS:\t0 kB\n'), null)
  assert.strictEqual(parseProcStatusVmRss('Name:\tmihomo\nThreads:\t4\n'), null)

  assert.strictEqual(parsePsRssOutput('  18432 \n'), 18432 * 1024)
  assert.strictEqual(parsePsRssOutput('0\n'), null)
  assert.strictEqual(parsePsRssOutput('invalid'), null)
  assert.strictEqual(parsePsRssOutput(''), null)

  assert.strictEqual(
    parseWindowsTasklistRss('"mihomo.exe","172","Console","1","28,412 K"\r\n'),
    28412 * 1024
  )
  assert.strictEqual(
    parseWindowsTasklistRss('INFO: No tasks are running which match the specified criteria.\r\n'),
    null
  )
}

// ---------- internalFetch 内部回环单节点转发 ----------
{
  const internalNodes: RuntimeNode[] = [
    {
      id: 'n_vless_1',
      name: 'VLESS-JP',
      type: 'vless',
      server: 'jp.example.com',
      port: 443,
      config: { uuid: '00000000-0000-0000-0000-000000000001', tls: true },
    },
    {
      id: 'n_gost_1',
      name: 'GOST-Relay',
      type: 'gost-relay',
      server: '1.2.3.4',
      port: 8443,
      config: {},
    },
  ]
  const res = buildProxyRuntimeConfig({
    gateway: { enabled: false, listenAddress: '127.0.0.1', listenPort: 10808, protocol: 'mixed' },
    channels: [],
    nodes: internalNodes,
    groups: [],
    apiPort: 19090,
    apiSecret: 'api-secret',
    internalFetch: {
      port: 18080,
      password: 'internal-password',
      userPrefix: 'abcd1234',
      nodeIds: ['n_vless_1', 'n_gost_1', 'n_missing', 'n_vless_1'],
    },
  })

  assert.deepStrictEqual(res.channels, [])
  assert.deepStrictEqual(res.internalFetchNodeIds, ['n_vless_1'])
  const listeners = res.config.listeners as Array<Record<string, unknown>>
  assert.strictEqual(listeners.length, 1)
  assert.strictEqual(listeners[0].name, 'internal_fetch')
  assert.strictEqual(listeners[0].type, 'socks')
  assert.strictEqual(listeners[0].listen, '127.0.0.1')
  assert.strictEqual(listeners[0].port, 18080)
  const expectedUser = internalFetchUsername('abcd1234', 'n_vless_1')
  assert.deepStrictEqual(listeners[0].users, [
    { username: expectedUser, password: 'internal-password' },
  ])
  const proxies = res.config.proxies as Array<Record<string, unknown>>
  assert.strictEqual(proxies.length, 1)
  assert.strictEqual(proxies[0].name, internalFetchNodeTag('n_vless_1'))
  const rules = res.config.rules as string[]
  assert.deepStrictEqual(rules, [
    `IN-USER,${expectedUser},${internalFetchNodeTag('n_vless_1')}`,
    'MATCH,REJECT',
  ])
}

runAsyncChecks()
  .then(() => {
    console.log('proxy-runtime config-builder.check passed')
  })
  .catch((error) => {
    console.error(error)
    process.exit(1)
  })
