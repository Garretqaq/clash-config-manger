"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import {
  DragOverlay,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type DropAnimationFunction,
  type DropAnimationFunctionArguments,
} from "@dnd-kit/core"
import { CSS } from "@dnd-kit/utilities"
import { ArrowRight, Cloud, Folder, Layers, Server } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"
import type {
  ConfigDndData,
  ConfigDragEndFeedback,
  ConfigDragOutcome,
} from "./shared-utils"

export type ConfigActiveDrag =
  | { kind: "node"; label: string; fromGroup?: boolean }
  | { kind: "group"; label: string }
  | { kind: "nodeGroup"; label: string; count: number }
  | { kind: "subscription"; label: string }

export interface ConfigOverTarget {
  label: string
  tone: "group" | "pool"
}

export interface ConfigDropFeedback {
  targetGroup?: string
  targetPool?: boolean
  itemKey?: string
  nonce: number
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}

/**
 * 三态物理落位动画：
 * - landed（跨容器成功放入）：就地轻柔收束消失，不倒飞回起点
 * - reordered（同组重排）：平滑滑入新槽位，期间隐藏源行防重影
 * - cancelled（空白区取消 / 回自身）：平滑回弹回原位
 */
export function runConfigDropAnimation(
  { active, dragOverlay, transform }: DropAnimationFunctionArguments,
  outcome: ConfigDragOutcome
) {
  dragOverlay.node.dataset.dndDropping = "true"

  if (prefersReducedMotion() || typeof dragOverlay.node.animate !== "function") {
    return
  }

  const initialTransformStr = CSS.Transform.toString(transform) ?? "none"

  if (outcome === "landed") {
    const landedTransformStr =
      CSS.Transform.toString({
        ...transform,
        scaleX: transform.scaleX * 0.92,
        scaleY: transform.scaleY * 0.92,
      }) ?? initialTransformStr

    const animation = dragOverlay.node.animate(
      [
        { transform: initialTransformStr, opacity: 1 },
        { transform: landedTransformStr, opacity: 0 },
      ],
      {
        duration: 150,
        easing: "cubic-bezier(0.32, 0.72, 0, 1)",
        fill: "forwards",
      }
    )

    return new Promise<void>((resolve) => {
      animation.onfinish = () => resolve()
      animation.oncancel = () => resolve()
    })
  }

  const delta = {
    x: dragOverlay.rect.left - active.rect.left,
    y: dragOverlay.rect.top - active.rect.top,
  }
  const finalTransformStr =
    CSS.Transform.toString({
      x: transform.x - delta.x,
      y: transform.y - delta.y,
      scaleX:
        transform.scaleX !== 1
          ? (active.rect.width * transform.scaleX) / dragOverlay.rect.width
          : 1,
      scaleY:
        transform.scaleY !== 1
          ? (active.rect.height * transform.scaleY) / dragOverlay.rect.height
          : 1,
    }) ?? initialTransformStr

  if (outcome === "reordered") {
    const prevOpacity = active.node.style.opacity
    active.node.style.opacity = "0"

    const animation = dragOverlay.node.animate(
      [
        { transform: initialTransformStr, opacity: 1 },
        { transform: finalTransformStr, opacity: 1 },
      ],
      {
        duration: 200,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        fill: "forwards",
      }
    )

    return new Promise<void>((resolve) => {
      const cleanup = () => {
        active.node.style.opacity = prevOpacity
        resolve()
      }
      animation.onfinish = cleanup
      animation.oncancel = cleanup
    })
  }

  const animation = dragOverlay.node.animate(
    [
      { transform: initialTransformStr, opacity: 1 },
      { transform: finalTransformStr, opacity: 0.72 },
    ],
    {
      duration: 220,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
      fill: "forwards",
    }
  )

  return new Promise<void>((resolve) => {
    animation.onfinish = () => resolve()
    animation.oncancel = () => resolve()
  })
}

export function createConfigDropAnimation(
  getOutcome: () => ConfigDragOutcome
): DropAnimationFunction {
  return (args) => runConfigDropAnimation(args, getOutcome())
}

function resolveActiveDrag(data: ConfigDndData | undefined): ConfigActiveDrag | null {
  if (!data) return null
  if (data.node) {
    return { kind: "node", label: data.node.name, fromGroup: data.fromGroup }
  }
  if (data.isGroupCard && data.groupName) {
    return { kind: "group", label: data.groupName }
  }
  if (data.nodeGroup) {
    return {
      kind: "nodeGroup",
      label: data.nodeGroup.name,
      count: data.nodeGroup.nodes.length,
    }
  }
  if (data.subscriptionProvider) {
    return { kind: "subscription", label: data.subscriptionProvider.name }
  }
  return null
}

function resolveOverTarget(
  activeData: ConfigDndData | undefined,
  overData: ConfigDndData | undefined
): ConfigOverTarget | null {
  if (!activeData || !overData) return null

  if (overData.isPool && activeData.fromGroup) {
    return { label: "移回节点池", tone: "pool" }
  }

  if (overData.groupName && !activeData.fromGroup) {
    if (activeData.isGroupCard) {
      if (activeData.groupName === overData.groupName) return null
      return { label: `嵌套到 ${overData.groupName}`, tone: "group" }
    }
    if (activeData.nodeGroup || activeData.subscriptionProvider || activeData.node) {
      return { label: `加入 ${overData.groupName}`, tone: "group" }
    }
  }

  return null
}

export function useConfigDndMotion(
  handleDragEnd: (event: DragEndEvent) => ConfigDragEndFeedback
) {
  const [activeDrag, setActiveDrag] = useState<ConfigActiveDrag | null>(null)
  const [overTarget, setOverTarget] = useState<ConfigOverTarget | null>(null)
  const [dropFeedback, setDropFeedback] = useState<ConfigDropFeedback | null>(null)

  const lastOutcomeRef = useRef<ConfigDragOutcome>("cancelled")
  const nonceRef = useRef(0)
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const dropAnimation = useCallback<DropAnimationFunction>(
    (args) => runConfigDropAnimation(args, lastOutcomeRef.current),
    []
  )

  useEffect(() => {
    return () => {
      if (clearTimerRef.current) {
        clearTimeout(clearTimerRef.current)
      }
    }
  }, [])

  const onDragStart = useCallback((event: DragStartEvent) => {
    lastOutcomeRef.current = "cancelled"
    setOverTarget(null)
    const data = event.active.data.current as ConfigDndData | undefined
    setActiveDrag(resolveActiveDrag(data))
  }, [])

  const onDragOver = useCallback((event: DragOverEvent) => {
    const activeData = event.active.data.current as ConfigDndData | undefined
    const overData = event.over?.data.current as ConfigDndData | undefined
    const next = resolveOverTarget(activeData, overData)

    setOverTarget((prev) => {
      if (prev?.label === next?.label && prev?.tone === next?.tone) {
        return prev
      }
      return next
    })
  }, [])

  const onDragEnd = useCallback(
    (event: DragEndEvent) => {
      const feedback = handleDragEnd(event)
      lastOutcomeRef.current = feedback.outcome
      setActiveDrag(null)
      setOverTarget(null)

      if (feedback.outcome !== "cancelled") {
        if (clearTimerRef.current) {
          clearTimeout(clearTimerRef.current)
        }
        nonceRef.current += 1
        setDropFeedback({
          targetGroup: feedback.targetGroup,
          targetPool: feedback.targetPool,
          itemKey: feedback.itemKey,
          nonce: nonceRef.current,
        })
        clearTimerRef.current = setTimeout(() => {
          setDropFeedback(null)
          clearTimerRef.current = null
        }, 520)
      }
    },
    [handleDragEnd]
  )

  const onDragCancel = useCallback(() => {
    lastOutcomeRef.current = "cancelled"
    setActiveDrag(null)
    setOverTarget(null)
  }, [])

  return {
    activeDrag,
    overTarget,
    dropFeedback,
    dropAnimation,
    onDragStart,
    onDragOver,
    onDragEnd,
    onDragCancel,
  }
}

export function ConfigDragOverlay({
  activeDrag,
  overTarget,
  dropAnimation,
}: {
  activeDrag: ConfigActiveDrag | null
  overTarget: ConfigOverTarget | null
  dropAnimation: DropAnimationFunction
}) {
  return (
    <DragOverlay dropAnimation={dropAnimation}>
      {activeDrag && (
        <div
          className={cn(
            "animate-dnd-pickup flex max-w-[300px] items-center gap-2 rounded-md border bg-card/95 px-2.5 py-1.5 backdrop-blur-sm shadow-overlay transition-[border-color,box-shadow] duration-150 ease-out",
            overTarget && "border-primary/60 ring-2 ring-primary/15"
          )}
        >
          {activeDrag.kind === "node" && (
            <Server className="h-3 w-3 shrink-0 text-muted-foreground" />
          )}
          {activeDrag.kind === "group" && (
            <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
          )}
          {activeDrag.kind === "nodeGroup" && (
            <Layers className="h-3.5 w-3.5 shrink-0 text-primary/80" />
          )}
          {activeDrag.kind === "subscription" && (
            <Cloud className="h-3.5 w-3.5 shrink-0 text-sky-500" />
          )}

          <span
            className={cn(
              "min-w-0 truncate text-[12px] text-foreground",
              activeDrag.kind !== "node" && "font-medium"
            )}
          >
            {activeDrag.label}
          </span>

          {activeDrag.kind === "nodeGroup" && (
            <Badge variant="mono" className="shrink-0">
              {activeDrag.count}
            </Badge>
          )}

          {overTarget && (
            <span className="animate-dnd-hint ml-0.5 inline-flex shrink-0 items-center gap-1 rounded bg-primary-soft px-1.5 py-0.5 text-[10px] font-medium">
              <ArrowRight className="h-2.5 w-2.5 shrink-0" />
              <span className="max-w-[110px] truncate">{overTarget.label}</span>
            </span>
          )}
        </div>
      )}
    </DragOverlay>
  )
}
