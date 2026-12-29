import assert from 'node:assert'
import yaml from 'js-yaml'
import { ClashGenerator } from './clash-generator'
import {
  buildNodeNameMapping,
  buildUseMapping,
  findConflictingProxyNames,
  findDuplicateProxyNames,
  formatDuplicateNamesMessage,
  validateNodeMapping,
  type NodeGroupSnapshot,
} from './config-build'
import type { Active, ClientRect, DragEndEvent, DroppableContainer } from '@dnd-kit/core'
import {
  configDndCollisionDetection,
  createHandleDragEnd,
  removeNodeFromMappingItems,
  reorderNodeMapping,
} from '../components/config/shared-utils'
import type { NodeMappingItem, NodeMappingValue, ProxyNode } from './types'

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
// 多链接直连订阅展开为多个 provider key（保序去重）
assert.deepStrictEqual(
  buildUseMapping(
    {
      Proxy: [
        { type: 'subscription', id: 'subMulti' },
        { type: 'subscription', id: 'subSingle' },
        { type: 'subscription', id: 'subMulti' },
      ],
    },
    new Map<string, string | string[]>([
      ['subMulti', ['机场M-1', '机场M-2', '机场M-1']],
      ['subSingle', '机场S'],
    ])
  ),
  { Proxy: ['机场M-1', '机场M-2', '机场S'] }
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

// ---------- reorderNodeMapping 与生成顺序端到端回归校验 ----------
{
  const initial: Record<string, NodeMappingItem[]> = {
    Proxy: [{ type: 'group', name: 'Auto' }, 'n1'],
    Auto: [{ type: 'nodeGroup', id: 'g1' }],
    Fallback: ['n3'],
    DirectGate: ['n4'],
  }

  // 1. 正常重排：末尾移到首位、相邻互换、首位移到中间
  const tailToHead = reorderNodeMapping(initial, 3, 0)
  assert.deepStrictEqual(Object.keys(tailToHead), ['DirectGate', 'Proxy', 'Auto', 'Fallback'])
  assert.strictEqual(tailToHead.Proxy, initial.Proxy)
  assert.strictEqual(tailToHead.Auto, initial.Auto)
  assert.strictEqual(tailToHead.Fallback, initial.Fallback)
  assert.strictEqual(tailToHead.DirectGate, initial.DirectGate)

  const adjacentSwap = reorderNodeMapping(initial, 0, 1)
  assert.deepStrictEqual(Object.keys(adjacentSwap), ['Auto', 'Proxy', 'Fallback', 'DirectGate'])

  const headToMiddle = reorderNodeMapping(initial, 0, 2)
  assert.deepStrictEqual(Object.keys(headToMiddle), ['Auto', 'Fallback', 'Proxy', 'DirectGate'])

  // 2. 边界输入应返回原对象引用
  assert.strictEqual(reorderNodeMapping(initial, 1, 1), initial)
  assert.strictEqual(reorderNodeMapping(initial, -1, 0), initial)
  assert.strictEqual(reorderNodeMapping(initial, 0, -1), initial)
  assert.strictEqual(reorderNodeMapping(initial, 4, 0), initial)
  assert.strictEqual(reorderNodeMapping(initial, 0, 4), initial)
  assert.strictEqual(reorderNodeMapping(initial, 0.5, 1), initial)
  assert.strictEqual(reorderNodeMapping(initial, 0, Number.NaN), initial)

  // 3. 串联保存反序列化 -> 校验 -> 展开 -> ClashGenerator.generate，确认 YAML proxy-groups 顺序一致
  const serialized = JSON.stringify(headToMiddle)
  const parsedMapping = validateNodeMapping(JSON.parse(serialized))
  assert.ok(parsedMapping)
  assert.deepStrictEqual(Object.keys(parsedMapping), ['Auto', 'Fallback', 'Proxy', 'DirectGate'])

  const expandedReordered = buildNodeNameMapping(parsedMapping, nodeNames, nodeGroups)
  const template = `proxies: []
proxy-groups:
  - name: Proxy
    type: select
    proxies: [DIRECT]
  - name: Auto
    type: url-test
    proxies: [DIRECT]
  - name: Fallback
    type: fallback
    proxies: [DIRECT]
  - name: DirectGate
    type: select
    proxies: [DIRECT]
`
  const generatedYaml = ClashGenerator.generate({
    template,
    proxies: [],
    nodeMapping: expandedReordered,
    removeUnusedGroups: true,
  })
  const doc = yaml.load(generatedYaml) as {
    'proxy-groups': Array<{ name: string; proxies?: string[] }>
  }
  assert.deepStrictEqual(
    doc['proxy-groups'].map((g) => g.name),
    ['Auto', 'Fallback', 'Proxy', 'DirectGate']
  )
  assert.deepStrictEqual(doc['proxy-groups'][0].proxies, ['香港 01', '香港 02'])
  assert.deepStrictEqual(doc['proxy-groups'][2].proxies, ['Auto', '香港 01'])
}

// ---------- configDndCollisionDetection 碰撞检测回归校验 ----------
{
  const makeNode = (id: string, name: string): ProxyNode => ({
    id,
    name,
    type: 'ss',
    server: '1.1.1.1',
    port: 443,
    config: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  const makeRect = (left: number, top: number, right: number, bottom: number): ClientRect => ({
    left,
    top,
    right,
    bottom,
    width: right - left,
    height: bottom - top,
  })
  const makeDroppable = (
    id: string,
    rect: ClientRect,
    data: Record<string, unknown>
  ): DroppableContainer => ({
    id,
    key: id,
    data: { current: data },
    disabled: false,
    node: { current: null },
    rect: { current: rect },
  })
  const makeActive = (id: string, data: Record<string, unknown>, initialRect: ClientRect): Active => ({
    id,
    data: { current: data },
    rect: { current: { initial: initialRect, translated: initialRect } },
  })

  const nodeA1 = makeNode('n1', '香港 01')
  const nodeA2 = makeNode('n2', '香港 02')
  const nodeB3 = makeNode('n3', '日本 01')

  const poolRect = makeRect(20, 100, 320, 800)
  const groupCRect = makeRect(680, 100, 980, 220) // center: (830, 160)
  const groupARect = makeRect(360, 240, 660, 480) // center: (510, 360)
  const groupBRect = makeRect(680, 240, 980, 740) // center: (830, 490)
  const sortA1Rect = makeRect(372, 300, 648, 334)
  const sortA2Rect = makeRect(372, 340, 648, 374) // 与 sortA1Rect 间隔 6px (y=334..340)
  const sortB3Rect = makeRect(692, 300, 968, 334)

  const containers: DroppableContainer[] = [
    makeDroppable('config-node-pool', poolRect, { isPool: true }),
    makeDroppable('config-group-GroupC', groupCRect, { groupName: 'GroupC', isGroupContainer: true }),
    makeDroppable('config-group-GroupA', groupARect, { groupName: 'GroupA', isGroupContainer: true }),
    makeDroppable('config-group-GroupB', groupBRect, { groupName: 'GroupB', isGroupContainer: true }),
    makeDroppable('sort-GroupA-n1', sortA1Rect, { node: nodeA1, groupName: 'GroupA', fromGroup: true }),
    makeDroppable('sort-GroupA-n2', sortA2Rect, { node: nodeA2, groupName: 'GroupA', fromGroup: true }),
    makeDroppable('sort-GroupB-n3', sortB3Rect, { node: nodeB3, groupName: 'GroupB', fromGroup: true }),
  ]
  const droppableRects = new Map<string, ClientRect>(
    containers.map((c) => [String(c.id), c.rect.current as ClientRect])
  )

  const runCollision = (
    active: Active,
    pointerCoordinates: { x: number; y: number } | null,
    collisionRect: ClientRect
  ) =>
    configDndCollisionDetection({
      active,
      collisionRect,
      droppableRects,
      droppableContainers: containers,
      pointerCoordinates,
    })

  // 1-5: 拖拽分组卡片 GroupB（其左上角手柄位于 (700, 260)，距 GroupC 中心更近）
  const activeGroupB = makeActive(
    'group-card-GroupB',
    { isGroupCard: true, groupName: 'GroupB' },
    makeRect(692, 252, 708, 268)
  )
  // 1) 空白区（列间隙、左上方空位、卡片下方空白）应返回空
  assert.deepStrictEqual(runCollision(activeGroupB, { x: 670, y: 350 }, makeRect(662, 342, 678, 358)), [])
  assert.deepStrictEqual(runCollision(activeGroupB, { x: 400, y: 150 }, makeRect(392, 142, 408, 158)), [])
  assert.deepStrictEqual(runCollision(activeGroupB, { x: 800, y: 780 }, makeRect(792, 772, 808, 788)), [])
  // 2) 刚起拖仍在自身左上角手柄位置（虽几何上离 GroupC 更近）应返回空
  assert.deepStrictEqual(runCollision(activeGroupB, { x: 700, y: 260 }, makeRect(692, 252, 708, 268)), [])
  // 3) 拖到 GroupA 内部节点行上，应稳定命中 GroupA 容器本身而非 sort-GroupA-n1
  const hitGroupA = runCollision(activeGroupB, { x: 500, y: 315 }, makeRect(492, 307, 508, 323))
  assert.strictEqual(hitGroupA[0]?.id, 'config-group-GroupA')
  // 4) 拖到左侧节点池应返回空
  assert.deepStrictEqual(runCollision(activeGroupB, { x: 150, y: 300 }, makeRect(142, 292, 158, 308)), [])
  // 5) 键盘拖拽（pointerCoordinates: null）：空白区返回空，与 GroupA 相交时命中 GroupA
  assert.deepStrictEqual(runCollision(activeGroupB, null, makeRect(700, 760, 716, 776)), [])
  assert.strictEqual(
    runCollision(activeGroupB, null, makeRect(500, 310, 516, 326))[0]?.id,
    'config-group-GroupA'
  )

  // 6: 左侧节点 / 订阅 / 节点池整组拖入分组
  const leftActives: Active[] = [
    makeActive('pool-node-n1', { node: nodeA1 }, makeRect(40, 200, 280, 230)),
    makeActive(
      'pool-sub-s1',
      { subscriptionProvider: { type: 'subscription', id: 's1', name: '机场A', proxyMode: 'direct' } },
      makeRect(40, 150, 280, 185)
    ),
    makeActive(
      'pool-group-g1',
      { nodeGroup: { type: 'nodeGroup', id: 'g1', name: '分组1', nodes: [nodeA1] } },
      makeRect(260, 200, 280, 220)
    ),
  ]
  for (const leftActive of leftActives) {
    assert.deepStrictEqual(runCollision(leftActive, { x: 670, y: 350 }, makeRect(662, 342, 678, 358)), [])
    assert.deepStrictEqual(runCollision(leftActive, { x: 150, y: 300 }, makeRect(142, 292, 158, 308)), [])
    assert.strictEqual(
      runCollision(leftActive, { x: 500, y: 315 }, makeRect(492, 307, 508, 323))[0]?.id,
      'config-group-GroupA'
    )
  }

  // 7: 拖拽 GroupA 内已有节点（fromGroup: true）
  const activeGroupANode = makeActive(
    'sort-GroupA-n1',
    { node: nodeA1, groupName: 'GroupA', fromGroup: true },
    sortA1Rect
  )
  // 空白区与其他分组 GroupB 上返回空
  assert.deepStrictEqual(runCollision(activeGroupANode, { x: 670, y: 350 }, makeRect(662, 342, 678, 358)), [])
  assert.deepStrictEqual(runCollision(activeGroupANode, { x: 800, y: 315 }, makeRect(792, 307, 808, 323)), [])
  // 拖到左侧节点池命中 config-node-pool
  assert.strictEqual(
    runCollision(activeGroupANode, { x: 150, y: 300 }, makeRect(142, 292, 158, 308))[0]?.id,
    'config-node-pool'
  )
  // 拖到同组节点 sort-GroupA-n2 上命中 sort-GroupA-n2
  assert.strictEqual(
    runCollision(activeGroupANode, { x: 500, y: 355 }, makeRect(372, 338, 648, 372))[0]?.id,
    'sort-GroupA-n2'
  )
  // 拖到同组 n1 与 n2 之间 6px 间隙内（仍在 GroupA 内）应回落吸附同组节点而非跨组或落空
  const gapHit = runCollision(activeGroupANode, { x: 500, y: 337 }, makeRect(372, 332, 648, 366))
  assert.ok(gapHit[0]?.id === 'sort-GroupA-n1' || gapHit[0]?.id === 'sort-GroupA-n2')
  // 键盘排序（pointerCoordinates: null）仍在 GroupA 内命中同组节点
  const keyboardSortHit = runCollision(activeGroupANode, null, makeRect(372, 338, 648, 372))
  assert.ok(keyboardSortHit[0]?.id === 'sort-GroupA-n1' || keyboardSortHit[0]?.id === 'sort-GroupA-n2')
}

// ---------- createHandleDragEnd 落位反馈回归校验 ----------
{
  const makeNode = (id: string, name: string): ProxyNode => ({
    id,
    name,
    type: 'ss',
    server: '1.1.1.1',
    port: 443,
    config: {},
    createdAt: new Date(),
    updatedAt: new Date(),
  })

  const n1 = makeNode('n1', '香港 01')
  const n2 = makeNode('n2', '香港 02')

  let state: Record<string, NodeMappingValue[]> = {
    Proxy: [],
    Auto: [],
    CycleChild: [{ type: 'group', name: 'Proxy' }],
  }
  const setState: React.Dispatch<React.SetStateAction<Record<string, NodeMappingValue[]>>> = (
    updater
  ) => {
    state = typeof updater === 'function' ? updater(state) : updater
  }

  const makeEvent = (
    activeData: Record<string, unknown>,
    overData: Record<string, unknown> | null
  ): DragEndEvent =>
    ({
      active: { id: 'active', data: { current: activeData } },
      over: overData ? { id: 'over', data: { current: overData } } : null,
    }) as unknown as DragEndEvent

  const runEnd = (
    activeData: Record<string, unknown>,
    overData: Record<string, unknown> | null
  ) => createHandleDragEnd(state, setState)(makeEvent(activeData, overData))

  // 1) over 为 null 时取消
  assert.deepStrictEqual(runEnd({ node: n1 }, null), { outcome: 'cancelled' })

  // 2) 分组卡片拖回自身视为取消
  assert.deepStrictEqual(
    runEnd({ isGroupCard: true, groupName: 'Auto' }, { groupName: 'Auto', isGroupContainer: true }),
    { outcome: 'cancelled' }
  )

  // 3) 分组卡片嵌套到另一分组返回 landed
  assert.deepStrictEqual(
    runEnd({ isGroupCard: true, groupName: 'Auto' }, { groupName: 'Proxy', isGroupContainer: true }),
    { outcome: 'landed', targetGroup: 'Proxy', itemKey: 'group:Auto' }
  )

  // 4) 重复嵌套与循环引用返回 cancelled
  assert.deepStrictEqual(
    runEnd({ isGroupCard: true, groupName: 'Auto' }, { groupName: 'Proxy', isGroupContainer: true }),
    { outcome: 'cancelled' }
  )
  assert.deepStrictEqual(
    runEnd(
      { isGroupCard: true, groupName: 'Proxy' },
      { groupName: 'CycleChild', isGroupContainer: true }
    ),
    { outcome: 'cancelled' }
  )

  // 5) 左侧节点拖入分组返回 landed，重复拖入返回 cancelled
  assert.deepStrictEqual(
    runEnd({ node: n1 }, { groupName: 'Proxy', isGroupContainer: true }),
    { outcome: 'landed', targetGroup: 'Proxy', itemKey: 'node:n1' }
  )
  assert.deepStrictEqual(
    runEnd({ node: n1 }, { groupName: 'Proxy', isGroupContainer: true }),
    { outcome: 'cancelled' }
  )
  assert.deepStrictEqual(
    runEnd({ node: n2 }, { groupName: 'Proxy', isGroupContainer: true }),
    { outcome: 'landed', targetGroup: 'Proxy', itemKey: 'node:n2' }
  )

  // 6) 分组内节点同组重排返回 reordered，落回原位返回 cancelled
  assert.deepStrictEqual(
    runEnd(
      { node: n1, groupName: 'Proxy', fromGroup: true },
      { node: n2, groupName: 'Proxy', fromGroup: true }
    ),
    { outcome: 'reordered', targetGroup: 'Proxy', itemKey: 'node:n1' }
  )
  assert.deepStrictEqual(
    runEnd(
      { node: n1, groupName: 'Proxy', fromGroup: true },
      { node: n1, groupName: 'Proxy', fromGroup: true }
    ),
    { outcome: 'cancelled' }
  )

  // 7) 分组内节点拖回节点池返回 landed + targetPool
  assert.deepStrictEqual(
    runEnd({ node: n1, groupName: 'Proxy', fromGroup: true }, { isPool: true }),
    { outcome: 'landed', targetPool: true }
  )
}

console.log('config-build.check.ts 全部通过')
