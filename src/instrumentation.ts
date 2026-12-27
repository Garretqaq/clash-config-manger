/**
 * Next.js 启动钩子：在 Node 运行时拉起代理网关，并为进程退出注册清理。
 * 只在 nodejs runtime 执行，edge / 构建阶段直接跳过。
 * @author sgz
 * @since 2026-12-04
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return

  try {
    const { ensureProxyRuntimeStarted, killProxyRuntimeSync, shutdownProxyRuntime } = await import(
      './lib/proxy-runtime/manager'
    )
    const { startSubscriptionScheduler, stopSubscriptionScheduler } = await import(
      './lib/subscription-scheduler'
    )

    const globalKey = '__clashProxyRuntimeHooks'
    const holder = globalThis as unknown as Record<string, boolean | undefined>
    if (!holder[globalKey]) {
      holder[globalKey] = true
      const registerSignal = (signal: NodeJS.Signals) => {
        const hadExternal = process.listenerCount(signal) > 0
        process.once(signal, () => {
          stopSubscriptionScheduler()
          // 若宿主（Next.js）自身监听了信号，交由其完成连接排空后退出，避免强制中断在途请求
          const hasHostHandlers = hadExternal || process.listenerCount(signal) > 0
          const done = shutdownProxyRuntime().catch(() => undefined)
          if (!hasHostHandlers) {
            done.finally(() => process.exit(0))
          }
        })
      }
      registerSignal('SIGTERM')
      registerSignal('SIGINT')
      process.once('exit', () => {
        killProxyRuntimeSync()
      })
    }

    await ensureProxyRuntimeStarted()
    startSubscriptionScheduler()
  } catch (error) {
    // 尚未初始化数据库 / 缺少 Prisma 引擎时不影响 Web 服务启动，进入网关页面后会再次尝试
    console.warn('[代理网关] 启动钩子初始化失败:', error)
  }
}
