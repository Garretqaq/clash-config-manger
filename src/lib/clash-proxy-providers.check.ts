import assert from 'node:assert'
import yaml from 'js-yaml'
import { ClashGenerator } from './clash-generator'
import {
  applyProxyFiltersAndPrefix,
  buildProxyProvidersMap,
  compileClashRegex,
  extractRelayBaseUrlFromContent,
  parseProxyGroupMeta,
  sanitizeProxyProvidersInYaml,
  validateProxyGroupMeta,
  type SubscriptionProviderInput,
} from './clash-proxy-providers'

// ---------- compileClashRegex ----------
{
  const ci = compileClashRegex('(?i)hk|hong\\s?kong')
  assert.strictEqual(ci.ok, true)
  if (ci.ok) {
    assert.strictEqual(ci.regex.test('HK 01'), true)
    assert.strictEqual(ci.regex.test('HongKong'), true)
    assert.strictEqual(ci.regex.test('JP 01'), false)
  }

  const multi = compileClashRegex('(?im)^sg')
  assert.strictEqual(multi.ok, true)
  if (multi.ok) {
    assert.strictEqual(multi.regex.test('line1\nSG-01'), true)
  }

  const plain = compileClashRegex('^日本-\\d+$')
  assert.strictEqual(plain.ok, true)
  if (plain.ok) {
    assert.strictEqual(plain.regex.test('日本-01'), true)
  }

  const invalid = compileClashRegex('([unclosed')
  assert.strictEqual(invalid.ok, false)
}

// ---------- applyProxyFiltersAndPrefix ----------
{
  const input = [
    { name: '香港 01', server: '1.1.1.1' },
    { name: '剩余流量：100GB', server: '1.1.1.2' },
    { name: '日本 01', server: '1.1.1.3' },
    { name: '香港 01', server: '1.1.1.4' },
  ]

  // 包含 + 排除 + 前缀（保留末尾空格）+ 中转重名消歧
  const filtered = applyProxyFiltersAndPrefix(input, {
    filter: '(?i)香港|日本|流量',
    excludeFilter: '(?i)流量|到期',
    namePrefix: '[机场A] ',
    dedupeNames: true,
  })
  assert.deepStrictEqual(
    filtered.map((p) => p.name),
    ['[机场A] 香港 01', '[机场A] 日本 01', '[机场A] 香港 01 2']
  )

  // 非法正则时安全忽略过滤，不崩溃
  const safeFallback = applyProxyFiltersAndPrefix(input.slice(0, 2), {
    filter: '[broken',
    excludeFilter: '[broken',
    namePrefix: '',
  })
  assert.strictEqual(safeFallback.length, 2)
}

// ---------- buildProxyProvidersMap ----------
{
  const subs: SubscriptionProviderInput[] = [
    {
      id: 'sub_direct_1',
      name: '机场A',
      url: 'https://airport-a.example/sub',
      enabled: true,
      providerToken: 'tok_a',
      proxyMode: 'direct',
      interval: 3600,
      namePrefix: '[A] ',
      filter: '(?i)HK|JP',
      excludeFilter: '(?i)流量',
    },
    {
      id: 'sub_relay_1',
      name: '机场A', // 刻意同名测试 key 与 path 消歧
      url: 'https://airport-a2.example/sub',
      enabled: true,
      providerToken: 'tok_relay_1',
      proxyMode: 'relay',
      interval: 7200,
      namePrefix: '[A2] ',
      filter: '(?i)SG',
      excludeFilter: '',
    },
    {
      id: 'sub_disabled',
      name: '已禁用机场',
      url: 'https://disabled.example/sub',
      enabled: false,
      providerToken: 'tok_dis',
      proxyMode: 'direct',
      interval: 3600,
      namePrefix: '',
      filter: '',
      excludeFilter: '',
    },
  ]

  const { proxyProviders, providerKeyBySubId } = buildProxyProvidersMap(subs, {
    baseUrl: 'https://panel.example.com/',
  })

  assert.strictEqual(providerKeyBySubId.has('sub_disabled'), false)
  const keyDirect = providerKeyBySubId.get('sub_direct_1')!
  const keyRelay = providerKeyBySubId.get('sub_relay_1')!
  assert.strictEqual(keyDirect, '机场A')
  assert.notStrictEqual(keyRelay, keyDirect)

  const directEntry = proxyProviders[keyDirect] as Record<string, unknown>
  assert.strictEqual(directEntry.url, 'https://airport-a.example/sub')
  assert.deepStrictEqual(directEntry.override, { 'additional-prefix': '[A] ' })
  assert.strictEqual(directEntry.filter, '(?i)HK|JP')
  assert.strictEqual(directEntry['exclude-filter'], '(?i)流量')
  assert.deepStrictEqual(directEntry.header, { 'User-Agent': ['clash-verge/v2.0.3'] })

  const relayEntry = proxyProviders[keyRelay] as Record<string, unknown>
  assert.strictEqual(relayEntry.url, 'https://panel.example.com/api/proxy-provider/tok_relay_1')
  assert.strictEqual(relayEntry.interval, 7200)
  assert.strictEqual('override' in relayEntry, false)
  assert.strictEqual('filter' in relayEntry, false)
  assert.strictEqual('header' in relayEntry, false)
  assert.notStrictEqual(directEntry.path, relayEntry.path)
}

// ---------- ClashGenerator + parseProxyGroupMeta + validateProxyGroupMeta ----------
{
  const template = `
mixed-port: 7890
proxy-providers:
  OldProvider:
    type: http
    url: https://old.example/sub
proxy-groups:
  - name: Proxy
    type: select
    proxies: [OLD]
  - name: OldSpeed
    type: url-test
    url: https://www.gstatic.com/generate_204
    interval: 300
    tolerance: 50
    filter: HK
    proxies: [DIRECT]
rules:
  - MATCH,Proxy
`

  const parsedMeta = parseProxyGroupMeta(template)
  assert.strictEqual(parsedMeta.Proxy.type, 'select')
  assert.strictEqual(parsedMeta.OldSpeed.type, 'url-test')
  assert.strictEqual(parsedMeta.OldSpeed.tolerance, 50)
  assert.strictEqual(parsedMeta.OldSpeed.filter, 'HK')

  const validated = validateProxyGroupMeta({
    Proxy: { type: 'select' },
    // OldSpeed 从 url-test 切回 select，应清理残留测速键和 filter
    OldSpeed: { type: 'select' },
    机场A: {
      type: 'url-test',
      url: 'https://www.gstatic.com/generate_204',
      interval: 180,
      tolerance: 80,
      filter: '(?i)HK',
      excludeFilter: '(?i)剩余',
    },
    EmptyGroup: { type: 'select' },
  })
  assert.strictEqual(validated.ok, true)
  if (validated.ok) {
    const out = ClashGenerator.generate({
      template,
      proxies: [{ name: '自建节点', type: 'ss', server: '1.2.3.4', port: 443 }],
      nodeMapping: {
        Proxy: ['机场A', '自建节点'],
        OldSpeed: ['DIRECT'],
        机场A: [],
        EmptyGroup: [],
      },
      useMapping: {
        Proxy: [],
        OldSpeed: [],
        机场A: ['机场A'],
        EmptyGroup: [],
      },
      proxyProviders: {
        机场A: { type: 'http', url: 'https://airport-a.example/sub', interval: 3600 },
      },
      groupMeta: validated.value,
      removeUnusedGroups: true,
    })

    const doc = yaml.load(out) as {
      'proxy-providers'?: Record<string, unknown>
      'proxy-groups': Array<Record<string, unknown>>
    }

    assert.ok(doc['proxy-providers']?.['机场A'])
    assert.strictEqual(doc['proxy-providers']?.['OldProvider'], undefined)

    const byName = new Map(doc['proxy-groups'].map((g) => [String(g.name), g]))
    // 既有 proxies 也有分组引用时保留 proxies
    assert.deepStrictEqual(byName.get('Proxy')?.proxies, ['机场A', '自建节点'])
    assert.strictEqual(byName.get('Proxy')?.use, undefined)

    // OldSpeed 切回 select 后测速与筛选字段应被清除
    assert.strictEqual(byName.get('OldSpeed')?.type, 'select')
    assert.strictEqual('url' in (byName.get('OldSpeed') ?? {}), false)
    assert.strictEqual('tolerance' in (byName.get('OldSpeed') ?? {}), false)
    assert.strictEqual('filter' in (byName.get('OldSpeed') ?? {}), false)

    // 仅 use 时省略 proxies，并输出 url-test / filter / exclude-filter
    const airportGroup = byName.get('机场A')!
    assert.strictEqual(airportGroup.type, 'url-test')
    assert.deepStrictEqual(airportGroup.use, ['机场A'])
    assert.strictEqual('proxies' in airportGroup, false)
    assert.strictEqual(airportGroup.filter, '(?i)HK')
    assert.strictEqual(airportGroup['exclude-filter'], '(?i)剩余')
    assert.strictEqual(airportGroup.tolerance, 80)

    // 空分组兜底 DIRECT
    assert.deepStrictEqual(byName.get('EmptyGroup')?.proxies, ['DIRECT'])

    // 传空 proxyProviders 时删除 YAML 中的 proxy-providers 段
    const clearedOut = ClashGenerator.generate({
      template,
      proxies: [],
      nodeMapping: { Proxy: ['DIRECT'] },
      proxyProviders: {},
      removeUnusedGroups: true,
    })
    const clearedDoc = yaml.load(clearedOut) as Record<string, unknown>
    assert.strictEqual('proxy-providers' in clearedDoc, false)
  }

  // 非法正则应被 validateProxyGroupMeta 拒绝
  assert.strictEqual(
    validateProxyGroupMeta({ Bad: { type: 'select', filter: '([unclosed' } }).ok,
    false
  )
}

// ---------- extractRelayBaseUrlFromContent ----------
{
  assert.strictEqual(
    extractRelayBaseUrlFromContent(`
proxy-providers:
  机场A:
    type: http
    url: https://proxy.example.com/api/proxy-provider/tok_1
`),
    'https://proxy.example.com'
  )
  assert.strictEqual(
    extractRelayBaseUrlFromContent(`
rule-providers:
  apple:
    type: http
    behavior: domain
    url: https://rule.example.com/api/rule-provider/tok_rp_1
`),
    'https://rule.example.com'
  )
  assert.strictEqual(
    extractRelayBaseUrlFromContent(`
rule-providers:
  apple:
    type: http
    behavior: domain
    url: https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/apple.txt
`),
    null
  )
}

// forceRelay 强制把直连订阅改写为中转链接
{
  const forced = buildProxyProvidersMap(
    [
      {
        id: 'sub_direct_1',
        name: '直连机场',
        url: 'https://secret.airport.example/sub?token=topsecret',
        enabled: true,
        providerToken: 'tok_forced_1',
        proxyMode: 'direct',
        interval: 3600,
        namePrefix: '[A] ',
        filter: 'HK',
        excludeFilter: '',
      },
    ],
    { baseUrl: 'https://panel.example.com', forceRelay: true }
  )
  const entry = forced.proxyProviders['直连机场'] as Record<string, unknown>
  assert.strictEqual(entry.url, 'https://panel.example.com/api/proxy-provider/tok_forced_1')
  assert.strictEqual(entry.header, undefined)
  assert.strictEqual(entry.override, undefined)
  assert.strictEqual(entry.filter, undefined)
}

// sanitizeProxyProvidersInYaml 替换已知直连 URL，掩码未知 URL
{
  const rawYaml = `
proxy-providers:
  机场A:
    type: http
    url: https://secret.airport.example/sub?token=abc123
    interval: 3600
    header:
      User-Agent:
        - clash-verge/v2.0.3
  未知机场:
    type: http
    url: https://unknown.example.org/link?key=xyz999
    interval: 3600
`
  const sanitized = sanitizeProxyProvidersInYaml(
    rawYaml,
    [
      {
        id: 'sub1',
        name: '机场A',
        url: 'https://secret.airport.example/sub?token=abc123',
        providerToken: 'tok_sub1',
      },
    ],
    'https://panel.example.com'
  )
  assert.ok(sanitized.includes('https://panel.example.com/api/proxy-provider/tok_sub1'))
  assert.ok(!sanitized.includes('abc123'))
  assert.ok(!sanitized.includes('xyz999'))
  assert.ok(!sanitized.includes('User-Agent'))
}

// ---------- 多链接 buildProxyProvidersMap ----------
{
  const multiSubs: SubscriptionProviderInput[] = [
    {
      id: 'sub_multi_direct',
      name: '多链机场',
      url: 'https://m1.example/sub\nhttps://m2.example/sub\nhttps://m1.example/sub',
      enabled: true,
      providerToken: 'tok_multi_d',
      proxyMode: 'direct',
      interval: 3600,
      namePrefix: '[M] ',
      filter: '(?i)HK',
      excludeFilter: '(?i)流量',
    },
    {
      id: 'sub_multi_direct_dup',
      name: '多链机场', // 同名消歧测试
      url: 'https://d1.example/sub\nhttps://d2.example/sub',
      enabled: true,
      providerToken: 'tok_multi_d2',
      proxyMode: 'direct',
      interval: 7200,
      namePrefix: '',
      filter: '',
      excludeFilter: '',
    },
    {
      id: 'sub_multi_relay',
      name: '多链中转',
      url: 'https://r1.example/sub\nhttps://r2.example/sub',
      enabled: true,
      providerToken: 'tok_multi_r',
      proxyMode: 'relay',
      interval: 1800,
      namePrefix: '[R] ',
      filter: 'JP',
      excludeFilter: '',
    },
  ]

  const { proxyProviders, providerKeyBySubId, providerKeysBySubId } = buildProxyProvidersMap(
    multiSubs,
    { baseUrl: 'https://panel.example.com' }
  )

  const directKeys = providerKeysBySubId.get('sub_multi_direct')!
  assert.deepStrictEqual(directKeys, ['多链机场-1', '多链机场-2'])
  assert.strictEqual(providerKeyBySubId.get('sub_multi_direct'), '多链机场-1')

  const d1 = proxyProviders['多链机场-1'] as Record<string, unknown>
  const d2 = proxyProviders['多链机场-2'] as Record<string, unknown>
  assert.strictEqual(d1.url, 'https://m1.example/sub')
  assert.strictEqual(d2.url, 'https://m2.example/sub')
  assert.deepStrictEqual(d1.override, { 'additional-prefix': '[M] ' })
  assert.deepStrictEqual(d2.override, { 'additional-prefix': '[M] ' })
  assert.strictEqual(d1.filter, '(?i)HK')
  assert.strictEqual(d2['exclude-filter'], '(?i)流量')
  assert.notStrictEqual(d1.path, d2.path)

  const dupKeys = providerKeysBySubId.get('sub_multi_direct_dup')!
  assert.strictEqual(dupKeys.length, 2)
  assert.ok(!directKeys.includes(dupKeys[0]))
  assert.ok(!directKeys.includes(dupKeys[1]))

  // 多链接中转模式合并为单个条目
  assert.deepStrictEqual(providerKeysBySubId.get('sub_multi_relay'), ['多链中转'])
  assert.strictEqual(providerKeyBySubId.get('sub_multi_relay'), '多链中转')
  const relayEntry = proxyProviders['多链中转'] as Record<string, unknown>
  assert.strictEqual(relayEntry.url, 'https://panel.example.com/api/proxy-provider/tok_multi_r')
  assert.strictEqual(relayEntry.override, undefined)
  assert.strictEqual(relayEntry.filter, undefined)

  // forceRelay 强制将多链接直连合并为单个中转条目
  const forcedMulti = buildProxyProvidersMap([multiSubs[0]], {
    baseUrl: 'https://panel.example.com',
    forceRelay: true,
  })
  assert.deepStrictEqual(forcedMulti.providerKeysBySubId.get('sub_multi_direct'), ['多链机场'])
  assert.strictEqual(
    (forcedMulti.proxyProviders['多链机场'] as Record<string, unknown>).url,
    'https://panel.example.com/api/proxy-provider/tok_multi_d'
  )
}

// ---------- 多链接 sanitizeProxyProvidersInYaml 合并并重写 proxy-groups.use ----------
{
  const rawMultiYaml = `
proxy-providers:
  机场M-1:
    type: http
    url: https://m1.secret.example/sub?k=111
    interval: 3600
    header:
      User-Agent:
        - clash-verge/v2.0.3
  机场M-2:
    type: http
    url: https://m2.secret.example/sub?k=222
    interval: 3600
    override:
      additional-prefix: "[M] "
  其他机场:
    type: http
    url: https://other.secret.example/sub?k=333
    interval: 3600
proxy-groups:
  - name: Proxy
    type: select
    use:
      - 机场M-1
      - 机场M-2
      - 其他机场
      - 机场M-2
`
  const sanitized = sanitizeProxyProvidersInYaml(
    rawMultiYaml,
    [
      {
        id: 'sub_m',
        name: '机场M',
        url: 'https://m1.secret.example/sub?k=111\nhttps://m2.secret.example/sub?k=222',
        providerToken: 'tok_sub_m',
      },
    ],
    'https://panel.example.com'
  )
  const doc = yaml.load(sanitized) as {
    'proxy-providers': Record<string, Record<string, unknown>>
    'proxy-groups': Array<{ name: string; use: string[] }>
  }
  assert.strictEqual(
    doc['proxy-providers']['机场M-1'].url,
    'https://panel.example.com/api/proxy-provider/tok_sub_m'
  )
  assert.strictEqual(doc['proxy-providers']['机场M-1'].header, undefined)
  assert.strictEqual(doc['proxy-providers']['机场M-2'], undefined)
  assert.ok(!String(doc['proxy-providers']['其他机场'].url).includes('333'))
  assert.deepStrictEqual(doc['proxy-groups'][0].use, ['机场M-1', '其他机场'])
}

console.log('clash-proxy-providers.check.ts 全部通过')
