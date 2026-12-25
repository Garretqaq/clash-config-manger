"use client"

import { useState } from "react"
import { Eye, EyeOff, KeyRound, Loader2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { showToast } from "@/components/ui/toast"
import { useAuth, type User } from "@/contexts/AuthContext"

export function PasswordChangeSection() {
  const { setCurrentUser } = useAuth()
  const [currentPassword, setCurrentPassword] = useState("")
  const [newPassword, setNewPassword] = useState("")
  const [confirmPassword, setConfirmPassword] = useState("")
  const [showPasswords, setShowPasswords] = useState(false)
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState("")

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (isSubmitting) return
    setError("")

    if (!currentPassword) {
      setError("请输入当前密码")
      return
    }
    if (newPassword.length < 6) {
      setError("新密码至少 6 个字符")
      return
    }
    if (newPassword !== confirmPassword) {
      setError("两次输入的新密码不一致")
      return
    }
    if (newPassword === currentPassword) {
      setError("新密码不能与当前密码相同")
      return
    }

    setIsSubmitting(true)
    try {
      const res = await fetch("/api/account/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) {
        setError(data?.error || "修改密码失败")
        return
      }

      if (data?.user) {
        setCurrentUser(data.user as User)
      }
      setCurrentPassword("")
      setNewPassword("")
      setConfirmPassword("")
      showToast({
        title: "密码修改成功",
        description: "当前会话已自动续签，其他设备的旧会话已失效",
        variant: "success",
      })
    } catch {
      setError("网络错误，请稍后重试")
    } finally {
      setIsSubmitting(false)
    }
  }

  return (
    <div className="max-w-lg rounded-lg border bg-card p-5">
      <div className="mb-4 flex items-center gap-2.5">
        <span className="flex h-8 w-8 items-center justify-center rounded-md bg-primary/10 text-primary">
          <KeyRound className="h-4 w-4" />
        </span>
        <div>
          <h2 className="text-[15px] font-semibold text-foreground">修改登录密码</h2>
          <p className="text-[12px] text-muted-foreground">
            修改后将立即使其他设备上的旧登录会话失效
          </p>
        </div>
      </div>

      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div
            role="alert"
            className="rounded-md border border-destructive/30 bg-destructive-soft px-3 py-2 text-[13px] text-destructive"
          >
            {error}
          </div>
        )}

        <div className="space-y-1.5">
          <Label htmlFor="current-password">当前密码</Label>
          <div className="relative">
            <Input
              id="current-password"
              type={showPasswords ? "text" : "password"}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="请输入当前密码"
              autoComplete="current-password"
              required
              className="pr-9"
            />
            <button
              type="button"
              onClick={() => setShowPasswords((v) => !v)}
              aria-label={showPasswords ? "隐藏密码" : "显示密码"}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
            >
              {showPasswords ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
            </button>
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="new-password">新密码</Label>
          <Input
            id="new-password"
            type={showPasswords ? "text" : "password"}
            value={newPassword}
            onChange={(e) => setNewPassword(e.target.value)}
            placeholder="至少 6 个字符"
            autoComplete="new-password"
            required
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="confirm-new-password">确认新密码</Label>
          <Input
            id="confirm-new-password"
            type={showPasswords ? "text" : "password"}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            placeholder="再次输入新密码"
            autoComplete="new-password"
            required
          />
        </div>

        <div className="pt-1">
          <Button type="submit" disabled={isSubmitting}>
            {isSubmitting ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                保存中…
              </>
            ) : (
              "更新密码"
            )}
          </Button>
        </div>
      </form>
    </div>
  )
}
