import assert from 'node:assert'
import yaml from 'js-yaml'
import { ClashGenerator } from './clash-generator'
import {
  parseProxyGroupsYaml,
  serializeProxyGroupsYaml,
} from './clash-proxy-groups-yaml'
import { parseProxyGroupMeta, type ProxyGroupMeta } from './clash-proxy-providers'
import type { NodeGroupMount, NodeMappingValue, ProxyNode, Subscription } from './types'

const now = new Date('2026-01-01T00:00:00Z')

function makeNode(id: string, name: string, server = '1.1.1.1'): ProxyNode {
  return {
    id,
    name,
    type: 'ss',
    server,
    port: 443,
    config: {},
    createdAt: now,
    updatedAt: now,
  }
}

function makeSub(
  id: string,
  name: string,
  overrides: Partial<Subscription> = {}
): Subscription {
  return {
    id,
    name,
    url: `https://example.com/${id}`,
    enabled: true,
    proxyMode: 'direct',
    interval: 3600,
    namePrefix: '',
    filter: '',
    excludeFilter: '',
    createdAt: now,
    updatedAt: now,
    ...overrides,
  }
}

const n1 = makeNode('n1', '香港 01')
const n2 = makeNode('n2', '香港 02')
const n3 = makeNode('n3', '日本 01')
const n4 = makeNode('n4', '新加坡 01')
const dupA = makeNode('dup_a', '重名节点', '1.1.1.10')
const dupB = makeNode('dup_b', '重名节点', '1.1.1.11')

const subA = makeSub('sub_aaaa', '机场A')
const subA2 = makeSub('sub_bbbb', '机场A')
const subDisabled = makeSub('sub_cccc', '禁用机场', { enabled: false })

const mountG1: NodeGroupMount = {
  type: 'nodeGroup',
  id: 'g1',
  name: '香港组',
  nodes: [n1, n2],
}

// 1. 往返序列化/解析：含 NodeGroupMount 连续片段保留、嵌套分组、内置策略、订阅 use 与扩展透传键
{
  const initialMapping: Record<string, NodeMappingValue[]> = {
    Proxy: [{ type: 'group', name: 'Auto' }, { type: 'group', name: 'DIRECT' }, n3],
    Auto: [
      mountG1,
      { type: 'subscription', id: subA.id, name: subA.name, proxyMode: 'direct' },
      { type: 'subscription', id: subA2.id, name: subA2.name, proxyMode: 'direct' },
    ],
    Empty: [],
  }
  const initialMeta: Record<string, ProxyGroupMeta> = {
    Proxy: { type: 'select', extra: { icon: 'https://img.example/proxy.png' } },
    Auto: {
      type: 'url-test',
      url: 'https://www.gstatic.com/generate_204',
      interval: 300,
      tolerance: 50,
      filter: '(?i)HK|JP',
      extra: { hidden: true },
    },
    Empty: { type: 'select' },
  }

  const yamlText = serializeProxyGroupsYaml(
    initialMapping,
    initialMeta,
    [subA, subA2, subDisabled]
  )
  const parsed = parseProxyGroupsYaml(yamlText, {
    nodes: [n1, n2, n3, n4],
    subscriptions: [subA, subA2, subDisabled],
    prevNodeMapping: initialMapping,
    prevGroupMeta: initialMeta,
  })

  assert.strictEqual(parsed.ok, true)
  if (parsed.ok) {
    assert.deepStrictEqual(Object.keys(parsed.nodeMapping), ['Proxy', 'Auto', 'Empty'])
    // 整组引用 mountG1 应被智能保留
    assert.strictEqual((parsed.nodeMapping.Auto[2] as NodeGroupMount).type, 'nodeGroup')
    assert.strictEqual((parsed.nodeMapping.Auto[2] as NodeGroupMount).id, 'g1')
    // 订阅 use 应保留同名消歧的两个订阅
    const subIds = parsed.nodeMapping.Auto.slice(0, 2).map((i) => (i as { id: string }).id)
    assert.deepStrictEqual(subIds, [subA.id, subA2.id])
    // 内置策略 DIRECT 应保留为 group ref
    assert.deepStrictEqual(parsed.nodeMapping.Proxy[1], { type: 'group', name: 'DIRECT' })
    // 扩展键应透传保留
    assert.deepStrictEqual(parsed.groupMeta.Proxy.extra, {
      icon: 'https://img.example/proxy.png',
    })
    assert.deepStrictEqual(parsed.groupMeta.Auto.extra, { hidden: true })
  }

  // 支持带 proxy-groups: 顶层键包装
  const wrapped = parseProxyGroupsYaml(`proxy-groups:\n${yamlText.replace(/^/gm, '  ')}`, {
    nodes: [n1, n2, n3, n4],
    subscriptions: [subA, subA2],
    prevNodeMapping: initialMapping,
    prevGroupMeta: initialMeta,
  })
  assert.strictEqual(wrapped.ok, true)
}

// 2. NodeGroupMount 修改降级：如果在 YAML 中删掉整组中的某一个节点，应自动降级为剩余单节点
{
  const prevMapping: Record<string, NodeMappingValue[]> = {
    Proxy: [mountG1, n3],
  }
  const editedYaml = `- name: Proxy
  type: select
  proxies:
    - 香港 01
    - 日本 01
`
  const parsed = parseProxyGroupsYaml(editedYaml, {
    nodes: [n1, n2, n3],
    subscriptions: [],
    prevNodeMapping: prevMapping,
    prevGroupMeta: { Proxy: { type: 'select' } },
  })
  assert.strictEqual(parsed.ok, true)
  if (parsed.ok) {
    assert.strictEqual(parsed.nodeMapping.Proxy.length, 2)
    assert.strictEqual((parsed.nodeMapping.Proxy[0] as ProxyNode).id, 'n1')
    assert.strictEqual((parsed.nodeMapping.Proxy[1] as ProxyNode).id, 'n3')
  }
}

// 3. 分组顺序重排与额外属性删除通过 ClashGenerator.generate 生效，include-all: true 不误填 DIRECT
{
  const template = `proxies: []
proxy-groups:
  - name: First
    type: select
    icon: old.png
    proxies: [DIRECT]
  - name: Second
    type: select
    proxies: [DIRECT]
`
  const metaFromTemplate = parseProxyGroupMeta(template)
  assert.deepStrictEqual(metaFromTemplate.First.extra, { icon: 'old.png' })

  const out = ClashGenerator.generate({
    template,
    proxies: [],
    nodeMapping: {
      Second: [],
      First: ['DIRECT'],
    },
    groupMeta: {
      Second: { type: 'select', extra: { 'include-all': true } },
      // First 移除了 icon
      First: { type: 'select' },
    },
    removeUnusedGroups: true,
  })

  const doc = yaml.load(out) as { 'proxy-groups': Array<Record<string, unknown>> }
  assert.deepStrictEqual(
    doc['proxy-groups'].map((g) => g.name),
    ['Second', 'First']
  )
  assert.strictEqual(doc['proxy-groups'][0]['include-all'], true)
  // include-all: true 且无 proxies/use 时不应强填 DIRECT
  assert.strictEqual('proxies' in doc['proxy-groups'][0], false)
  // First 移除 icon 后不再包含 icon
  assert.strictEqual('icon' in doc['proxy-groups'][1], false)
}

// 4. 校验错误拦截 + 同名节点告警 + 删除被规则引用分组告警
{
  const emptyRes = parseProxyGroupsYaml('', {
    nodes: [n1],
    subscriptions: [],
    prevNodeMapping: { Proxy: [n1] },
    prevGroupMeta: { Proxy: { type: 'select' } },
    rules: [{ type: 'MATCH', value: '', target: 'Proxy' }],
  })
  assert.strictEqual(emptyRes.ok, true)
  if (emptyRes.ok) {
    assert.deepStrictEqual(emptyRes.nodeMapping, {})
    assert.ok(emptyRes.warnings.some((w) => w.includes('Proxy')))
  }

  // 环路检测
  const cycleRes = parseProxyGroupsYaml(
    `- name: A\n  type: select\n  proxies: [B]\n- name: B\n  type: select\n  proxies: [A]`,
    { nodes: [], subscriptions: [], prevNodeMapping: {}, prevGroupMeta: {} }
  )
  assert.strictEqual(cycleRes.ok, false)
  if (!cycleRes.ok) assert.ok(cycleRes.error.includes('循环'))

  // 重名分组
  assert.strictEqual(
    parseProxyGroupsYaml(
      `- name: A\n  type: select\n- name: A\n  type: select`,
      { nodes: [], subscriptions: [], prevNodeMapping: {}, prevGroupMeta: {} }
    ).ok,
    false
  )

  // 保留名分组
  assert.strictEqual(
    parseProxyGroupsYaml(`- name: DIRECT\n  type: select`, {
      nodes: [],
      subscriptions: [],
      prevNodeMapping: {},
      prevGroupMeta: {},
    }).ok,
    false
  )

  // 不存在的节点名
  const missingNode = parseProxyGroupsYaml(
    `- name: Proxy\n  type: select\n  proxies: [不存在节点]`,
    { nodes: [n1], subscriptions: [], prevNodeMapping: {}, prevGroupMeta: {} }
  )
  assert.strictEqual(missingNode.ok, false)

  // 不存在或已禁用的订阅
  const missingSub = parseProxyGroupsYaml(
    `- name: Proxy\n  type: select\n  use: [禁用机场]`,
    { nodes: [], subscriptions: [subDisabled], prevNodeMapping: {}, prevGroupMeta: {} }
  )
  assert.strictEqual(missingSub.ok, false)

  // 非法正则 & 非法 interval（含 boolean 隐式转换）
  assert.strictEqual(
    parseProxyGroupsYaml(
      `- name: Proxy\n  type: select\n  filter: "([unclosed"`,
      { nodes: [], subscriptions: [], prevNodeMapping: {}, prevGroupMeta: {} }
    ).ok,
    false
  )
  assert.strictEqual(
    parseProxyGroupsYaml(
      `- name: Auto\n  type: url-test\n  interval: true`,
      { nodes: [], subscriptions: [], prevNodeMapping: {}, prevGroupMeta: {} }
    ).ok,
    false
  )

  // 同名节点优先匹配原绑定 ID，并给出非阻塞告警
  const dupRes = parseProxyGroupsYaml(
    `- name: Proxy\n  type: select\n  proxies:\n    - 重名节点`,
    {
      nodes: [dupA, dupB],
      subscriptions: [],
      prevNodeMapping: { Proxy: [dupB] },
      prevGroupMeta: {},
    }
  )
  assert.strictEqual(dupRes.ok, true)
  if (dupRes.ok) {
    assert.strictEqual((dupRes.nodeMapping.Proxy[0] as ProxyNode).id, 'dup_b')
    assert.ok(dupRes.warnings.some((w) => w.includes('重名节点')))
  }
}

console.log('clash-proxy-groups-yaml.check.ts 全部通过')
