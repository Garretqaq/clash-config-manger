import assert from 'node:assert'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  deleteRuleProviderCache,
  fetchAndCacheRuleProvider,
  getRuleProviderCacheSummary,
  readRuleProviderCache,
  type RuleProviderBufferFetcher,
} from './rule-provider-cache'

async function main() {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rp-cache-check-'))
  try {
    let nowMs = 1_700_000_000_000
    let fetchCount = 0
    let lastHeaders: Record<string, string> | undefined

    const mrsBytes = Buffer.from([0x00, 0x01, 0x7f, 0xff, 0xde, 0xad, 0xbe, 0xef])
    const target = {
      id: 'rp_test_mrs',
      url: 'https://cdn.example.com/rules/proxy.mrs',
      format: 'mrs',
      interval: 120,
    }

    // 1. miss 写入 + hit 读取（二进制字节完整一致）
    const fetcherMiss: RuleProviderBufferFetcher = async (_url, options) => {
      fetchCount += 1
      lastHeaders = options.headers
      return {
        status: 200,
        buffer: mrsBytes,
        headers: {
          etag: '"upstream-v1"',
          'last-modified': 'Wed, 21 Oct 2026 07:28:00 GMT',
        },
      }
    }

    const r1 = await fetchAndCacheRuleProvider(target, {
      cacheDir,
      now: () => nowMs,
      fetcher: fetcherMiss,
    })
    assert.strictEqual(r1.status, 'miss')
    assert.strictEqual(fetchCount, 1)
    assert.strictEqual(r1.meta.contentType, 'application/octet-stream')
    assert.strictEqual(r1.meta.upstreamEtag, '"upstream-v1"')
    assert.deepStrictEqual(r1.buffer, mrsBytes)

    // 有效期内再次读取 -> hit（不请求上游）
    nowMs += 30_000
    const r2 = await fetchAndCacheRuleProvider(target, {
      cacheDir,
      now: () => nowMs,
      fetcher: fetcherMiss,
    })
    assert.strictEqual(r2.status, 'hit')
    assert.strictEqual(fetchCount, 1)
    assert.deepStrictEqual(r2.buffer, mrsBytes)

    // 2. 超过 TTL -> 带 If-None-Match / If-Modified-Since，收到 304 返回 revalidated 并续期
    nowMs += 100_000
    const fetcher304: RuleProviderBufferFetcher = async (_url, options) => {
      fetchCount += 1
      lastHeaders = options.headers
      return { status: 304, buffer: Buffer.alloc(0), headers: {} }
    }
    const r3 = await fetchAndCacheRuleProvider(target, {
      cacheDir,
      now: () => nowMs,
      fetcher: fetcher304,
    })
    assert.strictEqual(r3.status, 'revalidated')
    assert.strictEqual(fetchCount, 2)
    assert.strictEqual(lastHeaders?.['If-None-Match'], '"upstream-v1"')
    assert.strictEqual(lastHeaders?.['If-Modified-Since'], 'Wed, 21 Oct 2026 07:28:00 GMT')
    assert.strictEqual(r3.meta.fetchedAt, nowMs)
    assert.deepStrictEqual(r3.buffer, mrsBytes)

    // 3. 超过 TTL 且上游异常 -> 降级 stale-cache
    nowMs += 130_000
    const fetcherFail: RuleProviderBufferFetcher = async () => {
      fetchCount += 1
      throw new Error('upstream timeout')
    }
    const r4 = await fetchAndCacheRuleProvider(target, {
      cacheDir,
      now: () => nowMs,
      fetcher: fetcherFail,
    })
    assert.strictEqual(r4.status, 'stale-cache')
    assert.strictEqual(fetchCount, 3)
    assert.deepStrictEqual(r4.buffer, mrsBytes)

    // 4. 无上游 ETag 时不应发送本地计算的 If-None-Match
    const noEtagTarget = {
      id: 'rp_no_etag',
      url: 'https://cdn.example.com/rules/no-etag.txt',
      format: 'text',
      interval: 60,
    }
    await fetchAndCacheRuleProvider(noEtagTarget, {
      cacheDir,
      now: () => nowMs,
      fetcher: async () => ({
        status: 200,
        buffer: Buffer.from('DOMAIN,example.com\n', 'utf8'),
        headers: {},
      }),
    })
    let noEtagReqHeaders: Record<string, string> | undefined
    nowMs += 70_000
    await fetchAndCacheRuleProvider(noEtagTarget, {
      cacheDir,
      now: () => nowMs,
      fetcher: async (_url, options) => {
        noEtagReqHeaders = options.headers
        return {
          status: 200,
          buffer: Buffer.from('DOMAIN,example.org\n', 'utf8'),
          headers: {},
        }
      },
    })
    assert.strictEqual(noEtagReqHeaders?.['If-None-Match'], undefined)

    // 5. URL 变更 -> 视为未命中并重新拉取
    const changedTarget = { ...target, url: 'https://cdn.example.com/rules/proxy-v2.mrs' }
    const summaryBefore = await getRuleProviderCacheSummary(changedTarget, cacheDir)
    assert.strictEqual(summaryBefore.cached, true)
    assert.strictEqual(summaryBefore.urlMatches, false)

    const v2Bytes = Buffer.from([0xca, 0xfe, 0xba, 0xbe])
    let v2Headers: Record<string, string> | undefined
    const r5 = await fetchAndCacheRuleProvider(changedTarget, {
      cacheDir,
      now: () => nowMs,
      fetcher: async (_url, options) => {
        v2Headers = options.headers
        return { status: 200, buffer: v2Bytes, headers: {} }
      },
    })
    assert.strictEqual(r5.status, 'miss')
    assert.strictEqual(v2Headers?.['If-None-Match'], undefined)
    assert.deepStrictEqual(r5.buffer, v2Bytes)

    // 6. 并发请求合并：同一 ID 并发 3 次只触发 1 次上游 fetcher
    const concurrentTarget = {
      id: 'rp_concurrent',
      url: 'https://cdn.example.com/rules/concurrent.yaml',
      format: 'yaml',
      interval: 60,
    }
    let concurrentCalls = 0
    const concurrentFetcher: RuleProviderBufferFetcher = async () => {
      concurrentCalls += 1
      await new Promise((resolve) => setTimeout(resolve, 25))
      return {
        status: 200,
        buffer: Buffer.from('payload:\n  - +.example.com\n', 'utf8'),
        headers: {},
      }
    }
    const [c1, c2, c3] = await Promise.all([
      fetchAndCacheRuleProvider(concurrentTarget, { cacheDir, now: () => nowMs, fetcher: concurrentFetcher }),
      fetchAndCacheRuleProvider(concurrentTarget, { cacheDir, now: () => nowMs, fetcher: concurrentFetcher }),
      fetchAndCacheRuleProvider(concurrentTarget, { cacheDir, now: () => nowMs, fetcher: concurrentFetcher }),
    ])
    assert.strictEqual(concurrentCalls, 1)
    assert.strictEqual(c1.status, 'miss')
    assert.strictEqual(c2.status, 'miss')
    assert.strictEqual(c3.status, 'miss')

    // 6b. 同 ID 不同 URL 的并发请求不应错误复用旧 URL 的在途结果
    const urlA = { id: 'rp_diff_url', url: 'https://cdn.example.com/rules/a.yaml', format: 'yaml', interval: 60 }
    const urlB = { id: 'rp_diff_url', url: 'https://cdn.example.com/rules/b.yaml', format: 'yaml', interval: 60 }
    let diffCalls = 0
    const diffFetcher: RuleProviderBufferFetcher = async (reqUrl) => {
      diffCalls += 1
      await new Promise((resolve) => setTimeout(resolve, reqUrl.endsWith('a.yaml') ? 30 : 5))
      return {
        status: 200,
        buffer: Buffer.from(reqUrl, 'utf8'),
        headers: {},
      }
    }
    const [resA, resB] = await Promise.all([
      fetchAndCacheRuleProvider(urlA, { cacheDir, now: () => nowMs, fetcher: diffFetcher }),
      fetchAndCacheRuleProvider(urlB, { cacheDir, now: () => nowMs, fetcher: diffFetcher }),
    ])
    assert.strictEqual(diffCalls, 2)
    assert.strictEqual(resA.buffer.toString('utf8'), urlA.url)
    assert.strictEqual(resB.buffer.toString('utf8'), urlB.url)

    // 7. 删除缓存会同时清理 .bin 和 .meta.json
    await deleteRuleProviderCache(target.id, cacheDir)
    assert.strictEqual(await readRuleProviderCache(target.id, cacheDir), null)
    const summaryAfterDelete = await getRuleProviderCacheSummary(target, cacheDir)
    assert.strictEqual(summaryAfterDelete.cached, false)

    console.log('rule-provider-cache self-check passed')
  } finally {
    await fs.rm(cacheDir, { recursive: true, force: true })
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
