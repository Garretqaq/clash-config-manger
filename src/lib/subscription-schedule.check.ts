import assert from 'node:assert'
import {
  AUTO_SYNC_INTERVAL_PRESETS,
  DEFAULT_AUTO_SYNC_INTERVAL,
  MAX_AUTO_SYNC_INTERVAL,
  MIN_AUTO_SYNC_INTERVAL,
  computeNextSyncAt,
  formatAutoSyncIntervalLabel,
  formatSyncErrorMessage,
  isSubscriptionDueForAutoSync,
  runWithConcurrency,
  validateAutoSyncOptions,
} from './subscription-schedule-utils'
import { mappingReferencesNodes } from './node-group-references'
import type { NodeMappingItem } from './types'

// ---------- 常量 ----------
assert.strictEqual(DEFAULT_AUTO_SYNC_INTERVAL, 21600)
assert.strictEqual(MIN_AUTO_SYNC_INTERVAL, 300)
assert.strictEqual(MAX_AUTO_SYNC_INTERVAL, 604800)
assert.deepStrictEqual(
  AUTO_SYNC_INTERVAL_PRESETS.map((p) => p.value),
  ['3600', '21600', '43200', '86400']
)

// ---------- validateAutoSyncOptions ----------
// 非 partial 默认值：有 URL 时默认开启自动同步，周期默认 6 小时
assert.deepStrictEqual(validateAutoSyncOptions({}, { partial: false, hasUrl: true }), {
  ok: true,
  value: { autoSync: true, syncInterval: DEFAULT_AUTO_SYNC_INTERVAL },
})
// 非 partial 无 URL（纯 YAML）：强制关闭 autoSync
assert.deepStrictEqual(
  validateAutoSyncOptions({ autoSync: true, syncInterval: 3600 }, { partial: false, hasUrl: false }),
  {
    ok: true,
    value: { autoSync: false, syncInterval: 3600 },
  }
)
// 显式关闭
assert.deepStrictEqual(
  validateAutoSyncOptions({ autoSync: false, syncInterval: '43200' }, { partial: false, hasUrl: true }),
  {
    ok: true,
    value: { autoSync: false, syncInterval: 43200 },
  }
)
// partial 不传字段时返回空对象
assert.deepStrictEqual(validateAutoSyncOptions({}, { partial: true, hasUrl: true }), {
  ok: true,
  value: {},
})
// partial 无 URL 时若传了 autoSync: true 强制为 false
assert.deepStrictEqual(validateAutoSyncOptions({ autoSync: true }, { partial: true, hasUrl: false }), {
  ok: true,
  value: { autoSync: false },
})
// 非法类型与越界值
assert.strictEqual(
  validateAutoSyncOptions({ autoSync: 'true' }, { partial: true, hasUrl: true }).ok,
  false
)
assert.strictEqual(
  validateAutoSyncOptions({ syncInterval: 299 }, { partial: true, hasUrl: true }).ok,
  false
)
assert.strictEqual(
  validateAutoSyncOptions({ syncInterval: 604801 }, { partial: true, hasUrl: true }).ok,
  false
)
assert.strictEqual(
  validateAutoSyncOptions({ syncInterval: 3600.5 }, { partial: true, hasUrl: true }).ok,
  false
)
assert.strictEqual(
  validateAutoSyncOptions({ syncInterval: '' }, { partial: true, hasUrl: true }).ok,
  false
)

// ---------- computeNextSyncAt ----------
const baseNow = new Date('2026-12-27T02:00:00.000Z')
assert.strictEqual(
  computeNextSyncAt({
    autoSync: false,
    enabled: true,
    hasUrl: true,
    syncInterval: 3600,
    now: baseNow,
  }),
  null
)
assert.strictEqual(
  computeNextSyncAt({
    autoSync: true,
    enabled: false,
    hasUrl: true,
    syncInterval: 3600,
    now: baseNow,
  }),
  null
)
assert.strictEqual(
  computeNextSyncAt({
    autoSync: true,
    enabled: true,
    hasUrl: false,
    syncInterval: 3600,
    now: baseNow,
  }),
  null
)
assert.strictEqual(
  computeNextSyncAt({
    autoSync: true,
    enabled: true,
    hasUrl: true,
    syncInterval: 21600,
    now: baseNow,
  })?.toISOString(),
  '2026-12-27T08:00:00.000Z'
)

// ---------- isSubscriptionDueForAutoSync ----------
const dueBase = {
  enabled: true,
  autoSync: true,
  url: 'https://example.com/sub',
  syncInterval: 3600,
  lastSyncAt: null as Date | null,
  nextSyncAt: null as Date | null,
}
// 禁用 / 关闭自动同步 / 空 URL（含仅空白换行）均不到期
assert.strictEqual(isSubscriptionDueForAutoSync({ ...dueBase, enabled: false }, baseNow), false)
assert.strictEqual(isSubscriptionDueForAutoSync({ ...dueBase, autoSync: false }, baseNow), false)
assert.strictEqual(isSubscriptionDueForAutoSync({ ...dueBase, url: '   ' }, baseNow), false)
assert.strictEqual(isSubscriptionDueForAutoSync({ ...dueBase, url: '  \r\n  ' }, baseNow), false)
// 多行 URL 合法到期
assert.strictEqual(
  isSubscriptionDueForAutoSync(
    { ...dueBase, url: 'https://a.example/sub\nhttps://b.example/sub' },
    baseNow
  ),
  true
)
// nextSyncAt 非空时以 nextSyncAt 为准
assert.strictEqual(
  isSubscriptionDueForAutoSync(
    { ...dueBase, nextSyncAt: new Date('2026-12-27T02:00:00.000Z') },
    baseNow
  ),
  true
)
assert.strictEqual(
  isSubscriptionDueForAutoSync(
    { ...dueBase, nextSyncAt: new Date('2026-12-27T02:00:01.000Z') },
    baseNow
  ),
  false
)
// nextSyncAt 为空且 lastSyncAt 为空 → 立即到期
assert.strictEqual(isSubscriptionDueForAutoSync(dueBase, baseNow), true)
// nextSyncAt 为空且 lastSyncAt 非空 → 按 lastSyncAt + syncInterval 判断
assert.strictEqual(
  isSubscriptionDueForAutoSync(
    { ...dueBase, lastSyncAt: new Date('2026-12-27T01:00:00.000Z') },
    baseNow
  ),
  true
)
assert.strictEqual(
  isSubscriptionDueForAutoSync(
    { ...dueBase, lastSyncAt: new Date('2026-12-27T01:30:00.000Z') },
    baseNow
  ),
  false
)

// ---------- formatSyncErrorMessage ----------
assert.strictEqual(formatSyncErrorMessage(new Error('请求超时')), '请求超时')
assert.strictEqual(
  formatSyncErrorMessage(new Error('HTTP 502 Bad Gateway from https://secret.example.com/sub?token=abc123')),
  'HTTP 502 Bad Gateway from https://s***e.com/••••'
)
assert.strictEqual(
  formatSyncErrorMessage(new Error('无法解析主机: sub.example.com')),
  '无法解析主机: sub.example.com'
)
assert.strictEqual(
  formatSyncErrorMessage(new Error('SOCKS5 代理认证失败')),
  'SOCKS5 代理认证失败'
)
assert.strictEqual(
  formatSyncErrorMessage(new Error('YAML 根节点必须是配置对象')),
  'YAML 根节点必须是配置对象'
)
assert.strictEqual(
  formatSyncErrorMessage(new Error('ECONNRESET socket hang up at 10.0.0.5:443')),
  '拉取或解析订阅失败，请检查订阅链接'
)
assert.strictEqual(
  formatSyncErrorMessage(new Error(`同步中止：${'错误'.repeat(200)}`)).length,
  300
)
assert.strictEqual(
  formatSyncErrorMessage('未知错误对象'),
  '拉取或解析订阅失败，请检查订阅链接'
)

// ---------- formatAutoSyncIntervalLabel ----------
assert.strictEqual(formatAutoSyncIntervalLabel(undefined), '6h')
assert.strictEqual(formatAutoSyncIntervalLabel(300), '5m')
assert.strictEqual(formatAutoSyncIntervalLabel(3600), '1h')
assert.strictEqual(formatAutoSyncIntervalLabel(21600), '6h')
assert.strictEqual(formatAutoSyncIntervalLabel(86400), '24h')
assert.strictEqual(formatAutoSyncIntervalLabel(3660), '61m')
assert.strictEqual(formatAutoSyncIntervalLabel(305), '305s')

// ---------- mappingReferencesNodes ----------
const testMapping: Record<string, NodeMappingItem[]> = {
  Proxy: [
    'node-1',
    { type: 'group', name: 'Auto' },
    { type: 'nodeGroup', id: 'g-1' },
    { type: 'subscription', id: 'sub-1' },
  ],
  Fallback: ['node-2'],
}
assert.strictEqual(mappingReferencesNodes(testMapping, new Set(['node-1'])), true)
assert.strictEqual(mappingReferencesNodes(testMapping, new Set(['node-2'])), true)
assert.strictEqual(mappingReferencesNodes(testMapping, new Set(['node-3'])), false)
// 不能把 group / nodeGroup / subscription 误判为单节点引用
assert.strictEqual(mappingReferencesNodes(testMapping, new Set(['Auto', 'g-1', 'sub-1'])), false)
assert.strictEqual(mappingReferencesNodes(testMapping, new Set()), false)

// ---------- runWithConcurrency ----------
void (async () => {
  const items = [1, 2, 3, 4, 5]
  let active = 0
  let peak = 0
  const out = await runWithConcurrency(items, 2, async (n) => {
    active += 1
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 10))
    active -= 1
    return n * 10
  })
  assert.deepStrictEqual(out, [10, 20, 30, 40, 50])
  assert.ok(peak <= 2, `并发度不应超过 2，实际为 ${peak}`)
  assert.deepStrictEqual(await runWithConcurrency([], 2, async (n) => n), [])
  console.log('subscription-schedule.check.ts 全部通过')
})()
