import yaml from 'js-yaml'

export function isYamlPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

/**
 * 格式化 js-yaml 解析异常，提取 1-based 行号与简明原因
 */
export function formatYamlParseError(error: unknown): string {
  if (error && typeof error === 'object') {
    const err = error as {
      reason?: string
      message?: string
      mark?: { line?: number }
    }
    const linePrefix =
      typeof err.mark?.line === 'number' && Number.isFinite(err.mark.line)
        ? `第 ${err.mark.line + 1} 行：`
        : ''
    const detail = (err.reason || err.message || String(error)).trim()
    return `${linePrefix}YAML 语法错误 - ${detail}`
  }
  return `YAML 语法错误 - ${String(error)}`
}

/**
 * 以统一格式序列化配置区块为 YAML 文本（无末尾多余换行）
 */
export function dumpYamlSection(value: unknown): string {
  return yaml
    .dump(value, {
      indent: 2,
      lineWidth: -1,
      noRefs: true,
      sortKeys: false,
    })
    .trimEnd()
}

/**
 * 若 YAML 文档恰好是只包含单个 sectionKey 的映射对象，解包其内部值，
 * 以兼容用户直接粘贴带顶层键包装的 YAML 片段（如 `dns:\n  enable: true`）。
 */
export function unwrapSingleSectionKey(
  doc: unknown,
  sectionKey: string
): { unwrapped: boolean; value: unknown } {
  if (isYamlPlainObject(doc)) {
    const keys = Object.keys(doc)
    if (keys.length === 1 && keys[0] === sectionKey) {
      return { unwrapped: true, value: doc[sectionKey] }
    }
  }
  return { unwrapped: false, value: doc }
}
