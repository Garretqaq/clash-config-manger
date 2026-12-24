import assert from 'node:assert'
import {
  EMPTY_NODE_YAML_DRAFT,
  formatNodeParamValue,
  getPassthroughConfigKeys,
  parseNodeParamInput,
  parseNodeYaml,
  serializeNodeYaml,
  validateNodeDraft,
  type NodeYamlDraft,
} from './clash-node-yaml'

// 1. 复杂节点（嵌套对象、数组、布尔、数字）无损往返与幂等性
const complexDraft: NodeYamlDraft = {
  name: 'jp-vless-reality',
  type: 'vless',
  server: 'jp.example.com',
  port: '443',
  config: {
    uuid: '7d1511d1-397f-4ffa-99a2-022a7cf20b83',
    tls: true,
    udp: false,
    alpn: ['h2', 'http/1.1'],
    'client-fingerprint': 'chrome',
    'reality-opts': {
      'public-key': 'pubkey-value',
      'short-id': '0123abcd',
    },
    'ws-opts': {
      path: '/ws',
      headers: {
        Host: 'cdn.example.com',
      },
    },
    'idle-session-timeout': 30,
  },
}

const complexYaml = serializeNodeYaml(complexDraft)
const parsedComplex = parseNodeYaml(complexYaml)
assert.strictEqual(parsedComplex.ok, true)
assert.deepStrictEqual(parsedComplex.value, complexDraft)
assert.strictEqual(parsedComplex.warnings, undefined)
assert.strictEqual(serializeNodeYaml(parsedComplex.value), complexYaml)

// 2. 支持平铺对象与 proxies: 顶层包装
const plainObjectYaml = `name: hk-ss
type: ss
server: 1.2.3.4
port: 8388
cipher: aes-256-gcm
password: secret`
const parsedPlain = parseNodeYaml(plainObjectYaml)
assert.strictEqual(parsedPlain.ok, true)
assert.strictEqual(parsedPlain.value.name, 'hk-ss')
assert.strictEqual(parsedPlain.value.type, 'ss')
assert.strictEqual(parsedPlain.value.server, '1.2.3.4')
assert.strictEqual(parsedPlain.value.port, '8388')
assert.deepStrictEqual(parsedPlain.value.config, {
  cipher: 'aes-256-gcm',
  password: 'secret',
})

const wrappedYaml = `proxies:
  - name: sg-trojan
    type: trojan
    server: sg.example.com
    port: 443
    password: pass
    sni: sg.example.com`
const parsedWrapped = parseNodeYaml(wrappedYaml)
assert.strictEqual(parsedWrapped.ok, true)
assert.strictEqual(parsedWrapped.value.name, 'sg-trojan')
assert.strictEqual(parsedWrapped.value.type, 'trojan')
assert.strictEqual(parsedWrapped.value.config.sni, 'sg.example.com')

// 3. tailscale 无 server/port 与 port: 0 往返幂等性
const tailscaleDraft: NodeYamlDraft = {
  name: 'ts-home',
  type: 'tailscale',
  server: '',
  port: '',
  config: {
    'auth-key': 'tskey-auth-123',
    ephemeral: true,
  },
}
const tailscaleYaml = serializeNodeYaml(tailscaleDraft)
assert.strictEqual(tailscaleYaml.includes('server:'), false)
assert.strictEqual(tailscaleYaml.includes('port:'), false)
const parsedTailscale = parseNodeYaml(tailscaleYaml)
assert.strictEqual(parsedTailscale.ok, true)
assert.deepStrictEqual(parsedTailscale.value, tailscaleDraft)

const parsedTailscalePortZero = parseNodeYaml(`- name: ts-zero
  type: tailscale
  port: 0
  auth-key: tskey-auth-123`)
assert.strictEqual(parsedTailscalePortZero.ok, true)
assert.strictEqual(parsedTailscalePortZero.value.port, '')
assert.strictEqual(serializeNodeYaml(parsedTailscalePortZero.value), serializeNodeYaml({
  name: 'ts-zero',
  type: 'tailscale',
  server: '',
  port: '',
  config: { 'auth-key': 'tskey-auth-123' },
}))

// 4. 空模板往返幂等性（不含假占位文本）
const emptyYaml = serializeNodeYaml(EMPTY_NODE_YAML_DRAFT)
assert.strictEqual(emptyYaml.includes('未命名节点'), false)
assert.strictEqual(emptyYaml.includes('xxx.xxx.xxx.xxx'), false)
const parsedEmpty = parseNodeYaml(emptyYaml)
assert.strictEqual(parsedEmpty.ok, true)
assert.deepStrictEqual(parsedEmpty.value, EMPTY_NODE_YAML_DRAFT)
assert.ok(parsedEmpty.warnings && parsedEmpty.warnings.length === 3)
assert.strictEqual(serializeNodeYaml(parsedEmpty.value), emptyYaml)

// 5. 自定义协议保留（例如 wireguard）
const wireguardYaml = `- name: wg-home
  type: wireguard
  server: 198.51.100.1
  port: 51820
  private-key: priv
  public-key: pub
  ip: 10.0.0.2/32
  mtu: 1420`
const parsedWg = parseNodeYaml(wireguardYaml)
assert.strictEqual(parsedWg.ok, true)
assert.strictEqual(parsedWg.value.type, 'wireguard')
assert.strictEqual(parsedWg.value.config.mtu, 1420)
assert.deepStrictEqual(getPassthroughConfigKeys('wireguard', parsedWg.value.config), [
  'private-key',
  'public-key',
  'ip',
  'mtu',
])

// 6. 错误场景校验
assert.strictEqual(parseNodeYaml('   ').ok, false)
const syntaxErr = parseNodeYaml('- name: bad\n  port: [1, 2')
assert.strictEqual(syntaxErr.ok, false)
assert.ok(syntaxErr.error.includes('YAML 语法错误'))
assert.ok(syntaxErr.error.includes('第'))

const multiErr = parseNodeYaml('- name: a\n  type: ss\n- name: b\n  type: ss')
assert.strictEqual(multiErr.ok, false)
assert.ok(multiErr.error.includes('单个节点'))

const missingType = parseNodeYaml('- name: no-type\n  server: 1.1.1.1\n  port: 443')
assert.strictEqual(missingType.ok, false)
assert.ok(missingType.error.includes('type'))

const badPortZero = parseNodeYaml('- name: a\n  type: ss\n  server: 1.1.1.1\n  port: 0')
assert.strictEqual(badPortZero.ok, false)

const badPortRange = parseNodeYaml('- name: a\n  type: ss\n  server: 1.1.1.1\n  port: 70000')
assert.strictEqual(badPortRange.ok, false)

const badPortText = parseNodeYaml('- name: a\n  type: ss\n  server: 1.1.1.1\n  port: abc')
assert.strictEqual(badPortText.ok, false)

const badNameType = parseNodeYaml('- name: [a, b]\n  type: ss\n  server: 1.1.1.1\n  port: 443')
assert.strictEqual(badNameType.ok, false)

const badServerType = parseNodeYaml('- name: a\n  type: ss\n  server: { host: 1.1.1.1 }\n  port: 443')
assert.strictEqual(badServerType.ok, false)

// 7. validateNodeDraft 校验
assert.strictEqual(validateNodeDraft(EMPTY_NODE_YAML_DRAFT).ok, false)
const validResult = validateNodeDraft(complexDraft)
assert.strictEqual(validResult.ok, true)
assert.strictEqual(validResult.normalized.port, 443)
const validTs = validateNodeDraft(tailscaleDraft)
assert.strictEqual(validTs.ok, true)
assert.strictEqual(validTs.normalized.port, 0)
assert.strictEqual(
  validateNodeDraft({ name: 'a', type: 'ss', server: '1.1.1.1', port: '0', config: {} }).ok,
  false
)

// 8. formatNodeParamValue / parseNodeParamInput / getPassthroughConfigKeys
assert.strictEqual(formatNodeParamValue(undefined), '')
assert.strictEqual(formatNodeParamValue(['h3', 'h2']), 'h3, h2')
assert.strictEqual(formatNodeParamValue({ a: 1 }), '{"a":1}')
assert.strictEqual(formatNodeParamValue(true), 'true')
assert.strictEqual(formatNodeParamValue(30), '30')

assert.strictEqual(parseNodeParamInput('', 'string', 'abc'), undefined)
assert.deepStrictEqual(parseNodeParamInput('h3, h2, ', 'string-array', undefined), ['h3', 'h2'])
assert.strictEqual(parseNodeParamInput('30', 'number', undefined), 30)
assert.strictEqual(parseNodeParamInput('true', 'boolean', undefined), true)
assert.strictEqual(parseNodeParamInput('FALSE', 'boolean', undefined), false)
assert.strictEqual(parseNodeParamInput('tru', 'boolean', true), 'tru')
assert.strictEqual(parseNodeParamInput('chrome', 'string', undefined), 'chrome')

assert.deepStrictEqual(
  getPassthroughConfigKeys('anytls', {
    password: 'p',
    sni: 'www.bing.com',
    alpn: ['h3'],
    'fast-open': true,
    name: 'ignored-core-key',
  }),
  ['alpn', 'fast-open']
)

console.log('clash-node-yaml.check.ts passed')
