/**
 * 与 confirm-dialog 的 ConfirmOptions 结构一致；不直接引入 UI 层的类型，避免 lib 反向依赖组件
 */
interface ReferenceConfirmOptions {
  title: string
  description: string
  confirmText?: string
  cancelText?: string
  variant?: "default" | "destructive"
}

interface ReferenceConflictPayload {
  error?: string
  referencedConfigs?: string[]
}

type ConfirmFn = (options: ReferenceConfirmOptions) => Promise<boolean>

function formatReferencedConfigs(names: string[]): string {
  if (names.length === 0) return ""
  const preview = names.slice(0, 5).join("、")
  const suffix = names.length > 5 ? ` 等 ${names.length} 份` : ""
  return `：${preview}${suffix}`
}

/**
 * 删除分组/订阅时的引用保护：服务端返回 409 表示仍有配置整组引用它。
 * 此时提示受影响的配置名，用户确认后带 force=true 重试。
 *
 * 返回最终响应；用户在二次确认里取消时返回 null。
 */
export async function retryDeleteWithReferenceGuard(params: {
  response: Response
  forceUrl: string
  confirm: ConfirmFn
  title: string
}): Promise<Response | null> {
  const { response, forceUrl, confirm, title } = params
  if (response.status !== 409) return response

  const payload = (await response.json().catch(() => null)) as ReferenceConflictPayload | null
  const forced = await confirm({
    title,
    description: `${payload?.error ?? "删除后这些引用会失效"}${formatReferencedConfigs(
      payload?.referencedConfigs ?? []
    )}`,
    confirmText: "仍然删除",
    cancelText: "取消",
    variant: "destructive",
  })

  return forced ? fetch(forceUrl, { method: "DELETE" }) : null
}
