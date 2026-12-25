import assert from 'node:assert'
import {
  normalizeUsernameKey,
  validatePassword,
  validateRemark,
  validateUsername,
} from './user-validation'

// 用户名校验
assert.deepStrictEqual(validateUsername('alice'), { valid: true, value: 'alice' })
assert.deepStrictEqual(validateUsername('  Bob_01.test-2  '), { valid: true, value: 'Bob_01.test-2' })
assert.strictEqual(validateUsername('ab').valid, false)
assert.strictEqual(validateUsername('').valid, false)
assert.strictEqual(validateUsername(123).valid, false)
assert.strictEqual(validateUsername('a'.repeat(65)).valid, false)
assert.strictEqual(validateUsername('bad name').valid, false)
assert.strictEqual(validateUsername('用户@1').valid, false)

// 大小写不敏感查重 key
assert.strictEqual(normalizeUsernameKey('  Alice  '), 'alice')

// 密码校验
assert.deepStrictEqual(validatePassword('123456'), { valid: true, value: '123456' })
assert.strictEqual(validatePassword('12345').valid, false)
assert.strictEqual(validatePassword('a'.repeat(129)).valid, false)
assert.strictEqual(validatePassword(null).valid, false)

// 备注校验
assert.deepStrictEqual(validateRemark(undefined), { valid: true, value: '' })
assert.deepStrictEqual(validateRemark('  办公电脑  '), { valid: true, value: '办公电脑' })
assert.strictEqual(validateRemark('a'.repeat(201)).valid, false)
assert.strictEqual(validateRemark(123).valid, false)

console.log('user-validation.check.ts 全部通过')
