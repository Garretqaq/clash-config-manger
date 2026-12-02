import assert from 'node:assert'
import { NO_RESOLVE_TYPES, NO_VALUE_TYPES, parseRules, serializeRules } from './clash-rules'

const content = `rules:
  - RULE-SET,google,🚀自动选择
  - IP-CIDR,127.0.0.0/8,DIRECT,no-resolve
  - MATCH,🚀自动选择
`

const items = parseRules(content)
assert.deepStrictEqual(items[0], { type: 'RULE-SET', value: 'google', target: '🚀自动选择' })
// IP 类型的 no-resolve 尾段被剥离为独立字段
assert.deepStrictEqual(items[1], { type: 'IP-CIDR', value: '127.0.0.0/8', target: 'DIRECT', noResolve: true })
assert.deepStrictEqual(items[2], { type: 'MATCH', value: '', target: '🚀自动选择' })

// 往返：序列化后应还原为原始规则行
assert.deepStrictEqual(serializeRules(items), [
  'RULE-SET,google,🚀自动选择',
  'IP-CIDR,127.0.0.0/8,DIRECT,no-resolve',
  'MATCH,🚀自动选择',
])

// 无 rules 段返回空数组
assert.deepStrictEqual(parseRules('proxies: []'), [])

// 空 rules 数组返回空
assert.deepStrictEqual(parseRules('rules: []'), [])

// 坏 YAML 返回空数组（try/catch 兜底）
assert.deepStrictEqual(parseRules('rules: "unclosed'), [])

// FINAL 类型 + MATCH 带额外尾段：尾段并入 target 不丢数据
const tailContent = `rules:
  - FINAL,🚀自动选择
  - MATCH,🚀自动选择,no-resolve
`
const tailItems = parseRules(tailContent)
assert.deepStrictEqual(tailItems[0], { type: 'FINAL', value: '', target: '🚀自动选择' })
assert.deepStrictEqual(tailItems[1], { type: 'MATCH', value: '', target: '🚀自动选择,no-resolve' })
assert.deepStrictEqual(serializeRules(tailItems), [
  'FINAL,🚀自动选择',
  'MATCH,🚀自动选择,no-resolve',
])

// GEOIP 也支持 no-resolve；往返一致
const geoipItems = parseRules('rules:\n  - GEOIP,CN,DIRECT,no-resolve\n')
assert.deepStrictEqual(geoipItems[0], { type: 'GEOIP', value: 'CN', target: 'DIRECT', noResolve: true })
assert.deepStrictEqual(serializeRules(geoipItems), ['GEOIP,CN,DIRECT,no-resolve'])

// 非 IP 类型不剥离 no-resolve（原样并入 target）
const dnItems = parseRules('rules:\n  - DOMAIN-SUFFIX,example.com,DIRECT,no-resolve\n')
assert.deepStrictEqual(dnItems[0], {
  type: 'DOMAIN-SUFFIX',
  value: 'example.com',
  target: 'DIRECT,no-resolve',
})

// 导出集合校验（含 RULE-SET / IP-CIDR6 / IP-ASN）
assert.ok(NO_VALUE_TYPES.has('MATCH') && NO_VALUE_TYPES.has('FINAL'))
assert.ok(
  NO_RESOLVE_TYPES.has('IP-CIDR') &&
    NO_RESOLVE_TYPES.has('IP-CIDR6') &&
    NO_RESOLVE_TYPES.has('IP-ASN') &&
    NO_RESOLVE_TYPES.has('GEOIP') &&
    NO_RESOLVE_TYPES.has('RULE-SET')
)

// 复合规则（AND / OR / NOT）括号内逗号不被破坏，往返一致
const compoundContent = `rules:
  - AND,((DOMAIN,a.com),(NETWORK,tcp)),DIRECT
  - OR,((DOMAIN-SUFFIX,google.com),(IP-CIDR,1.2.3.0/24,no-resolve)),PROXY
  - NOT,((GEOIP,CN)),PROXY
  - IP-CIDR6,fd00::/8,DIRECT,no-resolve
  - IP-ASN,13335,DIRECT,no-resolve
  - RULE-SET,telegramcidr,PROXY,no-resolve
`
const compoundItems = parseRules(compoundContent)
assert.deepStrictEqual(compoundItems, [
  { type: 'AND', value: '((DOMAIN,a.com),(NETWORK,tcp))', target: 'DIRECT' },
  { type: 'OR', value: '((DOMAIN-SUFFIX,google.com),(IP-CIDR,1.2.3.0/24,no-resolve))', target: 'PROXY' },
  { type: 'NOT', value: '((GEOIP,CN))', target: 'PROXY' },
  { type: 'IP-CIDR6', value: 'fd00::/8', target: 'DIRECT', noResolve: true },
  { type: 'IP-ASN', value: '13335', target: 'DIRECT', noResolve: true },
  { type: 'RULE-SET', value: 'telegramcidr', target: 'PROXY', noResolve: true },
])
assert.deepStrictEqual(serializeRules(compoundItems), [
  'AND,((DOMAIN,a.com),(NETWORK,tcp)),DIRECT',
  'OR,((DOMAIN-SUFFIX,google.com),(IP-CIDR,1.2.3.0/24,no-resolve)),PROXY',
  'NOT,((GEOIP,CN)),PROXY',
  'IP-CIDR6,fd00::/8,DIRECT,no-resolve',
  'IP-ASN,13335,DIRECT,no-resolve',
  'RULE-SET,telegramcidr,PROXY,no-resolve',
])

// 过滤 null / 空白 / 非字符串项
const noisyContent = `rules:
  -
  - "   "
  - 12345
  - DOMAIN,ok.com,DIRECT
`
assert.deepStrictEqual(parseRules(noisyContent), [
  { type: 'DOMAIN', value: 'ok.com', target: 'DIRECT' },
])

// 非 NO_RESOLVE_TYPES 即使设置 noResolve: true 也不输出 ,no-resolve
assert.deepStrictEqual(
  serializeRules([
    { type: 'DOMAIN-SUFFIX', value: 'example.com', target: 'DIRECT', noResolve: true },
    { type: 'MATCH', value: '', target: 'DIRECT', noResolve: true },
  ]),
  ['DOMAIN-SUFFIX,example.com,DIRECT', 'MATCH,DIRECT']
)

console.log('clash-rules self-check passed')
