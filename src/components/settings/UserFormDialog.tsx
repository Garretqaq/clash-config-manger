"use client"

import { useEffect, useState } from "react"
import { Eye, EyeOff, Info, Loader2, RefreshCw } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { showToast } from "@/components/ui/toast"
import { cn } from "@/lib/utils"
import {
  DEFAULT_OWN_SCOPES,
  EMPTY_PERMISSIONS,
  type ModulePermissions,
  type ModuleScopes,
  PERMISSION_MODULES,
  PERMISSION_PRESETS,
  type PermissionLevel,
  type PermissionModule,
  type ResourceScope,
  type ScopedModule,
  applyWriteDependencies,
  getModuleLabel,
  isScopedModule,
} from "@/lib/permissions"
import type { User } from "@/contexts/AuthContext"
import { generateRandomPassword } from "./password-utils"

interface UserFormDialogProps {
  open: boolean
  editingUser: User | null
  onOpenChange: (open: boolean) => void
  onSuccess: () => void
}

const LEVEL_OPTIONS: { value: PermissionLevel; label: string }[] = [
  { value: "none", label: "不可访问" },
  { value: "read", label: "只读" },
  { value: "write", label: "可管理" },
]

const SCOPE_OPTIONS: { value: ResourceScope; label: string }[] = [
  { value: "own", label: "仅自己" },
  { value: "all", label: "全部" },
]

export function UserFormDialog({
  open,
  editingUser,
  onOpenChange,
  onSuccess,
}: UserFormDialogProps) {
  const isEditing = editingUser !== null
  const [username, setUsername] = useState("")
  const [password, setPassword] = useState("")
  const [showPassword, setShowPassword] = useState(false)
  const [remark, setRemark] = useState("")
  const [enabled, setEnabled] = useState(true)
  const [permissions, setPermissions] = useState<ModulePermissions>({ ...EMPTY_PERMISSIONS })
  const [scopes, setScopes] = useState<ModuleScopes>({ ...DEFAULT_OWN_SCOPES })
  const [maskSubscriptionUrl, setMaskSubscriptionUrl] = useState(true)
  const [autoHint, setAutoHint] = useState("")
  const [error, setError] = useState("")
  const [isSubmitting, setIsSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    if (editingUser) {
      setUsername(editingUser.username)
      setPassword("")
      setRemark(editingUser.remark)
      setEnabled(editingUser.enabled)
      setPermissions({ ...editingUser.permissions })
      setScopes({ ...editingUser.scopes })
      setMaskSubscriptionUrl(Boolean(editingUser.maskSubscriptionUrl))
    } else {
      setUsername("")
      setPassword("")
      setRemark("")
      setEnabled(true)
      // 默认给出安全的最小权限，配置/分享默认仅自己范围且脱敏机场链接
      setPermissions({ ...EMPTY_PERMISSIONS, configs: "read", shares: "read" })
      setScopes({ ...DEFAULT_OWN_SCOPES })
      setMaskSubscriptionUrl(true)
    }
    setShowPassword(false)
    setAutoHint("")
    setError("")
  }, [open, editingUser])

  const handlePermissionChange = (mod: PermissionModule, level: PermissionLevel) => {
    const result = applyWriteDependencies(permissions, mod, level)
    setPermissions(result.permissions)
    if (result.autoUpgraded.length > 0) {
      const depLabels = result.autoUpgraded.map(getModuleLabel).join("、")
      setAutoHint(
        `已自动为「${getModuleLabel(mod)}-可管理」补齐依赖的只读权限：${depLabels}（仍可手动调回）。`
      )
    } else {
      setAutoHint("")
    }
  }

  const handleApplyPreset = (presetId: string) => {
    const preset = PERMISSION_PRESETS.find((item) => item.id === presetId)
    if (!preset) return
    setPermissions({ ...preset.permissions })
    setScopes({ ...preset.scopes })
    setMaskSubscriptionUrl(preset.maskSubscriptionUrl)
    setAutoHint(`已应用预设「${preset.label}」：${preset.description}`)
  }

  const handleScopeChange = (mod: ScopedModule, scope: ResourceScope) => {
    setScopes((prev) => ({ ...prev, [mod]: scope }))
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSubmitting) return
    setError("")

    if (!isEditing) {
      if (username.trim().length < 3) {
        setError("用户名至少 3 个字符")
        return
      }
      if (password.length < 6) {
        setError("初始密码至少 6 个字符")
        return
      }
    }

    setIsSubmitting(true)
    try {
      const url = isEditing
        ? `/api/users/${encodeURIComponent(editingUser.id)}`
        : "/api/users"
      const method = isEditing ? "PATCH" : "POST"
      const payload = isEditing
        ? { remark: remark.trim(), enabled, permissions, scopes, maskSubscriptionUrl }
        : {
            username: username.trim(),
            password,
            remark: remark.trim(),
            enabled,
            permissions,
            scopes,
            maskSubscriptionUrl,
          }

      const res = await fetch(url, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error || (isEditing ? "保存失败" : "创建失败"))
        return
      }

      showToast({
        title: isEditing ? "子账号已更新" : "子账号已创建",
        description: isEditing
          ? `账号「${editingUser.username}」的权限与状态已实时生效`
          : `账号「${username.trim()}」现已可登录使用`,
        variant: "success",
      })
      onOpenChange(false)
      onSuccess()
    } catch {
      setError("网络错误，请稍后重试")
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{isEditing ? `编辑子账号：${editingUser.username}` : "新增子账号"}</DialogTitle>
          <DialogDescription>
            所有账号共享同一工作区数据；子账号不可访问系统设置中的账号管理功能。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={handleSubmit} className="space-y-5">
          {error && (
            <div
              role="alert"
              className="rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[13px] text-destructive"
            >
              {error}
            </div>
          )}

          {/* 基本信息 */}
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <div className="flex h-5 items-center">
                <Label htmlFor="sub-username">用户名</Label>
              </div>
              <Input
                id="sub-username"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="例如：alice（3-64 位字母数字._-）"
                autoComplete="off"
                disabled={isEditing}
                required={!isEditing}
              />
            </div>

            {!isEditing ? (
              <div className="space-y-1.5">
                <div className="flex h-5 items-center justify-between">
                  <Label htmlFor="sub-password">初始密码</Label>
                  <button
                    type="button"
                    onClick={() => {
                      setPassword(generateRandomPassword(12))
                      setShowPassword(true)
                    }}
                    className="inline-flex items-center gap-1 text-[12px] text-primary hover:underline"
                  >
                    <RefreshCw className="h-3 w-3" />
                    随机生成
                  </button>
                </div>
                <div className="relative">
                  <Input
                    id="sub-password"
                    type={showPassword ? "text" : "password"}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="至少 6 个字符"
                    autoComplete="new-password"
                    required
                    className="pr-9"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "隐藏密码" : "显示密码"}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
                  >
                    {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-1.5">
                <div className="flex h-5 items-center">
                  <Label>账号状态</Label>
                </div>
                <div className="flex h-9 items-center justify-between rounded-md border bg-muted/30 px-3">
                  <span className="text-[13px] text-foreground">
                    {enabled ? "已启用（允许登录）" : "已禁用（立即踢出旧会话）"}
                  </span>
                  <Switch checked={enabled} onCheckedChange={setEnabled} />
                </div>
              </div>
            )}

            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="sub-remark">备注（可选）</Label>
              <Input
                id="sub-remark"
                value={remark}
                onChange={(e) => setRemark(e.target.value)}
                placeholder="例如：家庭成员 / 办公笔记本使用"
                maxLength={200}
              />
            </div>

            {!isEditing && (
              <div className="flex items-center justify-between rounded-md border bg-muted/30 px-3 py-2 sm:col-span-2">
                <div>
                  <p className="text-[13px] font-medium text-foreground">创建后立即启用</p>
                  <p className="text-[12px] text-muted-foreground">禁用状态的子账号无法登录系统</p>
                </div>
                <Switch checked={enabled} onCheckedChange={setEnabled} />
              </div>
            )}
          </div>

          {/* 权限配置 */}
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Label className="text-[14px] font-semibold">模块权限</Label>
              <div className="flex flex-wrap gap-1.5">
                {PERMISSION_PRESETS.map((preset) => (
                  <Button
                    key={preset.id}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleApplyPreset(preset.id)}
                    title={preset.description}
                    className="h-7 px-2.5 text-[12px]"
                  >
                    {preset.label}
                  </Button>
                ))}
              </div>
            </div>

            {autoHint && (
              <div className="flex items-start gap-2 rounded-md border border-primary/25 bg-primary/5 px-3 py-2 text-[12px] text-foreground">
                <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                <span>{autoHint}</span>
              </div>
            )}

            <div className="divide-y rounded-lg border">
              {PERMISSION_MODULES.map((mod) => {
                const value = permissions[mod.key]
                const scopedMod = isScopedModule(mod.key) ? mod.key : null
                const showScope = scopedMod !== null && value !== "none"
                return (
                  <div
                    key={mod.key}
                    className="space-y-2 px-3.5 py-2.5"
                  >
                    <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                      <div className="min-w-0">
                        <p className="text-[13px] font-medium text-foreground">{mod.label}</p>
                        <p className="text-[11px] text-muted-foreground">{mod.description}</p>
                      </div>
                      <div
                        role="radiogroup"
                        aria-label={`${mod.label}权限`}
                        className="inline-flex shrink-0 rounded-md border bg-muted/40 p-0.5"
                      >
                        {LEVEL_OPTIONS.map((opt) => {
                          const active = value === opt.value
                          return (
                            <button
                              key={opt.value}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              onClick={() => handlePermissionChange(mod.key, opt.value)}
                              className={cn(
                                "rounded-[5px] px-2.5 py-1 text-[12px] font-medium transition-colors",
                                active
                                  ? opt.value === "write"
                                    ? "bg-primary text-primary-foreground shadow-sm"
                                    : opt.value === "read"
                                      ? "bg-card text-foreground shadow-sm ring-1 ring-border"
                                      : "bg-card text-muted-foreground shadow-sm ring-1 ring-border"
                                  : "text-muted-foreground hover:text-foreground"
                              )}
                            >
                              {opt.label}
                            </button>
                          )
                        })}
                      </div>
                    </div>

                    {showScope && scopedMod && (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-muted/35 px-2.5 py-1.5">
                        <span className="text-[11px] text-muted-foreground">
                          数据范围：
                          {scopes[scopedMod] === "own"
                            ? "仅能查看与操作该账号自己创建的记录"
                            : "可查看与操作所有账号的记录（含管理员）"}
                        </span>
                        <div
                          role="radiogroup"
                          aria-label={`${mod.label}数据范围`}
                          className="inline-flex shrink-0 rounded-md border bg-background p-0.5"
                        >
                          {SCOPE_OPTIONS.map((opt) => {
                            const active = scopes[scopedMod] === opt.value
                            return (
                              <button
                                key={opt.value}
                                type="button"
                                role="radio"
                                aria-checked={active}
                                onClick={() => handleScopeChange(scopedMod, opt.value)}
                                className={cn(
                                  "rounded-[4px] px-2 py-0.5 text-[11px] font-medium transition-colors",
                                  active
                                    ? "bg-primary/10 text-primary ring-1 ring-primary/25"
                                    : "text-muted-foreground hover:text-foreground"
                                )}
                              >
                                {opt.label}
                              </button>
                            )
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            <div className="flex items-center justify-between gap-3 rounded-md border bg-muted/25 px-3.5 py-2.5">
              <div className="min-w-0">
                <p className="text-[13px] font-medium text-foreground">脱敏机场链接</p>
                <p className="text-[11px] leading-relaxed text-muted-foreground">
                  隐藏订阅原始 URL；该账号保存、预览及动态分享配置时，系统会自动把直连订阅改写为本系统中转链接。
                </p>
              </div>
              <Switch
                checked={maskSubscriptionUrl}
                onCheckedChange={setMaskSubscriptionUrl}
                aria-label="脱敏机场链接"
              />
            </div>

            <div className="space-y-1 text-[11px] leading-relaxed text-muted-foreground">
              <p>
                · 免订阅权限编辑配置：即使将「订阅管理」设为「不可访问」，只要拥有「配置管理-可管理」，子账号仍可通过脱敏引用创建并保存配置（无法看到订阅菜单与机场原始链接）。
              </p>
              <p>
                · 严格只读：所有增删改、节点/通道测速、查出口 IP、订阅同步、规则集刷新、切换节点与网关启停均需要「可管理」。
              </p>
              <p>
                · 「代理网关-只读」允许查看并复制通道连接地址与密码，便于子账号直接配置客户端。
              </p>
              <p>
                · 在「配置管理」或「分享管理」中可按账号选择数据范围：「仅自己」适合每人独立维护自己的配置，共享节点/模板/规则集。
              </p>
              <p>
                · 在「订阅管理」或「规则集管理」中选择拉取代理节点或网关通道时，需另行授予对应模块的「只读」。
              </p>
            </div>
          </div>

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={isSubmitting}
            >
              取消
            </Button>
            <Button type="submit" disabled={isSubmitting}>
              {isSubmitting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  保存中…
                </>
              ) : isEditing ? (
                "保存修改"
              ) : (
                "创建子账号"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
