import assert from 'node:assert'
import yaml from 'js-yaml'
import {
  applyRuleProviderUrlReplace,
  buildRuleProviderRelayUrl,
  isValidHttpUrl,
  parseRuleProviders,
  parseRuleProvidersYaml,
  ruleProviderRecordToItem,
  serializeRuleProviders,
  serializeRuleProvidersYaml,
  validateRuleProviders,
} from './clash-rule-providers'
import type { RuleItem } from './clash-rules'
import { ClashGenerator } from './clash-generator'

const content = `rule-providers:
  reject:
    type: http
    behavior: domain
    url: https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/reject.txt
    path: ./ruleset/reject.yaml
    interval: 86400
  telegramcidr:
    type: http
    behavior: ipcidr
    url: https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/telegramcidr.txt
    path: ./ruleset/telegramcidr.yaml
    interval: 86400
`

const items = parseRuleProviders(content)
assert.strictEqual(items.length, 2)
assert.deepStrictEqual(items[0], {
  name: 'reject',
  type: 'http',
  behavior: 'domain',
  url: 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/reject.txt',
  path: './ruleset/reject.yaml',
  interval: '86400',
})
assert.deepStrictEqual(items[1], {
  name: 'telegramcidr',
  type: 'http',
  behavior: 'ipcidr',
  url: 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/telegramcidr.txt',
  path: './ruleset/telegramcidr.yaml',
  interval: '86400',
})

// 往返：序列化后应还原为等价对象（interval 为数字）
const obj = serializeRuleProviders(items)
assert.deepStrictEqual(obj, {
  reject: {
    type: 'http',
    behavior: 'domain',
    url: 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/reject.txt',
    path: './ruleset/reject.yaml',
    interval: 86400,
  },
  telegramcidr: {
    type: 'http',
    behavior: 'ipcidr',
    url: 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/telegramcidr.txt',
    path: './ruleset/telegramcidr.yaml',
    interval: 86400,
  },
})

// 无 rule-providers 段返回空数组
assert.deepStrictEqual(parseRuleProviders('proxies: []'), [])

// 空 rule-providers 返回空
assert.deepStrictEqual(parseRuleProviders('rule-providers: {}'), [])

// 坏 YAML 返回空数组
assert.deepStrictEqual(parseRuleProviders('rule-providers: "unclosed'), [])

// interval 为字符串形式时归一为数字输出
const strIntervalContent = `rule-providers:
  foo:
    type: http
    behavior: domain
    url: https://example.com/foo.txt
    path: ./foo.yaml
    interval: '3600'
`
const strItems = parseRuleProviders(strIntervalContent)
assert.strictEqual(strItems[0].interval, '3600')
const serializedStrObj = serializeRuleProviders(strItems) as Record<string, Record<string, unknown>>
assert.strictEqual(serializedStrObj.foo.interval, 3600)

// file 类型序列化时省略 url（且空 interval 不输出）
const fileItem = [{ name: 'local', type: 'file', behavior: 'classical', url: '', path: './local.yaml', interval: '' }]
assert.deepStrictEqual(serializeRuleProviders(fileItem), {
  local: { type: 'file', behavior: 'classical', path: './local.yaml' },
})

// --- generate-verification: ruleProviders flows through ClashGenerator ---
const template = `proxies: []
proxy-groups: []
rules: []
`
const generated = ClashGenerator.generate({
  template,
  proxies: [],
  nodeMapping: {},
  ruleProviders: obj,
})
const reparsed = yaml.load(generated) as Record<string, unknown>
assert.deepStrictEqual(reparsed['rule-providers'], obj)

// 空对象 + 模板无 rule-providers 段 -> 不注入
const generatedEmpty = ClashGenerator.generate({
  template,
  proxies: [],
  nodeMapping: {},
  ruleProviders: {},
})
const reparsedEmpty = yaml.load(generatedEmpty) as Record<string, unknown>
assert.strictEqual(reparsedEmpty['rule-providers'], undefined)
// --- end generate-verification ---

// 空对象 + 模板已有 rule-providers 段 -> 删除该段（与 dns 行为一致）
const templateWithRp = `proxies: []
proxy-groups: []
rule-providers:
  old:
    type: http
    behavior: domain
    url: https://example.com/old.txt
    path: ./old.yaml
rules: []
`
const clearedRp = yaml.load(
  ClashGenerator.generate({
    template: templateWithRp,
    proxies: [],
    nodeMapping: {},
    ruleProviders: {},
  })
) as Record<string, unknown>
assert.strictEqual(clearedRp['rule-providers'], undefined)

// 透传扩展字段保留（format / proxy / size-limit / payload）与空 path 不输出
const passthroughContent = `rule-providers:
  mrs_set:
    type: http
    behavior: domain
    format: mrs
    proxy: PROXY
    size-limit: 1048576
    url: https://example.com/domain.mrs
    interval: 86400
`
const ptItems = parseRuleProviders(passthroughContent)
assert.strictEqual(ptItems.length, 1)
assert.strictEqual(ptItems[0].path, '')
assert.strictEqual(ptItems[0].format, 'mrs')
assert.deepStrictEqual(ptItems[0].extra, {
  proxy: 'PROXY',
  'size-limit': 1048576,
})
assert.deepStrictEqual(serializeRuleProviders(ptItems), {
  mrs_set: {
    format: 'mrs',
    proxy: 'PROXY',
    'size-limit': 1048576,
    type: 'http',
    behavior: 'domain',
    url: 'https://example.com/domain.mrs',
    interval: 86400,
  },
})

// validateRuleProviders: 引用存在 -> ok
const okRules: RuleItem[] = [{ type: 'RULE-SET', value: 'reject', target: 'REJECT' }]
assert.strictEqual(validateRuleProviders(okRules, items).ok, true)

// 引用缺失 -> 报错
const badRules: RuleItem[] = [{ type: 'RULE-SET', value: 'nonexist', target: 'REJECT' }]
const badResult = validateRuleProviders(badRules, items)
assert.strictEqual(badResult.ok, false)
assert.ok(badResult.errors.some((e) => e.includes('nonexist')))

// RULE-SET 规则值为空 -> 报错
const emptyRuleSet = validateRuleProviders([{ type: 'RULE-SET', value: '  ', target: 'REJECT' }], items)
assert.strictEqual(emptyRuleSet.ok, false)

// provider 重名（含 trim 后重名） -> 报错
const dupProviders = [
  { name: 'reject', type: 'http', behavior: 'domain', url: 'https://a.com', path: './a.yaml', interval: '86400' },
  { name: ' reject ', type: 'http', behavior: 'domain', url: 'https://b.com', path: './b.yaml', interval: '86400' },
]
assert.strictEqual(validateRuleProviders([], dupProviders).ok, false)

// provider 空白名称 -> 报错
assert.strictEqual(
  validateRuleProviders([], [{ name: '   ', type: 'file', behavior: 'domain', url: '', path: './a.yaml', interval: '' }]).ok,
  false
)

// http 无 url -> 报错
const noUrl = [{ name: 'x', type: 'http', behavior: 'domain', url: '', path: './x.yaml', interval: '86400' }]
assert.strictEqual(validateRuleProviders([], noUrl).ok, false)

// file 无 path -> 报错
const noPath = [{ name: 'x', type: 'file', behavior: 'domain', url: '', path: '  ', interval: '' }]
assert.strictEqual(validateRuleProviders([], noPath).ok, false)

// 非法 interval（非正数 / 非数字） -> 报错
assert.strictEqual(
  validateRuleProviders([], [{ name: 'x', type: 'file', behavior: 'domain', url: '', path: './x.yaml', interval: '0' }]).ok,
  false
)
assert.strictEqual(
  validateRuleProviders([], [{ name: 'x', type: 'file', behavior: 'domain', url: '', path: './x.yaml', interval: 'abc' }]).ok,
  false
)

// ClashGenerator 补充校验：空数组分组覆盖、无 proxy-groups 模板写入自定义分组、generateProxies 清洗保留键、非法模板校验
assert.strictEqual(ClashGenerator.validateTemplate('').valid, false)
assert.strictEqual(ClashGenerator.validateTemplate('- just a list').valid, false)
assert.strictEqual(ClashGenerator.validateTemplate('just a string').valid, false)
assert.throws(() =>
  ClashGenerator.generate({ template: '- list', proxies: [], nodeMapping: {} })
)

const emptiedGroupDoc = yaml.load(
  ClashGenerator.generate({
    template: `proxies: []\nproxy-groups:\n  - name: Proxy\n    type: select\n    proxies: [OLD]\n`,
    proxies: [],
    nodeMapping: { Proxy: [] },
    removeUnusedGroups: true,
  })
) as { 'proxy-groups': Array<{ name: string; proxies: string[] }> }
// 空分组默认兜底填入 DIRECT，避免产出 proxies: [] 导致 Clash/Mihomo 拒载
assert.deepStrictEqual(emptiedGroupDoc['proxy-groups'][0].proxies, ['DIRECT'])

const noGroupTemplateDoc = yaml.load(
  ClashGenerator.generate({
    template: 'mixed-port: 7890\n',
    proxies: [],
    nodeMapping: { Custom: ['DIRECT'] },
    removeUnusedGroups: true,
  })
) as { 'proxy-groups': Array<{ name: string; type: string; proxies: string[] }> }
assert.deepStrictEqual(noGroupTemplateDoc['proxy-groups'], [
  { name: 'Custom', type: 'select', proxies: ['DIRECT'] },
])

const safeProxies = ClashGenerator.generateProxies([
  {
    name: 'real-node',
    type: 'ss',
    server: '1.2.3.4',
    port: 443,
    config: { name: 'hijacked', type: 'vmess', server: '127.0.0.1', port: 9999, cipher: 'aes-256-gcm' },
  },
])
assert.deepStrictEqual(safeProxies, [
  { cipher: 'aes-256-gcm', name: 'real-node', type: 'ss', server: '1.2.3.4', port: 443 },
])


// 规则集库条目（带 id）序列化：id 不进入 YAML，format=mrs 输出，yaml 默认省略
const libItems = serializeRuleProviders([
  {
    id: 'rp_1',
    name: 'geoip-cn',
    type: 'http',
    behavior: 'ipcidr',
    format: 'mrs',
    url: 'https://example.com/cn.mrs',
    path: './ruleset/geoip-cn.mrs',
    interval: '86400',
  },
  {
    id: 'rp_2',
    name: 'local',
    type: 'file',
    behavior: 'domain',
    format: 'yaml',
    url: '',
    path: './ruleset/local.yaml',
    interval: '86400',
  },
])
assert.deepStrictEqual(libItems, {
  'geoip-cn': {
    type: 'http',
    behavior: 'ipcidr',
    format: 'mrs',
    url: 'https://example.com/cn.mrs',
    path: './ruleset/geoip-cn.mrs',
    interval: 86400,
  },
  local: {
    type: 'file',
    behavior: 'domain',
    path: './ruleset/local.yaml',
    interval: 86400,
  },
})

// parseRuleProvidersYaml / serializeRuleProvidersYaml 往返、解包、库 ID 匹配与错误校验
{
  const yamlText = serializeRuleProvidersYaml(items)
  const library = [
    {
      id: 'lib_reject',
      name: 'reject',
      type: 'http',
      behavior: 'domain',
      format: 'yaml',
      url: 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/reject.txt',
      path: './ruleset/reject.yaml',
      interval: 86400,
    },
  ]
  const parsed = parseRuleProvidersYaml(yamlText, { library })
  assert.strictEqual(parsed.ok, true)
  if (parsed.ok) {
    assert.strictEqual(parsed.value[0].id, 'lib_reject')
    assert.strictEqual(parsed.value[1].id, undefined)
  }

  // 修改定义后不再错误绑定旧 id
  const modifiedYaml = yamlText.replace('interval: 86400', 'interval: 43200')
  const parsedModified = parseRuleProvidersYaml(modifiedYaml, {
    library,
    currentProviders: parsed.ok ? parsed.value : [],
  })
  assert.strictEqual(parsedModified.ok, true)
  if (parsedModified.ok) {
    assert.strictEqual(parsedModified.value[0].id, undefined)
  }

  // 支持带 rule-providers: 包装
  assert.strictEqual(
    parseRuleProvidersYaml(`rule-providers:\n${yamlText.replace(/^/gm, '  ')}`).ok,
    true
  )

  // 空白与空映射
  assert.deepStrictEqual(parseRuleProvidersYaml(''), { ok: true, value: [] })
  assert.deepStrictEqual(parseRuleProvidersYaml('rule-providers:'), { ok: true, value: [] })

  // 语法错误、非对象及定义非对象报错
  assert.strictEqual(parseRuleProvidersYaml('reject: [').ok, false)
  assert.strictEqual(parseRuleProvidersYaml('- reject').ok, false)
  assert.strictEqual(parseRuleProvidersYaml('reject: "not-an-object"').ok, false)
}

// ---------- 本地中转 URL 序列化与辅助函数 ----------
{
  assert.strictEqual(
    buildRuleProviderRelayUrl('https://panel.example.com/', 'tok_abc'),
    'https://panel.example.com/api/rule-provider/tok_abc'
  )
  assert.strictEqual(
    buildRuleProviderRelayUrl('', 'tok_abc'),
    '/api/rule-provider/tok_abc'
  )

  assert.strictEqual(isValidHttpUrl('https://cdn.example.com/a.txt'), true)
  assert.strictEqual(isValidHttpUrl('http://127.0.0.1:8080/a.txt'), true)
  assert.strictEqual(isValidHttpUrl('ftp://example.com/a.txt'), false)
  assert.strictEqual(isValidHttpUrl('not a url'), false)

  // 字面字符串替换（含正则特殊字符如 . ? + 也不误匹配）
  assert.deepStrictEqual(
    applyRuleProviderUrlReplace(
      'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/apple.txt',
      'https://cdn.jsdelivr.net/gh/',
      'https://testingcf.jsdelivr.net/gh/'
    ),
    {
      changed: true,
      url: 'https://testingcf.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/apple.txt',
    }
  )
  assert.deepStrictEqual(
    applyRuleProviderUrlReplace('https://exampleXcom/a.txt', 'example.com', 'other.com'),
    { changed: false, url: 'https://exampleXcom/a.txt' }
  )

  const relayRecord = ruleProviderRecordToItem({
    id: 'rp_relay_1',
    name: 'apple',
    type: 'http',
    behavior: 'domain',
    format: 'text',
    url: 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/apple.txt',
    path: './ruleset/apple.txt',
    interval: 86400,
    proxyMode: 'relay',
    relayToken: 'tok_apple_123',
  })
  const directRecord = ruleProviderRecordToItem({
    id: 'rp_direct_1',
    name: 'direct',
    type: 'http',
    behavior: 'domain',
    format: 'text',
    url: 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/direct.txt',
    path: './ruleset/direct.txt',
    interval: 86400,
    proxyMode: 'direct',
    relayToken: null,
  })
  const fileRelayRecord = ruleProviderRecordToItem({
    id: 'rp_file_1',
    name: 'local_file',
    type: 'file',
    behavior: 'classical',
    format: 'yaml',
    url: '',
    path: './ruleset/local.yaml',
    interval: 86400,
    proxyMode: 'relay',
    relayToken: 'tok_ignored',
  })

  // 不传 options 时必须保持原始 URL（保证 YAML 编辑器往返与指纹匹配）
  const rawSerialized = serializeRuleProviders([relayRecord, directRecord, fileRelayRecord]) as Record<
    string,
    Record<string, unknown>
  >
  assert.strictEqual(
    rawSerialized.apple.url,
    'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/apple.txt'
  )
  assert.strictEqual(rawSerialized.local_file.url, undefined)

  // 传 baseUrl 时，http + relay 改写为中转 URL，direct 保留原 URL，file 不输出 url
  const relaySerialized = serializeRuleProviders(
    [relayRecord, directRecord, fileRelayRecord],
    { baseUrl: 'https://panel.example.com/' }
  ) as Record<string, Record<string, unknown>>
  assert.strictEqual(
    relaySerialized.apple.url,
    'https://panel.example.com/api/rule-provider/tok_apple_123'
  )
  assert.strictEqual(
    relaySerialized.direct.url,
    'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/direct.txt'
  )
  assert.strictEqual(relaySerialized.local_file.url, undefined)

  // relayUrl 显式指定时优先使用 relayUrl
  const explicitRelay = serializeRuleProviders(
    [{ ...relayRecord, relayUrl: 'https://custom.example.com/api/rule-provider/custom_tok' }],
    { resolveRelay: true }
  ) as Record<string, Record<string, unknown>>
  assert.strictEqual(
    explicitRelay.apple.url,
    'https://custom.example.com/api/rule-provider/custom_tok'
  )

  // 缺少 token 时回退原始 URL
  const missingToken = serializeRuleProviders(
    [{ ...relayRecord, relayToken: null, relayUrl: undefined }],
    { baseUrl: 'https://panel.example.com' }
  ) as Record<string, Record<string, unknown>>
  assert.strictEqual(
    missingToken.apple.url,
    'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/apple.txt'
  )
}

console.log('clash-rule-providers self-check passed')
