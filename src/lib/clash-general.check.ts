import assert from 'node:assert'
import yaml from 'js-yaml'
import {
  parseGeneral,
  parseGeneralYaml,
  serializeGeneral,
  serializeGeneralYaml,
  validateGeneral,
} from './clash-general'
import { ClashGenerator } from './clash-generator'

// 1. parseGeneral 提取非托管段顶层键并保留透传键（tun / sniffer / hosts）
{
  const fullYaml = `mixed-port: 7890
allow-lan: true
bind-address: "*"
mode: rule
log-level: info
ipv6: false
external-controller: 127.0.0.1:9090
tun:
  enable: true
  stack: system
sniffer:
  enable: true
dns:
  enable: true
proxies: []
proxy-groups: []
rules:
  - MATCH,DIRECT
`
  const parsed = parseGeneral(fullYaml)
  assert.strictEqual(parsed['mixed-port'], 7890)
  assert.strictEqual(parsed['allow-lan'], true)
  assert.strictEqual(parsed.mode, 'rule')
  assert.deepStrictEqual(parsed.tun, { enable: true, stack: 'system' })
  assert.deepStrictEqual(parsed.sniffer, { enable: true })
  assert.strictEqual('dns' in parsed, false)
  assert.strictEqual('proxies' in parsed, false)
  assert.strictEqual('proxy-groups' in parsed, false)
  assert.strictEqual('rules' in parsed, false)

  // YAML 往返
  const yamlText = serializeGeneralYaml(parsed)
  const reparsed = parseGeneralYaml(yamlText)
  assert.strictEqual(reparsed.ok, true)
  if (reparsed.ok) {
    assert.deepStrictEqual(serializeGeneral(reparsed.value), serializeGeneral(parsed))
  }
}

// 2. 删除顶层键 & ClashGenerator.generate 顶层键顺序保持在最前
{
  const baseTemplate = `mixed-port: 7890
allow-lan: true
secret: old-secret
tun:
  enable: true
dns:
  enable: true
  nameserver: [1.1.1.1]
proxies: []
proxy-groups:
  - name: Proxy
    type: select
    proxies: [DIRECT]
rules:
  - MATCH,Proxy
`
  const out = ClashGenerator.generate({
    template: baseTemplate,
    proxies: [],
    nodeMapping: { Proxy: ['DIRECT'] },
    removeUnusedGroups: true,
    general: serializeGeneral({
      'mixed-port': 7891,
      mode: 'global',
      hosts: { 'my.host': '127.0.0.1' },
    }),
  })
  const doc = yaml.load(out) as Record<string, unknown>
  assert.strictEqual(doc['mixed-port'], 7891)
  assert.strictEqual(doc.mode, 'global')
  assert.deepStrictEqual(doc.hosts, { 'my.host': '127.0.0.1' })
  // 被删除的 secret / allow-lan / tun 应不再出现
  assert.strictEqual('secret' in doc, false)
  assert.strictEqual('allow-lan' in doc, false)
  assert.strictEqual('tun' in doc, false)
  // 顶层基础键应排在托管段前面
  const keys = Object.keys(doc)
  assert.ok(keys.indexOf('mixed-port') < keys.indexOf('dns'))
  assert.ok(keys.indexOf('hosts') < keys.indexOf('proxies'))

  // 未传 general 时完全保持源模板顶层键
  const untouched = yaml.load(
    ClashGenerator.generate({
      template: baseTemplate,
      proxies: [],
      nodeMapping: { Proxy: ['DIRECT'] },
    })
  ) as Record<string, unknown>
  assert.strictEqual(untouched.secret, 'old-secret')
  assert.deepStrictEqual(untouched.tun, { enable: true })
}

// 3. 校验拦截：托管段键、非法端口、非法 mode/log-level、非布尔值、语法错误
{
  assert.strictEqual(parseGeneralYaml('').ok, true)
  assert.strictEqual(parseGeneralYaml('# only comment').ok, true)
  assert.strictEqual(parseGeneralYaml('mixed-port: [').ok, false)
  assert.strictEqual(parseGeneralYaml('- list item').ok, false)

  const withManaged = parseGeneralYaml('mixed-port: 7890\ndns:\n  enable: true')
  assert.strictEqual(withManaged.ok, false)
  if (!withManaged.ok) assert.ok(withManaged.error.includes('dns'))

  const badPort = parseGeneralYaml('mixed-port: 70000')
  assert.strictEqual(badPort.ok, false)

  const badBool = parseGeneralYaml('allow-lan: "yes"')
  assert.strictEqual(badBool.ok, false)

  assert.strictEqual(validateGeneral({ 'mixed-port': -1 }).ok, false)
  assert.strictEqual(validateGeneral({ 'mixed-port': 'abc' }).ok, false)
  assert.strictEqual(validateGeneral({ mode: 'invalid-mode' }).ok, false)
  assert.strictEqual(validateGeneral({ 'log-level': 'verbose' }).ok, false)
  assert.strictEqual(validateGeneral({ ipv6: 'true' }).ok, false)
  assert.strictEqual(validateGeneral({ rules: [] }).ok, false)
  assert.strictEqual(
    validateGeneral({
      'mixed-port': 7890,
      'allow-lan': true,
      mode: 'rule',
      'log-level': 'info',
    }).ok,
    true
  )
}

console.log('clash-general.check.ts 全部通过')
