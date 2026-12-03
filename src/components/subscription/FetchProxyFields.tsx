"use client"

import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

export type FetchProxyMode = "inherit" | "direct" | "custom"

export interface FetchProxyValue {
  mode: FetchProxyMode
  type: "http" | "socks5"
  host: string
  port: string
  username: string
  password: string
  hasPassword?: boolean
}

export const EMPTY_FETCH_PROXY: FetchProxyValue = {
  mode: "inherit",
  type: "http",
  host: "",
  port: "7890",
  username: "",
  password: "",
}

/** 服务器返回的脱敏配置 → 表单值 */
export function toFetchProxyValue(raw: unknown): FetchProxyValue {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...EMPTY_FETCH_PROXY }
  const data = raw as Record<string, unknown>
  const mode: FetchProxyMode =
    data.mode === "direct" || data.mode === "custom" ? data.mode : "inherit"
  return {
    mode,
    type: data.type === "socks5" ? "socks5" : "http",
    host: typeof data.host === "string" ? data.host : "",
    port: String(data.port ?? EMPTY_FETCH_PROXY.port),
    username: typeof data.username === "string" ? data.username : "",
    password: "",
    hasPassword: Boolean(data.hasPassword),
  }
}

/** 表单值 → 提交给接口的结构 */
export function toFetchProxyPayload(value: FetchProxyValue) {
  if (value.mode !== "custom") return { mode: value.mode }
  return {
    mode: "custom" as const,
    type: value.type,
    host: value.host.trim(),
    port: Number(value.port),
    username: value.username.trim(),
    ...(value.password ? { password: value.password } : {}),
  }
}

interface FetchProxyFieldsProps {
  value: FetchProxyValue
  onChange: (value: FetchProxyValue) => void
  idPrefix: string
}

/**
 * 订阅级拉取代理表单（沿用全局 / 直连 / 自定义 http、socks5）
 * @author sgz
 * @since 2026-12-03
 */
export function FetchProxyFields({ value, onChange, idPrefix }: FetchProxyFieldsProps) {
  const update = (patch: Partial<FetchProxyValue>) => onChange({ ...value, ...patch })

  return (
    <div className="space-y-2 rounded-md border bg-muted/20 p-3">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-[12px]">拉取代理</Label>
        <span className="text-[11px] text-muted-foreground">
          仅服务端拉取该订阅时生效
        </span>
      </div>

      <Select
        value={value.mode}
        onValueChange={(mode) => update({ mode: mode as FetchProxyMode })}
      >
        <SelectTrigger className="h-8 text-[12px]">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="inherit">沿用全局代理设置</SelectItem>
          <SelectItem value="direct">直连（不走代理）</SelectItem>
          <SelectItem value="custom">使用本订阅自己的代理</SelectItem>
        </SelectContent>
      </Select>

      {value.mode === "custom" && (
        <div className="space-y-2">
          <div className="grid grid-cols-[110px_1fr] gap-2">
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-proxy-type`} className="text-[12px]">
                类型
              </Label>
              <Select
                value={value.type}
                onValueChange={(type) => update({ type: type as "http" | "socks5" })}
              >
                <SelectTrigger id={`${idPrefix}-proxy-type`} className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="http">HTTP</SelectItem>
                  <SelectItem value="socks5">SOCKS5</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-proxy-host`} className="text-[12px]">
                主机与端口
              </Label>
              <div className="flex gap-2">
                <Input
                  id={`${idPrefix}-proxy-host`}
                  className="h-8 text-[12px]"
                  placeholder="127.0.0.1"
                  value={value.host}
                  onChange={(e) => update({ host: e.target.value })}
                />
                <Input
                  className="h-8 w-24 text-[12px]"
                  placeholder="7890"
                  value={value.port}
                  onChange={(e) => update({ port: e.target.value })}
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label className="text-[12px]">用户名（可选）</Label>
              <Input
                className="h-8 text-[12px]"
                placeholder="留空表示无认证"
                value={value.username}
                onChange={(e) => update({ username: e.target.value })}
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[12px]">密码（可选）</Label>
              <Input
                type="password"
                className="h-8 text-[12px]"
                placeholder={value.hasPassword ? "已保存，留空不修改" : "留空表示无认证"}
                value={value.password}
                onChange={(e) => update({ password: e.target.value })}
              />
            </div>
          </div>
        </div>
      )}

      <p className="text-[11px] text-muted-foreground">
        「沿用全局」使用订阅管理页右上角「拉取代理」里的配置；机场按来源 ASN 封禁机房 IP 时用得上
      </p>
    </div>
  )
}
