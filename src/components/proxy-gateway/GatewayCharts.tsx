"use client"

import { useEffect, useId, useRef, useState, type MouseEvent } from "react"
import { cn } from "@/lib/utils"

/**
 * 代理网关监控图表组件库（零第三方依赖纯 SVG，自动适配亮/暗主题 CSS 变量）。
 * @author sgz
 * @since 2026-12-04
 */

export interface TrendSeries {
  label: string
  color: string
  values: number[]
}

export interface AreaTrendChartProps {
  timestamps: string[]
  primary: TrendSeries
  secondary?: TrendSeries
  formatValue: (value: number) => string
  height?: number
  minYMax?: number
  emptyText?: string
}

function computeNiceMax(rawMax: number, minYMax = 4): number {
  const target = Math.max(rawMax, minYMax)
  if (target <= 0 || !Number.isFinite(target)) return minYMax
  const exp = Math.floor(Math.log10(target))
  const base = 10 ** exp
  const fraction = target / base
  let niceFraction = 10
  if (fraction <= 1) niceFraction = 1
  else if (fraction <= 2) niceFraction = 2
  else if (fraction <= 4) niceFraction = 4
  else if (fraction <= 5) niceFraction = 5
  else if (fraction <= 8) niceFraction = 8
  return niceFraction * base
}

function formatShortTime(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ""
  return d.toLocaleTimeString("zh-CN", { hour12: false })
}

export function AreaTrendChart({
  timestamps,
  primary,
  secondary,
  formatValue,
  height = 148,
  minYMax = 4,
  emptyText = "正在收集采样点（每 3 秒采集一次）…",
}: AreaTrendChartProps) {
  const uid = useId().replace(/:/g, "")
  const containerRef = useRef<HTMLDivElement | null>(null)
  const [containerWidth, setContainerWidth] = useState(640)
  const [hoverIndex, setHoverIndex] = useState<number | null>(null)

  const count = timestamps.length
  const hasData = count >= 2

  useEffect(() => {
    if (!hasData) return
    const el = containerRef.current
    if (!el) return

    const updateWidth = (rawWidth: number) => {
      if (rawWidth <= 0) return
      const next = Math.max(240, Math.round(rawWidth))
      setContainerWidth((prev) => (prev === next ? prev : next))
    }

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver((entries) => {
        const measured = entries[0]?.contentRect.width ?? el.clientWidth
        updateWidth(measured)
      })
      observer.observe(el)
      return () => observer.disconnect()
    }

    const rafId = window.requestAnimationFrame(() => updateWidth(el.clientWidth))
    const handleResize = () => updateWidth(el.clientWidth)
    window.addEventListener("resize", handleResize)
    return () => {
      window.cancelAnimationFrame(rafId)
      window.removeEventListener("resize", handleResize)
    }
  }, [hasData])

  if (!hasData) {
    return (
      <div
        className="flex items-center justify-center rounded-md border border-dashed border-border/70 bg-muted/15 text-[12px] text-muted-foreground"
        style={{ height }}
      >
        {emptyText}
      </div>
    )
  }

  const vbW = containerWidth
  const vbH = height
  const padLeft = 58
  const padRight = 14
  const padTop = 12
  const padBottom = 22
  const plotW = Math.max(1, vbW - padLeft - padRight)
  const plotH = Math.max(1, vbH - padTop - padBottom)

  const allValues = secondary ? [...primary.values, ...secondary.values] : primary.values
  const rawMax = allValues.reduce((m, v) => (Number.isFinite(v) && v > m ? v : m), 0)
  const yMax = computeNiceMax(rawMax, minYMax)

  const xAt = (index: number) =>
    count <= 1 ? padLeft : padLeft + (index / (count - 1)) * plotW
  const yAt = (value: number) => {
    const clamped = Math.max(0, Math.min(yMax, Number.isFinite(value) ? value : 0))
    return padTop + plotH - (clamped / yMax) * plotH
  }

  const buildPath = (values: number[]) => {
    const pts = values.slice(0, count).map((v, idx) => `${xAt(idx).toFixed(1)},${yAt(v).toFixed(1)}`)
    const line = pts.join(" ")
    const lastX = xAt(Math.min(count, values.length) - 1).toFixed(1)
    const firstX = xAt(0).toFixed(1)
    const baseY = (padTop + plotH).toFixed(1)
    const area = `M${firstX},${baseY} L${pts.join(" L")} L${lastX},${baseY} Z`
    return { line, area }
  }

  const primaryPaths = buildPath(primary.values)
  const secondaryPaths = secondary ? buildPath(secondary.values) : null

  const activeIdx =
    hoverIndex !== null && hoverIndex >= 0 && hoverIndex < count ? hoverIndex : null
  const midIdx = Math.floor((count - 1) / 2)
  const labelIndices = count >= 3 ? [0, midIdx, count - 1] : [0, count - 1]

  const handleMouseMove = (event: MouseEvent<SVGSVGElement>) => {
    const svg = event.currentTarget
    let svgX: number | null = null

    const ctm = typeof svg.getScreenCTM === "function" ? svg.getScreenCTM() : null
    if (ctm && typeof svg.createSVGPoint === "function") {
      try {
        const pt = svg.createSVGPoint()
        pt.x = event.clientX
        pt.y = event.clientY
        const transformed = pt.matrixTransform(ctm.inverse())
        if (Number.isFinite(transformed.x)) {
          svgX = transformed.x
        }
      } catch {
        svgX = null
      }
    }

    if (svgX === null) {
      const rect = svg.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0) return
      const scale = Math.min(rect.width / vbW, rect.height / vbH)
      if (scale <= 0) return
      const offsetX = (rect.width - vbW * scale) / 2
      svgX = (event.clientX - rect.left - offsetX) / scale
    }

    if (svgX < padLeft - 10 || svgX > vbW - padRight + 10) {
      setHoverIndex(null)
      return
    }

    const ratio = (svgX - padLeft) / plotW
    const idx = Math.max(0, Math.min(count - 1, Math.round(ratio * (count - 1))))
    setHoverIndex(idx)
  }

  const activeX = activeIdx !== null ? xAt(activeIdx) : 0
  const activePrimaryVal = activeIdx !== null ? (primary.values[activeIdx] ?? 0) : 0
  const activeSecondaryVal =
    activeIdx !== null && secondary ? (secondary.values[activeIdx] ?? 0) : null
  const activeTime = activeIdx !== null ? formatShortTime(timestamps[activeIdx]) : ""

  return (
    <div ref={containerRef} className="relative select-none">
      <svg
        viewBox={`0 0 ${vbW} ${vbH}`}
        className="block w-full overflow-visible"
        style={{ height }}
        onMouseMove={handleMouseMove}
        onMouseLeave={() => setHoverIndex(null)}
      >
        <defs>
          <linearGradient id={`grad-p-${uid}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={primary.color} stopOpacity="0.24" />
            <stop offset="100%" stopColor={primary.color} stopOpacity="0.01" />
          </linearGradient>
          {secondary && (
            <linearGradient id={`grad-s-${uid}`} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={secondary.color} stopOpacity="0.2" />
              <stop offset="100%" stopColor={secondary.color} stopOpacity="0.01" />
            </linearGradient>
          )}
        </defs>

        {/* 水平参考网格 */}
        <g stroke="hsl(var(--border))" strokeWidth="1">
          <line x1={padLeft} y1={padTop} x2={vbW - padRight} y2={padTop} strokeDasharray="3 3" />
          <line
            x1={padLeft}
            y1={padTop + plotH / 2}
            x2={vbW - padRight}
            y2={padTop + plotH / 2}
            strokeDasharray="3 3"
          />
          <line x1={padLeft} y1={padTop + plotH} x2={vbW - padRight} y2={padTop + plotH} />
        </g>

        {/* Y 轴刻度 */}
        <g
          fill="hsl(var(--muted-foreground))"
          fontSize="10"
          textAnchor="end"
          style={{ fontFamily: "var(--font-mono), ui-monospace, monospace" }}
        >
          <text x={padLeft - 6} y={padTop + 4}>
            {formatValue(yMax)}
          </text>
          <text x={padLeft - 6} y={padTop + plotH / 2 + 4}>
            {formatValue(Math.round(yMax / 2))}
          </text>
          <text x={padLeft - 6} y={padTop + plotH + 4}>
            {formatValue(0)}
          </text>
        </g>

        {/* X 轴时间刻度 */}
        <g
          fill="hsl(var(--muted-foreground))"
          fontSize="10"
          style={{ fontFamily: "var(--font-mono), ui-monospace, monospace" }}
        >
          {labelIndices.map((idx, i) => {
            const anchor = i === 0 ? "start" : i === labelIndices.length - 1 ? "end" : "middle"
            return (
              <text key={idx} x={xAt(idx)} y={vbH - 4} textAnchor={anchor}>
                {formatShortTime(timestamps[idx])}
              </text>
            )
          })}
        </g>

        {/* 副序列（如有） */}
        {secondary && secondaryPaths && (
          <>
            <path d={secondaryPaths.area} fill={`url(#grad-s-${uid})`} />
            <polyline
              fill="none"
              stroke={secondary.color}
              strokeWidth="1.75"
              strokeLinejoin="round"
              strokeLinecap="round"
              points={secondaryPaths.line}
            />
          </>
        )}

        {/* 主序列 */}
        <path d={primaryPaths.area} fill={`url(#grad-p-${uid})`} />
        <polyline
          fill="none"
          stroke={primary.color}
          strokeWidth="2"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={primaryPaths.line}
        />

        {/* 末尾活跃点或悬停指示 */}
        {activeIdx !== null ? (
          <g>
            <line
              x1={activeX}
              y1={padTop}
              x2={activeX}
              y2={padTop + plotH}
              stroke="hsl(var(--muted-foreground))"
              strokeOpacity="0.45"
              strokeDasharray="3 3"
              strokeWidth="1"
            />
            {secondary && activeSecondaryVal !== null && (
              <circle
                cx={activeX}
                cy={yAt(activeSecondaryVal)}
                r="3.5"
                fill={secondary.color}
                stroke="hsl(var(--card))"
                strokeWidth="1.5"
              />
            )}
            <circle
              cx={activeX}
              cy={yAt(activePrimaryVal)}
              r="4"
              fill={primary.color}
              stroke="hsl(var(--card))"
              strokeWidth="1.5"
            />
          </g>
        ) : (
          <g>
            {secondary && secondary.values.length > 0 && (
              <circle
                cx={xAt(count - 1)}
                cy={yAt(secondary.values[count - 1] ?? 0)}
                r="2.8"
                fill={secondary.color}
              />
            )}
            <circle
              cx={xAt(count - 1)}
              cy={yAt(primary.values[count - 1] ?? 0)}
              r="3.2"
              fill={primary.color}
            />
          </g>
        )}
      </svg>

      {activeIdx !== null && (
        <div
          className={cn(
            "pointer-events-none absolute top-1 z-10 rounded-md border bg-popover/95 px-2 py-1 text-[11px] shadow-soft backdrop-blur-sm",
            activeIdx > count / 2 ? "left-16" : "right-2"
          )}
        >
          <div className="font-mono text-[10px] text-muted-foreground">{activeTime}</div>
          <div className="mt-0.5 flex items-center gap-2 font-mono tabular-nums">
            <span className="inline-flex items-center gap-1">
              <span
                className="h-2 w-2 rounded-sm"
                style={{ backgroundColor: primary.color }}
              />
              {primary.label} {formatValue(activePrimaryVal)}
            </span>
            {secondary && activeSecondaryVal !== null && (
              <span className="inline-flex items-center gap-1">
                <span
                  className="h-2 w-2 rounded-sm"
                  style={{ backgroundColor: secondary.color }}
                />
                {secondary.label} {formatValue(activeSecondaryVal)}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export interface DonutSegment {
  label: string
  value: number
  color: string
}

export interface DonutChartProps {
  segments: DonutSegment[]
  centerValue: string | number
  centerLabel: string
  size?: number
}

export function DonutChart({
  segments,
  centerValue,
  centerLabel,
  size = 96,
}: DonutChartProps) {
  const r = 36
  const circumference = 2 * Math.PI * r
  const total = segments.reduce((sum, item) => sum + Math.max(0, item.value), 0)

  let offset = 0
  const arcs =
    total > 0
      ? segments
          .filter((item) => item.value > 0)
          .map((item) => {
            const length = (item.value / total) * circumference
            const currentOffset = offset
            offset += length
            return { ...item, length, offset: currentOffset }
          })
      : []

  return (
    <svg viewBox="0 0 100 100" width={size} height={size} className="shrink-0">
      <circle
        cx="50"
        cy="50"
        r={r}
        fill="none"
        stroke="hsl(var(--muted))"
        strokeWidth="12"
      />
      {arcs.map((arc) => (
        <circle
          key={arc.label}
          cx="50"
          cy="50"
          r={r}
          fill="none"
          stroke={arc.color}
          strokeWidth="12"
          strokeDasharray={`${arc.length} ${circumference}`}
          strokeDashoffset={-arc.offset}
          transform="rotate(-90 50 50)"
        />
      ))}
      <text
        x="50"
        y="48"
        textAnchor="middle"
        fontSize="16"
        fontWeight="600"
        fill="hsl(var(--foreground))"
        style={{ fontFamily: "var(--font-mono), ui-monospace, monospace" }}
      >
        {centerValue}
      </text>
      <text
        x="50"
        y="62"
        textAnchor="middle"
        fontSize="9.5"
        fill="hsl(var(--muted-foreground))"
      >
        {centerLabel}
      </text>
    </svg>
  )
}

export interface BarItem {
  key: string
  label: string
  subLabel?: string
  value: number
  valueLabel: string
  color?: string
}

export interface HorizontalBarListProps {
  items: BarItem[]
  max?: number
  emptyText?: string
  activeKey?: string | null
  onSelect?: (key: string) => void
}

export function HorizontalBarList({
  items,
  max,
  emptyText = "暂无统计数据",
  activeKey,
  onSelect,
}: HorizontalBarListProps) {
  if (items.length === 0) {
    return (
      <div className="flex h-24 items-center justify-center text-[12px] text-muted-foreground">
        {emptyText}
      </div>
    )
  }

  const maxVal =
    max && max > 0
      ? max
      : items.reduce((m, item) => (item.value > m ? item.value : m), 0) || 1
  const hasActive = Boolean(activeKey)

  return (
    <div className={onSelect ? "space-y-1.5" : "space-y-2.5"}>
      {items.map((item) => {
        const rawPct = (Math.max(0, item.value) / maxVal) * 100
        const widthPct = item.value > 0 ? Math.min(100, Math.max(3, rawPct)) : 0
        const isActive = activeKey === item.key
        const inner = (
          <>
            <div className="flex items-center justify-between gap-2 text-[11px]">
              <div className="flex min-w-0 items-center gap-1.5">
                <span className="truncate font-medium text-foreground" title={item.label}>
                  {item.label}
                </span>
                {item.subLabel && (
                  <span className="truncate text-muted-foreground" title={item.subLabel}>
                    {item.subLabel}
                  </span>
                )}
              </div>
              <span className="shrink-0 font-mono tabular-nums text-foreground">
                {item.valueLabel}
              </span>
            </div>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div
                className="h-full rounded-full transition-all duration-300"
                style={{
                  width: `${widthPct}%`,
                  backgroundColor: item.color ?? "hsl(var(--primary))",
                }}
              />
            </div>
          </>
        )

        if (onSelect) {
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => onSelect(item.key)}
              className={cn(
                "-mx-2 block w-[calc(100%+1rem)] space-y-1 rounded-md px-2 py-1.5 text-left transition-all hover:bg-muted/60",
                isActive && "bg-primary/10 ring-1 ring-primary/35 hover:bg-primary/15",
                hasActive && !isActive && "opacity-60 hover:opacity-100"
              )}
            >
              {inner}
            </button>
          )
        }

        return (
          <div key={item.key} className="space-y-1">
            {inner}
          </div>
        )
      })}
    </div>
  )
}
