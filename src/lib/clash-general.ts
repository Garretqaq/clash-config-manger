import yaml from 'js-yaml'
import {
  dumpYamlSection,
  formatYamlParseError,
  isYamlPlainObject,
} from './clash-yaml-utils'

/** 由独立区块编辑器管理的顶层键，不归入基础配置 */
export const MANAGED_SECTION_KEYS = new Set([
  'proxies',
  'proxy-groups',
  'proxy-providers',
  'rules',
  'rule-providers',
  'dns',
])

export const GENERAL_MODES = ['rule', 'global', 'direct'] as const
export const GENERAL_LOG_LEVELS = ['silent', 'error', 'warning', 'info', 'debug'] as const

export const GENERAL_PORT_KEYS = [
  'mixed-port',
  'port',
  'socks-port',
  'redir-port',
  'tproxy-port',
] as const

export const GENERAL_BOOL_KEYS = [
  'allow-lan',
  'ipv6',
  'unified-delay',
  'tcp-concurrent',
] as const

export const GENERAL_STRING_KEYS = [
  'bind-address',
  'mode',
  'log-level',
  'external-controller',
  'secret',
] as const

export const GENERAL_FIRST_CLASS_KEYS = [
  'mixed-port',
  'allow-lan',
  'bind-address',
  'mode',
  'log-level',
  'ipv6',
  'external-controller',
  'secret',
  'unified-delay',
  'tcp-concurrent',
] as const

const PORT_KEY_SET = new Set<string>(GENERAL_PORT_KEYS)
const BOOL_KEY_SET = new Set<string>(GENERAL_BOOL_KEYS)
const STRING_KEY_SET = new Set<string>(GENERAL_STRING_KEYS)
const MODE_SET = new Set<string>(GENERAL_MODES)
const LOG_LEVEL_SET = new Set<string>(GENERAL_LOG_LEVELS)

export type GeneralConfig = Record<string, unknown>

/**
 * 从完整 Clash YAML 提取不在 MANAGED_SECTION_KEYS 中的顶层键，保留原始顺序
 */
export function parseGeneral(content: string): GeneralConfig {
  let doc: unknown
  try {
    doc = yaml.load(content)
  } catch {
    return {}
  }
  if (!isYamlPlainObject(doc)) return {}

  const result: GeneralConfig = {}
  for (const [key, value] of Object.entries(doc)) {
    if (MANAGED_SECTION_KEYS.has(key) || value === undefined) continue
    result[key] = value
  }
  return result
}

/**
 * 序列化基础配置：过滤托管段、null/undefined、空字符串；规范化端口数值
 */
export function serializeGeneral(general: GeneralConfig): Record<string, unknown> {
  const out: Record<string, unknown> = {}

  for (const [key, value] of Object.entries(general)) {
    if (MANAGED_SECTION_KEYS.has(key)) continue
    if (value === null || value === undefined) continue

    if (PORT_KEY_SET.has(key)) {
      if (typeof value === 'number') {
        out[key] = value
        continue
      }
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed === '') continue
        const parsed = Number(trimmed)
        out[key] = Number.isFinite(parsed) ? parsed : value
        continue
      }
      out[key] = value
      continue
    }

    if (STRING_KEY_SET.has(key)) {
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (trimmed !== '') out[key] = trimmed
      } else {
        out[key] = value
      }
      continue
    }

    out[key] = value
  }

  return out
}

function isValidPortValue(value: unknown): boolean {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 0 && value <= 65535
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (!trimmed) return true
    if (!/^\d+$/.test(trimmed)) return false
    const num = Number(trimmed)
    return Number.isInteger(num) && num >= 0 && num <= 65535
  }
  return false
}

/**
 * 校验基础配置字段：禁止托管段键、端口范围、mode/log-level 枚举、布尔类型
 */
export function validateGeneral(general: GeneralConfig): { ok: boolean; errors: string[] } {
  const errors: string[] = []

  for (const [key, value] of Object.entries(general)) {
    if (MANAGED_SECTION_KEYS.has(key)) {
      errors.push(`基础配置中不能包含「${key}」，请在对应的配置区块中编辑`)
      continue
    }
    if (value === null || value === undefined) continue

    if (PORT_KEY_SET.has(key)) {
      if (!isValidPortValue(value)) {
        errors.push(`${key} 必须是 0 到 65535 之间的整数`)
      }
      continue
    }

    if (BOOL_KEY_SET.has(key)) {
      if (typeof value !== 'boolean') {
        errors.push(`${key} 必须是布尔值（true 或 false）`)
      }
      continue
    }

    if (key === 'mode') {
      if (typeof value !== 'string') {
        errors.push('mode 必须是字符串（rule / global / direct）')
      } else {
        const trimmed = value.trim()
        if (trimmed !== '' && !MODE_SET.has(trimmed.toLowerCase())) {
          errors.push(`mode 非法：${trimmed}（可选 ${GENERAL_MODES.join(' / ')}）`)
        }
      }
      continue
    }

    if (key === 'log-level') {
      if (typeof value !== 'string') {
        errors.push('log-level 必须是字符串（silent / error / warning / info / debug）')
      } else {
        const trimmed = value.trim()
        if (trimmed !== '' && !LOG_LEVEL_SET.has(trimmed.toLowerCase())) {
          errors.push(`log-level 非法：${trimmed}（可选 ${GENERAL_LOG_LEVELS.join(' / ')}）`)
        }
      }
      continue
    }

    if (STRING_KEY_SET.has(key) && typeof value !== 'string' && typeof value !== 'number') {
      errors.push(`${key} 必须是字符串`)
    }
  }

  return { ok: errors.length === 0, errors }
}

/**
 * 将基础配置序列化为区块 YAML 文本
 */
export function serializeGeneralYaml(general: GeneralConfig): string {
  const serialized = serializeGeneral(general)
  if (Object.keys(serialized).length === 0) return ''
  return dumpYamlSection(serialized)
}

/**
 * 解析并校验基础配置 YAML 文本
 */
export function parseGeneralYaml(
  text: string
): { ok: true; value: GeneralConfig } | { ok: false; error: string } {
  if (!text.trim()) {
    return { ok: true, value: {} }
  }

  let doc: unknown
  try {
    doc = yaml.load(text)
  } catch (error) {
    return { ok: false, error: formatYamlParseError(error) }
  }

  if (doc === undefined || doc === null) {
    return { ok: true, value: {} }
  }

  if (!isYamlPlainObject(doc)) {
    return { ok: false, error: '基础配置 YAML 必须是键值对映射对象' }
  }

  const next: GeneralConfig = {}

  for (const [key, value] of Object.entries(doc)) {
    if (MANAGED_SECTION_KEYS.has(key)) {
      return {
        ok: false,
        error: `基础配置中不能包含「${key}」，请在对应的配置区块中编辑`,
      }
    }
    if (value === undefined || value === null) continue

    if (BOOL_KEY_SET.has(key)) {
      if (typeof value !== 'boolean') {
        return { ok: false, error: `${key} 必须是布尔值（true 或 false）` }
      }
      next[key] = value
      continue
    }

    if (PORT_KEY_SET.has(key)) {
      if (typeof value === 'number') {
        if (!Number.isInteger(value) || value < 0 || value > 65535) {
          return { ok: false, error: `${key} 必须是 0 到 65535 之间的整数` }
        }
        next[key] = value
        continue
      }
      if (typeof value === 'string') {
        const trimmed = value.trim()
        if (!trimmed) continue
        if (!/^\d+$/.test(trimmed)) {
          return { ok: false, error: `${key} 必须是 0 到 65535 之间的整数` }
        }
        const parsed = Number(trimmed)
        if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
          return { ok: false, error: `${key} 必须是 0 到 65535 之间的整数` }
        }
        next[key] = parsed
        continue
      }
      return { ok: false, error: `${key} 必须是 0 到 65535 之间的整数` }
    }

    if (key === 'mode' || key === 'log-level') {
      if (typeof value !== 'string') {
        return { ok: false, error: `${key} 必须是字符串` }
      }
      next[key] = value.trim()
      continue
    }

    if (STRING_KEY_SET.has(key)) {
      if (typeof value !== 'string' && typeof value !== 'number') {
        return { ok: false, error: `${key} 必须是字符串` }
      }
      next[key] = String(value).trim()
      continue
    }

    next[key] = value
  }

  return { ok: true, value: next }
}
