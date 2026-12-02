import assert from 'node:assert'
import {
  buildNodeNameMapping,
  findDuplicateProxyNames,
  formatDuplicateNamesMessage,
  validateNodeMapping,
  type NodeGroupSnapshot,
} from './config-build'
import type { NodeMappingItem } from './types'

// ---------- validateNodeMapping ----------
assert.deepStrictEqual(
  validateNodeMapping({
    Proxy: ['n1', { type: 'group', name: 'Auto' }, { type: 'nodeGroup', id: 'g1' }],
  }),
  { Proxy: ['n1', { type: 'group', name: 'Auto' }, { type: 'nodeGroup', id: 'g1' }] }
)
// 缺少 id 的整组引用非法
assert.strictEqual(validateNodeMapping({ Proxy: [{ type: 'nodeGroup' }] }), null)
// 空 id 非法
assert.strictEqual(validateNodeMapping({ Proxy: [{ type: 'nodeGroup', id: '  ' }] }), null)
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

// ---------- findDuplicateProxyNames ----------
assert.deepStrictEqual(findDuplicateProxyNames([{ name: 'A' }, { name: 'B' }]), [])
assert.deepStrictEqual(
  findDuplicateProxyNames([{ name: '香港 01' }, { name: 'B' }, { name: '香港 01' }]),
  ['香港 01']
)

const message = formatDuplicateNamesMessage(['香港 01'])
assert.ok(message.includes('「香港 01」'))
assert.ok(message.includes('节点名重复'))

const manyNames = formatDuplicateNamesMessage(['a', 'b', 'c', 'd', 'e', 'f'])
assert.ok(manyNames.includes('等 6 个'))
assert.ok(!manyNames.includes('「f」'))

console.log('config-build.check.ts 全部通过')
