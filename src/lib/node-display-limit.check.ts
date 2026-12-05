import assert from 'node:assert'
import {
  GROUP_CARD_LOAD_MORE_STEP,
  GROUP_CARD_MAX_VISIBLE,
  NODE_POOL_LOAD_MORE_STEP,
  NODE_POOL_MAX_VISIBLE,
  computeNextVisibleLimit,
  resolveVisibleNodes,
} from './node-display-limit'

function makeList(count: number): number[] {
  return Array.from({ length: count }, (_, i) => i + 1)
}

// 1. 默认常量检查
assert.strictEqual(NODE_POOL_MAX_VISIBLE, 12)
assert.strictEqual(NODE_POOL_LOAD_MORE_STEP, 24)
assert.strictEqual(GROUP_CARD_MAX_VISIBLE, 6)
assert.strictEqual(GROUP_CARD_LOAD_MORE_STEP, 20)

// 2. 空列表与未超上限场景：不显示展开/收起按钮，直接返回原数组
{
  const empty = resolveVisibleNodes([], 6, 6)
  assert.deepStrictEqual(empty, {
    visibleItems: [],
    visibleCount: 0,
    totalCount: 0,
    hiddenCount: 0,
    isExpanded: false,
    canExpand: false,
    canCollapse: false,
  })

  const exactList = makeList(6)
  const exact = resolveVisibleNodes(exactList, 6, 6)
  assert.strictEqual(exact.visibleItems, exactList)
  assert.strictEqual(exact.visibleCount, 6)
  assert.strictEqual(exact.hiddenCount, 0)
  assert.strictEqual(exact.isExpanded, false)
  assert.strictEqual(exact.canExpand, false)
  assert.strictEqual(exact.canCollapse, false)

  // 即使之前已展开全部（limit=null），列表缩减到 <= maxVisible 后也不显示收起按钮
  const shrunk = resolveVisibleNodes(exactList, null, 6)
  assert.strictEqual(shrunk.isExpanded, false)
  assert.strictEqual(shrunk.canExpand, false)
  assert.strictEqual(shrunk.canCollapse, false)
}

// 3. 初始折叠、分步展开更多直至完全展开
{
  const items = makeList(50)
  const s0 = resolveVisibleNodes(items, 6, 6)
  assert.deepStrictEqual(s0.visibleItems, [1, 2, 3, 4, 5, 6])
  assert.strictEqual(s0.visibleCount, 6)
  assert.strictEqual(s0.totalCount, 50)
  assert.strictEqual(s0.hiddenCount, 44)
  assert.strictEqual(s0.isExpanded, false)
  assert.strictEqual(s0.canExpand, true)
  assert.strictEqual(s0.canCollapse, false)

  const limit1 = computeNextVisibleLimit(6, items.length, 6, 20)
  assert.strictEqual(limit1, 26)
  const s1 = resolveVisibleNodes(items, limit1, 6)
  assert.strictEqual(s1.visibleCount, 26)
  assert.strictEqual(s1.hiddenCount, 24)
  assert.strictEqual(s1.isExpanded, true)
  assert.strictEqual(s1.canExpand, true)
  assert.strictEqual(s1.canCollapse, true)

  const limit2 = computeNextVisibleLimit(limit1, items.length, 6, 20)
  assert.strictEqual(limit2, 46)
  const s2 = resolveVisibleNodes(items, limit2, 6)
  assert.strictEqual(s2.visibleCount, 46)
  assert.strictEqual(s2.hiddenCount, 4)
  assert.strictEqual(s2.canExpand, true)
  assert.strictEqual(s2.canCollapse, true)

  const limit3 = computeNextVisibleLimit(limit2, items.length, 6, 20)
  assert.strictEqual(limit3, null)
  const s3 = resolveVisibleNodes(items, limit3, 6)
  assert.strictEqual(s3.visibleItems, items)
  assert.strictEqual(s3.visibleCount, 50)
  assert.strictEqual(s3.hiddenCount, 0)
  assert.strictEqual(s3.isExpanded, true)
  assert.strictEqual(s3.canExpand, false)
  assert.strictEqual(s3.canCollapse, true)
}

// 4. 展开后删除节点导致总数缩小但仍大于上限：应截断至当前总数，且可收起不可再展开
{
  const reduced = makeList(20)
  const slice = resolveVisibleNodes(reduced, 26, 6)
  assert.strictEqual(slice.visibleItems, reduced)
  assert.strictEqual(slice.visibleCount, 20)
  assert.strictEqual(slice.hiddenCount, 0)
  assert.strictEqual(slice.isExpanded, true)
  assert.strictEqual(slice.canExpand, false)
  assert.strictEqual(slice.canCollapse, true)
}

// 5. 非法上限 / 步进 / limit 兜底处理
{
  const items = makeList(10)
  const badMax = resolveVisibleNodes(items, 0, -5)
  assert.strictEqual(badMax.visibleCount, 1)
  assert.strictEqual(badMax.hiddenCount, 9)

  const nanLimit = resolveVisibleNodes(items, Number.NaN, 4)
  assert.strictEqual(nanLimit.visibleCount, 4)
  assert.strictEqual(nanLimit.hiddenCount, 6)

  assert.strictEqual(computeNextVisibleLimit(null, 10, 6, 20), null)
  assert.strictEqual(computeNextVisibleLimit(-3, 10, 4, 0), 5)
  assert.strictEqual(computeNextVisibleLimit(Number.NaN, 10, 4, 3), 7)
  assert.strictEqual(computeNextVisibleLimit(7, 10, 4, 3), null)
}

console.log('node-display-limit.check.ts 全部通过')
