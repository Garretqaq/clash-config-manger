import { prisma } from './db'
import { isInitialized } from './config'
import { isSubscriptionDueForAutoSync } from './subscription-schedule-utils'
import { syncSubscriptionById } from './subscription-sync-runner'

const STARTUP_DELAY_MS = 25_000
const POLL_INTERVAL_MS = 60_000
const SCHEDULER_CONCURRENCY = 2
const SCHEDULER_STATE_KEY = '__clashSubscriptionScheduler'

interface SchedulerState {
  started: boolean
  isRunning: boolean
  startupTimer: NodeJS.Timeout | null
  intervalTimer: NodeJS.Timeout | null
}

function getSchedulerState(): SchedulerState {
  const holder = globalThis as unknown as Record<string, SchedulerState | undefined>
  if (!holder[SCHEDULER_STATE_KEY]) {
    holder[SCHEDULER_STATE_KEY] = {
      started: false,
      isRunning: false,
      startupTimer: null,
      intervalTimer: null,
    }
  }
  return holder[SCHEDULER_STATE_KEY]!
}

/**
 * 扫描并执行所有到期的自动同步订阅（带防重入锁与低并发控制）
 */
export async function runDueSubscriptionSyncs(): Promise<void> {
  const state = getSchedulerState()
  if (state.isRunning) return

  let initialized = false
  try {
    initialized = isInitialized()
  } catch {
    return
  }
  if (!initialized) return

  state.isRunning = true
  try {
    const now = new Date()
    const candidates = await prisma.subscription.findMany({
      where: {
        enabled: true,
        autoSync: true,
      },
      select: {
        id: true,
        name: true,
        enabled: true,
        autoSync: true,
        url: true,
        syncInterval: true,
        lastSyncAt: true,
        nextSyncAt: true,
      },
      orderBy: { nextSyncAt: 'asc' },
    })

    const dueList = candidates.filter((sub) => isSubscriptionDueForAutoSync(sub, now))
    if (dueList.length === 0) return

    console.log(`[定时同步] 发现 ${dueList.length} 个到期订阅，开始同步`)

    let nextIndex = 0
    const worker = async () => {
      while (true) {
        const idx = nextIndex
        nextIndex += 1
        if (idx >= dueList.length) break
        const sub = dueList[idx]
        try {
          const result = await syncSubscriptionById(sub.id, { trigger: 'scheduled' })
          if (!result.ok) {
            console.warn(`[定时同步] ${sub.name} 失败: ${result.error}`)
          }
        } catch (err) {
          console.error(`[定时同步] ${sub.name} 执行异常:`, err)
        }
      }
    }

    const workerCount = Math.min(SCHEDULER_CONCURRENCY, dueList.length)
    await Promise.all(Array.from({ length: workerCount }, () => worker()))
  } catch (error) {
    console.error('[定时同步] 扫描到期订阅失败:', error)
  } finally {
    state.isRunning = false
  }
}

/**
 * 幂等启动订阅定时同步调度器：重启后延迟 25 秒错峰补跑，随后每分钟轮询一次
 */
export function startSubscriptionScheduler(): void {
  const state = getSchedulerState()
  if (state.started) return
  state.started = true

  state.startupTimer = setTimeout(() => {
    state.startupTimer = null
    void runDueSubscriptionSyncs()
  }, STARTUP_DELAY_MS)
  state.startupTimer.unref?.()

  state.intervalTimer = setInterval(() => {
    void runDueSubscriptionSyncs()
  }, POLL_INTERVAL_MS)
  state.intervalTimer.unref?.()

  console.log('[定时同步] 调度器已启动（启动延迟 25s，轮询间隔 60s）')
}

/**
 * 停止订阅定时同步调度器并清理定时器
 */
export function stopSubscriptionScheduler(): void {
  const state = getSchedulerState()
  if (state.startupTimer) {
    clearTimeout(state.startupTimer)
    state.startupTimer = null
  }
  if (state.intervalTimer) {
    clearInterval(state.intervalTimer)
    state.intervalTimer = null
  }
  state.started = false
}
