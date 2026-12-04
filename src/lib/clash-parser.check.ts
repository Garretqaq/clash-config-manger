import assert from 'node:assert'
import { ClashParser } from './clash-parser'

// ---------- 新协议 URI ----------
const socks = ClashParser.parseUrl('socks://alice:secret@1.2.3.4:1080#Socks')
assert.ok(socks)
assert.strictEqual(socks.type, 'socks5')
assert.strictEqual(socks.server, '1.2.3.4')
assert.strictEqual(socks.port, 1080)
assert.strictEqual(socks.username, 'alice')
assert.strictEqual(socks.password, 'secret')
assert.strictEqual(socks.name, 'Socks')

const anytls = ClashParser.parseUrl('anytls://pass123@example.com?insecure=1&sni=t.example.com#Any')
assert.ok(anytls)
assert.strictEqual(anytls.type, 'anytls')
assert.strictEqual(anytls.port, 443)
assert.strictEqual(anytls.password, 'pass123')
assert.strictEqual(anytls['sni'], 't.example.com')
assert.strictEqual(anytls['skip-cert-verify'], true)

const tuic = ClashParser.parseUrl(
  'tuic://uuid-123:tuic-pass@example.com:443?sni=t.example.com&alpn=h3&congestion_control=bbr&udp_relay_mode=native&allow_insecure=1#TUIC'
)
assert.ok(tuic)
assert.strictEqual(tuic.type, 'tuic')
assert.strictEqual(tuic.uuid, 'uuid-123')
assert.strictEqual(tuic.password, 'tuic-pass')
assert.strictEqual(tuic['congestion-controller'], 'bbr')
assert.strictEqual(tuic['udp-relay-mode'], 'native')
assert.deepStrictEqual(tuic['alpn'], ['h3'])
assert.strictEqual(tuic['skip-cert-verify'], true)

const ssh = ClashParser.parseUrl('ssh://root:pw@example.com#SSH')
assert.ok(ssh)
assert.strictEqual(ssh.type, 'ssh')
assert.strictEqual(ssh.port, 22)
assert.strictEqual(ssh.username, 'root')
assert.strictEqual(ssh.password, 'pw')

// ---------- 无前缀快捷 SOCKS5 ----------
const quick = ClashParser.parseQuickSocksLine('10.0.0.1:1080:user:pa:ss')
assert.ok(quick)
assert.strictEqual(quick.server, '10.0.0.1')
assert.strictEqual(quick.port, 1080)
assert.strictEqual(quick.username, 'user')
assert.strictEqual(quick.password, 'pa:ss')

const quickV6 = ClashParser.parseQuickSocksLine('[2001:db8::1]:1080:bob:pw')
assert.ok(quickV6)
assert.strictEqual(quickV6.server, '2001:db8::1')
assert.strictEqual(quickV6.port, 1080)
assert.strictEqual(quickV6.username, 'bob')

assert.strictEqual(ClashParser.parseQuickSocksLine('10.0.0.1:99999:u:p'), null)
assert.strictEqual(ClashParser.parseQuickSocksLine('10.0.0.1:1080:u'), null)

// ---------- 快捷列表整份内容 ----------
const quickList = ClashParser.parseContent('10.0.0.1:1080:u1:p1\n[2001:db8::2]:1081:u2:p2')
assert.strictEqual(quickList.proxies?.length, 2)
assert.strictEqual(quickList.proxies?.[1].server, '2001:db8::2')

// 混合列表：URI + 快捷行
const mixed = ClashParser.parseContent(
  'socks5://u:p@a.example.com:1080#A\n10.0.0.2:1081:u2:p2'
)
assert.strictEqual(mixed.proxies?.length, 2)
assert.strictEqual(mixed.proxies?.[1].type, 'socks5')

// ---------- 合法 YAML 不得被误判 ----------
const yamlContent = `proxies:
  - name: n1
    type: socks5
    server: 1.1.1.1
    port: 1080
rules:
  - MATCH,DIRECT
`
const parsedYaml = ClashParser.parseContent(yamlContent)
assert.strictEqual(parsedYaml.proxies?.length, 1)
assert.deepStrictEqual(parsedYaml.rules, ['MATCH,DIRECT'])

// 形如 host:port:user:pass 的 YAML 标量不应被当成配置对象
const singleLine = ClashParser.parseContent('10.0.0.3:1080:u:p')
assert.strictEqual(singleLine.proxies?.length, 1)

console.log('clash-parser.check passed')
