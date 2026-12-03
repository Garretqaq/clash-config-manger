import assert from 'node:assert'
import {
  buildNodeNameMapping,
  buildUseMapping,
  findConflictingProxyNames,
  findDuplicateProxyNames,
  formatDuplicateNamesMessage,
  validateNodeMapping,
  type NodeGroupSnapshot,
} from './config-build'
import { removeNodeFromMappingItems } from '../components/config/shared-utils'
import type { NodeMappingItem, NodeMappingValue } from './types'

// ---------- validateNodeMapping ----------
assert.deepStrictEqual(
  validateNodeMapping({
    Proxy: [
      'n1',
      { type: 'group', name: 'Auto' },
      { type: 'nodeGroup', id: 'g1' },
      { type: 'subscription', id: 'sub1' },
    ],
  }),
  {
    Proxy: [
      'n1',
      { type: 'group', name: 'Auto' },
      { type: 'nodeGroup', id: 'g1' },
      { type: 'subscription', id: 'sub1' },
    ],
  }
)
// 缺少 id 的整组引用或订阅引用非法
assert.strictEqual(validateNodeMapping({ Proxy: [{ type: 'nodeGroup' }] }), null)
assert.strictEqual(validateNodeMapping({ Proxy: [{ type: 'subscription' }] }), null)
// 空 id 非法
assert.strictEqual(validateNodeMapping({ Proxy: [{ type: 'nodeGroup', id: '  ' }] }), null)
assert.strictEqual(validateNodeMapping({ Proxy: [{ type: 'subscription', id: '  ' }] }), null)
// 未知类型非法
assert.strictEqual(validateNodeMapping({ Proxy: [{ type: 'unknown', id: 'g1' }] }), null)
// 非对象非法
assert.strictEqual(validateNodeMapping(null), null)

// ---------- buildNodeNameMapping ----------
const nodeNames = new Map([
  ['n1', '香港 01'],
  ['n2', '香港 02'],
  ['n3', '日本 01'],
  ['n4', '美国 01'],
])
const nodeGroups = new Map<string, NodeGroupSnapshot>([
  ['g1', { id: 'g1', name: '机场A', nodes: [{ id: 'n1', name: '香港 01' }, { id: 'n2', name: '香港 02' }] }],
  ['g2', { id: 'g2', name: '机场B', nodes: [{ id: 'n3', name: '日本 01' }] }],
])

const mapping: Record<string, NodeMappingItem[]> = {
  Proxy: [{ type: 'nodeGroup', id: 'g1' }, { type: 'nodeGroup', id: 'g2' }, 'n4'],
  Auto: ['n4', { type: 'nodeGroup', id: 'g1' }],
}

const expanded = buildNodeNameMapping(mapping, nodeNames, nodeGroups)

// 整组按分组内顺序展开，单节点按原位置追加
assert.deepStrictEqual(expanded.Proxy, ['香港 01', '香港 02', '日本 01', '美国 01'])
// 同一节点既被单独选中、又被整组带入：按节点 id 去重，保留首次出现的位置
assert.deepStrictEqual(expanded.Auto, ['美国 01', '香港 01', '香港 02'])

// 失效的分组引用直接跳过，不影响同组其它成员
assert.deepStrictEqual(
  buildNodeNameMapping({ Proxy: [{ type: 'nodeGroup', id: 'gone' }, 'n1'] }, nodeNames, nodeGroups),
  { Proxy: ['香港 01'] }
)

// 节点已被删除时跳过
assert.deepStrictEqual(
  buildNodeNameMapping({ Proxy: ['missing', 'n1'] }, nodeNames, nodeGroups),
  { Proxy: ['香港 01'] }
)

// YAML 嵌套分组保持原样（它引用的是 proxy-group 名，不是节点）
assert.deepStrictEqual(
  buildNodeNameMapping({ Proxy: [{ type: 'group', name: 'Auto' }, 'n1'] }, nodeNames, nodeGroups),
  { Proxy: ['Auto', '香港 01'] }
)

// 远程订阅代理集不进入 nodeNameMapping，而是通过 buildUseMapping 进入 use（保序去重）
assert.deepStrictEqual(
  buildNodeNameMapping(
    { Proxy: [{ type: 'subscription', id: 'sub1' }, 'n1'] },
    nodeNames,
    nodeGroups
  ),
  { Proxy: ['香港 01'] }
)
assert.deepStrictEqual(
  buildUseMapping(
    {
      Proxy: [
        { type: 'subscription', id: 'sub1' },
        { type: 'subscription', id: 'sub2' },
        { type: 'subscription', id: 'sub1' },
        'n1',
      ],
    },
    new Map([
      ['sub1', '机场A'],
      ['sub2', '机场B'],
    ])
  ),
  { Proxy: ['机场A', '机场B'] }
)

// ---------- findConflictingProxyNames ----------
assert.deepStrictEqual(
  findConflictingProxyNames(
    [{ name: 'Proxy' }, { name: 'DIRECT' }, { name: '香港 01' }],
    ['Proxy', 'Auto']
  ),
  ['Proxy', 'DIRECT']
)

// ---------- removeNodeFromMappingItems 回归校验（删单节点不清空分组级条目） ----------
{
  const items: NodeMappingValue[] = [
    { type: 'group', name: 'Auto' },
    { type: 'subscription', id: 'sub1', name: '机场A', proxyMode: 'direct' },
    { type: 'nodeGroup', id: 'g1', name: '分组1', nodes: [] },
    {
      id: 'n1',
      name: '节点1',
      type: 'ss',
      server: '1.1.1.1',
      port: 443,
      config: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    },
    {
      id: 'n2',
      name: '节点2',
      type: 'ss',
      server: '1.1.1.2',
      port: 443,
      config: {},
      createdAt: new Date(),
      updatedAt: new Date(),
    },
  ]
  const next = removeNodeFromMappingItems(items, 'n1')
  assert.strictEqual(next.length, 4)
  assert.deepStrictEqual(
    next.map((item) =>
      item.type === 'group' || item.type === 'subscription' || item.type === 'nodeGroup'
        ? item.type
        : (item as { id: string }).id
    ),
    ['group', 'subscription', 'nodeGroup', 'n2']
  )
}

// ---------- findDuplicateProxyNames ----------
assert.deepStrictEqual(findDuplicateProxyNames([{ name: 'A' }, { name: 'B' }]), [])
assert.deepStrictEqual(
  findDuplicateProxyNames([{ name: '香港 01' }, { name: 'B' }, { name: '香港 01' }]),
  ['香港 01']
)

const message = formatDuplicateNamesMessage([{ name: '香港 01', sources: ['机场A - 默认', '机场B - 默认'] }])
assert.ok(message.includes('「香港 01」（机场A - 默认、机场B - 默认）'))
assert.ok(message.includes('节点名重复'))
// 无来源信息时（例如节点没有分组归属）仍能正常输出
assert.ok(formatDuplicateNamesMessage([{ name: 'X', sources: [] }]).includes('「X」'))

const manyNames = formatDuplicateNamesMessage(
  ['a', 'b', 'c', 'd', 'e', 'f'].map((name) => ({ name, sources: [] }))
)
assert.ok(manyNames.includes('等 6 个'))
assert.ok(!manyNames.includes('「f」'))

console.log('config-build.check.ts 全部通过')
