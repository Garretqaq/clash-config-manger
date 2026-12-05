export const NODE_POOL_MAX_VISIBLE = 12
export const NODE_POOL_LOAD_MORE_STEP = 24
export const GROUP_CARD_MAX_VISIBLE = 6
export const GROUP_CARD_LOAD_MORE_STEP = 20

export interface VisibleNodesSlice<T> {
  visibleItems: T[]
  visibleCount: number
  totalCount: number
  hiddenCount: number
  isExpanded: boolean
  canExpand: boolean
  canCollapse: boolean
}

function normalizePositiveInt(value: number, fallback = 1): number {
  if (!Number.isFinite(value)) return fallback
  return Math.max(1, Math.floor(value))
}

/**
 * 按当前展开上限裁剪待展示的节点列表，返回裁剪切片及展开/收起状态标志
 */
export function resolveVisibleNodes<T>(
  items: T[],
  limit: number | null,
  maxVisible: number
): VisibleNodesSlice<T> {
  const totalCount = items.length
  const safeMax = normalizePositiveInt(maxVisible)

  if (totalCount <= safeMax) {
    return {
      visibleItems: items,
      visibleCount: totalCount,
      totalCount,
      hiddenCount: 0,
      isExpanded: false,
      canExpand: false,
      canCollapse: false,
    }
  }

  if (limit === null) {
    return {
      visibleItems: items,
      visibleCount: totalCount,
      totalCount,
      hiddenCount: 0,
      isExpanded: true,
      canExpand: false,
      canCollapse: true,
    }
  }

  const normalizedLimit = Number.isFinite(limit) ? Math.floor(limit) : safeMax
  const effectiveCount = Math.min(Math.max(safeMax, normalizedLimit), totalCount)
  const hiddenCount = totalCount - effectiveCount
  const visibleItems = hiddenCount === 0 ? items : items.slice(0, effectiveCount)
  const isExpanded = effectiveCount > safeMax

  return {
    visibleItems,
    visibleCount: visibleItems.length,
    totalCount,
    hiddenCount,
    isExpanded,
    canExpand: hiddenCount > 0,
    canCollapse: isExpanded,
  }
}

/**
 * 计算点击「展开更多」后的下一个展示上限；到达或超过总数时返回 null（代表完全展开）
 */
export function computeNextVisibleLimit(
  currentLimit: number | null,
  totalCount: number,
  maxVisible: number,
  step: number
): number | null {
  if (currentLimit === null) return null

  const safeMax = normalizePositiveInt(maxVisible)
  const safeStep = normalizePositiveInt(step)
  const normalizedCurrent = Number.isFinite(currentLimit)
    ? Math.max(safeMax, Math.floor(currentLimit))
    : safeMax

  const next = normalizedCurrent + safeStep
  return next >= totalCount ? null : next
}
