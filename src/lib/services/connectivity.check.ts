import assert from 'node:assert'
import dgram from 'node:dgram'
import net from 'node:net'
import {
  batchTestNodes,
  extractSni,
  getTestPort,
  selectProbeStrategy,
  testNodeConnectivity,
  type NodeTestData,
} from './connectivity'

function getUnusedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once('error', reject)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
  })
}

function startSilentTcpServer(): Promise<{ port: number; close: () => Promise<void> }> {
  return new Promise((resolve, reject) => {
    const sockets = new Set<net.Socket>()
    const server = net.createServer((sock) => {
      sockets.add(sock)
      sock.on('error', () => {})
      sock.once('close', () => sockets.delete(sock))
      sock.resume()
    })
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo
      resolve({
        port: addr.port,
        close: () =>
          new Promise<void>((done) => {
            for (const sock of Array.from(sockets)) {
              sock.destroy()
            }
            server.close(() => done())
          }),
      })
    })
  })
}

async function runTests() {
  // 1. 端口解析（mport / ports / 范围 / 列表 / 回退）
  assert.strictEqual(
    getTestPort({ port: 443, config: { mport: 20000 } }),
    20000
  )
  assert.strictEqual(
    getTestPort({ port: 443, config: { mport: '20000-30000' } }),
    20000
  )
  assert.strictEqual(
    getTestPort({ port: 443, config: { ports: '8443,9443' } }),
    8443
  )
  assert.strictEqual(
    getTestPort({ port: 443, config: { ports: 'bad, 30000-20000, 10000-10010' } }),
    10000
  )
  assert.strictEqual(
    getTestPort({ port: 443, config: { mport: '70000', ports: 'abc' } }),
    443
  )

  // 2. 协议策略分类与 SNI 提取
  assert.deepStrictEqual(
    selectProbeStrategy({ type: 'tailscale', server: '', config: {} }, 'smart'),
    { method: 'unsupported', reason: 'Tailscale 基于身份组网，不支持直连测试' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy({ type: 'wireguard', server: '1.2.3.4', config: {} }, 'smart'),
    { method: 'unsupported', reason: 'WireGuard 基于 UDP 密钥握手，不支持直连测试' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy({ type: 'openvpn', server: 'example.com', config: {} }, 'smart'),
    { method: 'unsupported', reason: 'OpenVPN (UDP) 不支持直连测试' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy({ type: 'openvpn', server: 'example.com', config: { proto: 'tcp-client' } }, 'smart'),
    { method: 'tcp' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy(
      { type: 'hysteria2', server: 'example.com', config: { obfs: 'salamander' } },
      'smart'
    ),
    { method: 'unsupported', reason: 'hysteria2 已启用混淆 (salamander)，不支持直连探测' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy({ type: 'hysteria2', server: 'example.com', config: {} }, 'smart'),
    { method: 'quic' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy({ type: 'hysteria2', server: 'example.com', config: {} }, 'tcp'),
    { method: 'unsupported', reason: 'UDP/QUIC 协议，请使用智能探测模式' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy(
      { type: 'hysteria', server: 'example.com', config: { protocol: 'wechat-video' } },
      'smart'
    ),
    { method: 'unsupported', reason: 'Hysteria (wechat-video) 不支持直连探测' }
  )

  assert.deepStrictEqual(
    selectProbeStrategy(
      { type: 'trojan', server: '1.2.3.4', config: { sni: 'cdn.example.com' } },
      'smart'
    ),
    { method: 'tls', servername: 'cdn.example.com' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy(
      { type: 'trojan', server: '1.2.3.4', config: { sni: 'cdn.example.com' } },
      'tcp'
    ),
    { method: 'tcp' }
  )
  assert.deepStrictEqual(
    selectProbeStrategy(
      { type: 'vless', server: 'example.com', config: { 'reality-opts': { 'public-key': 'abc' } } },
      'smart'
    ),
    { method: 'tls', servername: 'example.com' }
  )

  // extractSni 过滤 IP 字面量，仅返回有效域名
  assert.strictEqual(
    extractSni({ server: '1.1.1.1', config: { sni: '8.8.8.8', servername: '[::1]' } }),
    undefined
  )
  assert.strictEqual(
    extractSni({
      server: '1.1.1.1',
      config: { 'ws-opts': { headers: { Host: 'ws.example.com' } } },
    }),
    'ws.example.com'
  )

  // 3. 默认私网拦截（fail-closed）
  const prevAllowPrivate = process.env.ALLOW_PRIVATE_NETWORK
  delete process.env.ALLOW_PRIVATE_NETWORK
  const blockedRes = await testNodeConnectivity(
    { id: 'blocked-1', type: 'ss', server: '127.0.0.1', port: 1080, config: {} },
    1000
  )
  assert.strictEqual(blockedRes.status, 'failed')
  assert.strictEqual(blockedRes.connected, false)
  assert.strictEqual(blockedRes.latency, null)
  assert.ok(blockedRes.error?.includes('内网或保留地址'))

  process.env.ALLOW_PRIVATE_NETWORK = 'true'
  try {
    // 4. 本地 TCP 连通、TLS 超时与拒绝连接测试
    const tcpServer = await startSilentTcpServer()

    try {
      const okTcp = await testNodeConnectivity(
        { id: 'tcp-ok', type: 'ss', server: '127.0.0.1', port: tcpServer.port, config: {} },
        2000,
        undefined,
        { mode: 'smart' }
      )
      assert.strictEqual(okTcp.status, 'connected')
      assert.strictEqual(okTcp.connected, true)
      assert.strictEqual(okTcp.method, 'tcp')
      assert.strictEqual(okTcp.port, tcpServer.port)
      assert.ok(typeof okTcp.latency === 'number' && okTcp.latency >= 1)

      // 对只接受 TCP 而不发 TLS ServerHello 的本地端口做 TLS 探测 -> 验证 TLS 握手超时
      const tlsTimeout = await testNodeConnectivity(
        { id: 'tls-timeout', type: 'trojan', server: '127.0.0.1', port: tcpServer.port, config: {} },
        600,
        undefined,
        { mode: 'smart' }
      )
      assert.strictEqual(tlsTimeout.status, 'failed')
      assert.strictEqual(tlsTimeout.connected, false)
      assert.strictEqual(tlsTimeout.method, 'tls')
      assert.strictEqual(tlsTimeout.error, 'TLS 握手超时')
    } finally {
      await tcpServer.close()
    }

    const closedPort = await getUnusedPort()
    const refusedTcp = await testNodeConnectivity(
      { id: 'tcp-refused', type: 'ss', server: '127.0.0.1', port: closedPort, config: {} },
      1500
    )
    assert.strictEqual(refusedTcp.status, 'failed')
    assert.strictEqual(refusedTcp.connected, false)
    assert.strictEqual(refusedTcp.error, '端口拒绝连接')

    // 5. 本地 UDP/QUIC 模拟服务端测试
    const udpServer = dgram.createSocket('udp4')
    let receivedQuicProbe = false
    udpServer.on('message', (msg, rinfo) => {
      if (
        msg.length >= 1200 &&
        (msg[0] & 0x80) !== 0 &&
        msg.readUInt32BE(1) === 0x0a0a0a0a
      ) {
        receivedQuicProbe = true
        // 构造简化的 RFC 9000 Version Negotiation 包（Long Header, Version = 0x00000000）
        const vn = Buffer.alloc(16, 0)
        vn[0] = 0x80
        vn.writeUInt32BE(0x00000000, 1)
        vn[5] = 4
        vn.writeUInt32BE(0x00000001, 12)
        udpServer.send(vn, rinfo.port, rinfo.address)
      }
    })
    await new Promise<void>((resolve) => udpServer.bind(0, '127.0.0.1', resolve))
    const udpPort = udpServer.address().port

    try {
      const quicRes = await testNodeConnectivity(
        { id: 'quic-ok', type: 'hysteria2', server: '127.0.0.1', port: udpPort, config: {} },
        1500,
        undefined,
        { mode: 'smart' }
      )
      assert.strictEqual(receivedQuicProbe, true)
      assert.strictEqual(quicRes.status, 'connected')
      assert.strictEqual(quicRes.connected, true)
      assert.strictEqual(quicRes.method, 'quic')
      assert.ok(typeof quicRes.latency === 'number' && quicRes.latency >= 1)
    } finally {
      await new Promise<void>((resolve) => udpServer.close(() => resolve()))
    }

    // 6. 批量流式回调与 AbortSignal 中途取消
    const holdServer = await startSilentTcpServer()

    try {
      const controller = new AbortController()
      const streamed: string[] = []
      const batchNodes: NodeTestData[] = [
        { id: 'n1', type: 'tailscale', server: '', port: 0, config: {} },
        { id: 'n2', type: 'ss', server: '127.0.0.1', port: holdServer.port, config: {} },
        { id: 'n3', type: 'trojan', server: '127.0.0.1', port: holdServer.port, config: {} },
        { id: 'n4', type: 'trojan', server: '127.0.0.1', port: holdServer.port, config: {} },
      ]

      const batchRes = await batchTestNodes(batchNodes, {
        concurrency: 1,
        timeout: 2000,
        mode: 'smart',
        signal: controller.signal,
        onResult: (result, completed) => {
          streamed.push(`${completed}:${result.nodeId}:${result.status}`)
          if (completed === 2) {
            controller.abort()
          }
        },
      })

      assert.strictEqual(streamed.length, 2)
      assert.strictEqual(batchRes.length, 4)
      assert.strictEqual(batchRes[0].status, 'unsupported')
      assert.strictEqual(batchRes[1].status, 'connected')
      assert.strictEqual(batchRes[2].error, '测试已取消')
      assert.strictEqual(batchRes[3].error, '测试已取消')
    } finally {
      await holdServer.close()
    }
  } finally {
    if (prevAllowPrivate === undefined) {
      delete process.env.ALLOW_PRIVATE_NETWORK
    } else {
      process.env.ALLOW_PRIVATE_NETWORK = prevAllowPrivate
    }
  }
}

let testsCompleted = false
process.on('beforeExit', () => {
  if (!testsCompleted) {
    console.error('connectivity.check.ts exited unexpectedly before completing all assertions')
    process.exit(1)
  }
})

runTests()
  .then(() => {
    testsCompleted = true
    console.log('connectivity.check.ts: all assertions passed')
  })
  .catch((err) => {
    testsCompleted = true
    console.error(err)
    process.exit(1)
  })
