import assert from 'node:assert'
import {
  MAX_SUBSCRIPTION_URLS,
  hasSubscriptionUrls,
  isValidHttpUrl,
  maskSubscriptionUrls,
  parseSubscriptionUrls,
  serializeMaskedSubscriptionUrls,
  serializeSubscriptionUrls,
  validateSubscriptionUrlsInput,
} from './subscription-urls'

// ---------- isValidHttpUrl ----------
assert.strictEqual(isValidHttpUrl('https://example.com/sub'), true)
assert.strictEqual(isValidHttpUrl('http://example.com:8080/sub?a=1'), true)
assert.strictEqual(isValidHttpUrl('ftp://example.com/sub'), false)
assert.strictEqual(isValidHttpUrl('javascript:alert(1)'), false)
assert.strictEqual(isValidHttpUrl('not-a-url'), false)
assert.strictEqual(isValidHttpUrl(''), false)

// ---------- parseSubscriptionUrls & serializeSubscriptionUrls ----------
assert.deepStrictEqual(parseSubscriptionUrls(null), [])
assert.deepStrictEqual(parseSubscriptionUrls(undefined), [])
assert.deepStrictEqual(parseSubscriptionUrls(''), [])
assert.deepStrictEqual(parseSubscriptionUrls('   \n \r\n  '), [])
assert.deepStrictEqual(
  parseSubscriptionUrls('https://a.example/sub'),
  ['https://a.example/sub']
)
assert.deepStrictEqual(
  parseSubscriptionUrls('  https://a.example/sub \r\n\n https://b.example/sub\nhttps://a.example/sub  '),
  ['https://a.example/sub', 'https://b.example/sub']
)
assert.deepStrictEqual(
  parseSubscriptionUrls([
    'https://a.example/sub\r\nhttps://b.example/sub',
    '  ',
    'https://b.example/sub',
    'https://c.example/sub',
  ]),
  ['https://a.example/sub', 'https://b.example/sub', 'https://c.example/sub']
)
assert.strictEqual(
  serializeSubscriptionUrls([
    'https://a.example/sub',
    'https://b.example/sub',
    'https://a.example/sub',
  ]),
  'https://a.example/sub\nhttps://b.example/sub'
)

// ---------- hasSubscriptionUrls ----------
assert.strictEqual(hasSubscriptionUrls(''), false)
assert.strictEqual(hasSubscriptionUrls('  \r\n  '), false)
assert.strictEqual(hasSubscriptionUrls(['', '   ']), false)
assert.strictEqual(hasSubscriptionUrls('https://a.example/sub'), true)
assert.strictEqual(hasSubscriptionUrls(['', 'https://a.example/sub']), true)

// ---------- validateSubscriptionUrlsInput ----------
assert.deepStrictEqual(validateSubscriptionUrlsInput({}), {
  ok: true,
  provided: false,
  urls: [],
  serialized: '',
})
assert.deepStrictEqual(validateSubscriptionUrlsInput({ url: null }), {
  ok: true,
  provided: false,
  urls: [],
  serialized: '',
})
assert.deepStrictEqual(validateSubscriptionUrlsInput({ url: '' }), {
  ok: true,
  provided: true,
  urls: [],
  serialized: '',
})
assert.deepStrictEqual(validateSubscriptionUrlsInput({ urls: [] }), {
  ok: true,
  provided: true,
  urls: [],
  serialized: '',
})
assert.deepStrictEqual(
  validateSubscriptionUrlsInput({
    url: 'https://a.example/sub\r\nhttps://b.example/sub\nhttps://a.example/sub',
  }),
  {
    ok: true,
    provided: true,
    urls: ['https://a.example/sub', 'https://b.example/sub'],
    serialized: 'https://a.example/sub\nhttps://b.example/sub',
  }
)
assert.deepStrictEqual(
  validateSubscriptionUrlsInput({
    urls: ['https://a.example/1', 'https://b.example/2\nhttps://c.example/3'],
    url: 'invalid-ignored-when-urls-provided',
  }),
  {
    ok: true,
    provided: true,
    urls: ['https://a.example/1', 'https://b.example/2', 'https://c.example/3'],
    serialized: 'https://a.example/1\nhttps://b.example/2\nhttps://c.example/3',
  }
)

// 非法类型
assert.deepStrictEqual(validateSubscriptionUrlsInput({ url: 123 }), {
  ok: false,
  error: '订阅链接格式无效',
})
assert.deepStrictEqual(validateSubscriptionUrlsInput({ urls: 'https://a.example/sub' }), {
  ok: false,
  error: '订阅链接列表格式无效',
})
assert.deepStrictEqual(validateSubscriptionUrlsInput({ urls: ['https://a.example/sub', 123] }), {
  ok: false,
  error: '订阅链接列表格式无效',
})

// 单条/多条非法协议文案
assert.deepStrictEqual(validateSubscriptionUrlsInput({ url: 'ftp://a.example/sub' }), {
  ok: false,
  error: '订阅链接必须为有效的 http 或 https URL',
})
assert.deepStrictEqual(
  validateSubscriptionUrlsInput({ urls: ['https://a.example/sub', 'not-a-url'] }),
  {
    ok: false,
    error: '第 2 条订阅链接必须为有效的 http 或 https URL',
  }
)

// 超过上限
const overLimit = Array.from(
  { length: MAX_SUBSCRIPTION_URLS + 1 },
  (_, idx) => `https://example.com/sub/${idx + 1}`
)
assert.deepStrictEqual(validateSubscriptionUrlsInput({ urls: overLimit }), {
  ok: false,
  error: `单条订阅最多支持 ${MAX_SUBSCRIPTION_URLS} 个链接`,
})

// 恰好上限（且允许去重后落入上限内）
const exactWithDup = [
  ...Array.from(
    { length: MAX_SUBSCRIPTION_URLS },
    (_, idx) => `https://example.com/sub/${idx + 1}`
  ),
  'https://example.com/sub/1',
]
const exactResult = validateSubscriptionUrlsInput({ urls: exactWithDup })
assert.strictEqual(exactResult.ok, true)
if (exactResult.ok) {
  assert.strictEqual(exactResult.urls.length, MAX_SUBSCRIPTION_URLS)
}

// ---------- maskSubscriptionUrls & serializeMaskedSubscriptionUrls ----------
const maskedList = maskSubscriptionUrls(
  'https://secret.airport.example/sub?token=1\nhttps://backup.example.org/feed?key=2'
)
assert.strictEqual(maskedList.length, 2)
assert.ok(!maskedList[0].includes('token=1'))
assert.ok(!maskedList[1].includes('key=2'))
assert.strictEqual(
  serializeMaskedSubscriptionUrls(
    'https://secret.airport.example/sub?token=1\nhttps://backup.example.org/feed?key=2'
  ),
  maskedList.join('\n')
)

console.log('subscription-urls.check.ts 全部通过')
