const USERNAME_REGEX = /^[a-zA-Z0-9._-]+$/

export type ValidationOutcome<T> = { valid: true; value: T } | { valid: false; error: string }

export function normalizeUsernameKey(username: string): string {
  return username.trim().toLowerCase()
}

export function validateUsername(raw: unknown): ValidationOutcome<string> {
  if (typeof raw !== 'string') {
    return { valid: false, error: '用户名格式无效' }
  }
  const trimmed = raw.trim()
  if (trimmed.length < 3) {
    return { valid: false, error: '用户名至少 3 个字符' }
  }
  if (trimmed.length > 64) {
    return { valid: false, error: '用户名长度不能超过 64 个字符' }
  }
  if (!USERNAME_REGEX.test(trimmed)) {
    return { valid: false, error: '用户名仅允许字母、数字、点、下划线和连字符' }
  }
  return { valid: true, value: trimmed }
}

export function validatePassword(raw: unknown, label = '密码'): ValidationOutcome<string> {
  if (typeof raw !== 'string') {
    return { valid: false, error: `${label}格式无效` }
  }
  if (raw.length < 6) {
    return { valid: false, error: `${label}至少 6 个字符` }
  }
  if (raw.length > 128) {
    return { valid: false, error: `${label}长度不能超过 128 个字符` }
  }
  return { valid: true, value: raw }
}

export function validateRemark(raw: unknown): ValidationOutcome<string> {
  if (raw === undefined || raw === null) {
    return { valid: true, value: '' }
  }
  if (typeof raw !== 'string') {
    return { valid: false, error: '备注格式无效' }
  }
  const trimmed = raw.trim()
  if (trimmed.length > 200) {
    return { valid: false, error: '备注长度不能超过 200 个字符' }
  }
  return { valid: true, value: trimmed }
}
