"use client"

import { useState, useEffect, useCallback } from "react"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { showToast } from "@/components/ui/toast"
import { useConfirmDialog } from "@/components/ui/confirm-dialog"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import { EmptyState, PageLoading } from "@/components/ui/states"
import {
  Plus,
  Rss,
  RefreshCw,
  Trash2,
  Loader2,
  ChevronDown,
  ChevronRight,
  Folder,
  FileText,
} from "lucide-react"
import type { Subscription } from "@/lib/types"
import { formatDate } from "@/lib/utils"

interface SubscriptionGroup {
  id: string
  name: string
  _count?: { nodes: number }
}

interface SubscriptionWithGroups extends Subscription {
  _count?: { nodes: number }
  groups?: SubscriptionGroup[]
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = await res.json()
    if (data && typeof data.error === "string" && data.error) {
      return data.error
    }
  } catch {
    // 忽略非 JSON 错误体
  }
  return fallback
}

export default function SubscriptionsPage() {
  const [subscriptions, setSubscriptions] = useState<SubscriptionWithGroups[]>([])
  const [loading, setLoading] = useState(true)
  const [syncingIds, setSyncingIds] = useState<Set<string>>(new Set())
  const [isAddOpen, setIsAddOpen] = useState(false)
  const [isAdding, setIsAdding] = useState(false)
  const [addTab, setAddTab] = useState("url")
  const [newSub, setNewSub] = useState({ name: "", url: "" })
  const [yamlContent, setYamlContent] = useState("")
  const [expandedSubs, setExpandedSubs] = useState<Set<string>>(new Set())
  const { confirm } = useConfirmDialog()

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch("/api/subscriptions")
      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "获取订阅失败"))
      }
      const data = await res.json()
      if (!Array.isArray(data)) {
        throw new Error("订阅列表响应格式无效")
      }
      setSubscriptions(data)
    } catch (error) {
      console.error("获取订阅失败:", error)
      showToast({
        title: "获取订阅失败",
        description: error instanceof Error ? error.message : undefined,
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  const toggleExpand = (subId: string) => {
    setExpandedSubs((prev) => {
      const next = new Set(prev)
      if (next.has(subId)) {
        next.delete(subId)
      } else {
        next.add(subId)
      }
      return next
    })
  }

  const handleAddOpenChange = (open: boolean) => {
    setIsAddOpen(open)
    if (!open) {
      setAddTab("url")
      setNewSub({ name: "", url: "" })
      setYamlContent("")
    }
  }

  const handleAdd = async () => {
    if (isAdding) return

    const trimmedName = newSub.name.trim()
    const trimmedUrl = newSub.url.trim()
    const trimmedYaml = yamlContent.trim()

    if (!trimmedName) {
      showToast({ title: "请填写订阅名称", variant: "destructive" })
      return
    }

    if (addTab === "url" && !trimmedUrl) {
      showToast({ title: "请填写订阅链接", variant: "destructive" })
      return
    }

    if (addTab === "yaml" && !trimmedYaml) {
      showToast({ title: "请粘贴 YAML 内容", variant: "destructive" })
      return
    }

    setIsAdding(true)
    try {
      const payload: { name: string; url?: string; yamlContent?: string } = { name: trimmedName }
      if (addTab === "url") {
        payload.url = trimmedUrl
      } else {
        payload.yamlContent = trimmedYaml
      }

      const res = await fetch("/api/subscriptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      })

      if (!res.ok) {
        const errMsg = await readErrorMessage(res, "添加订阅失败")
        showToast({ title: "添加订阅失败", description: errMsg, variant: "destructive" })
        return
      }

      const sub = await res.json()
      await fetchData()
      handleAddOpenChange(false)
      const desc = sub.nodeCount ? `导入 ${sub.nodeCount} 个节点` : sub.name
      showToast({ title: "添加成功", description: desc, variant: "success" })
    } catch (error) {
      console.error("添加订阅失败:", error)
      showToast({ title: "添加订阅失败", description: "网络错误，请稍后重试", variant: "destructive" })
    } finally {
      setIsAdding(false)
    }
  }

  const handleSync = async (id: string) => {
    if (syncingIds.has(id)) return

    setSyncingIds((prev) => new Set(prev).add(id))
    try {
      const res = await fetch("/api/subscriptions", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id, action: "sync" }),
      })

      if (!res.ok) {
        const errMsg = await readErrorMessage(res, "同步失败")
        showToast({ title: "同步失败", description: errMsg, variant: "destructive" })
        return
      }

      const result = await res.json()
      if (result?.success) {
        const linked = result.configsUpdated
          ? `，联动更新 ${result.configsUpdated} 份配置`
          : ""
        const failed = Array.isArray(result.configsFailed) && result.configsFailed.length > 0
        showToast({
          title: "同步成功",
          description: failed
            ? `获取到 ${result.count} 个节点${linked}，${result.configsFailed.length} 份配置重生成失败`
            : `获取到 ${result.count} 个节点，已分配到「${result.groupName}」分组${linked}`,
          variant: failed ? "destructive" : "success",
        })
        await fetchData()
      } else {
        showToast({
          title: "同步失败",
          description: result?.error || "未知错误",
          variant: "destructive",
        })
      }
    } catch (error) {
      console.error("同步失败:", error)
      showToast({ title: "同步失败", description: "请检查订阅链接是否有效", variant: "destructive" })
    } finally {
      setSyncingIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  const handleDelete = async (id: string, name: string) => {
    const confirmed = await confirm({
      title: "删除订阅",
      description: `确定要删除订阅「${name}」吗？关联的节点和分组也会被删除。`,
      variant: "destructive",
    })
    if (!confirmed) return

    try {
      let res = await fetch(`/api/subscriptions?id=${encodeURIComponent(id)}`, {
        method: "DELETE",
      })

      // 有配置整体引用了该订阅的分组：二次确认后强制删除
      if (res.status === 409) {
        const payload = (await res.json().catch(() => null)) as
          | { error?: string; referencedConfigs?: string[] }
          | null
        const names = payload?.referencedConfigs ?? []
        const detail =
          names.length > 0
            ? `：${names.slice(0, 5).join("、")}${names.length > 5 ? ` 等 ${names.length} 份` : ""}`
            : ""
        const forced = await confirm({
          title: "该订阅的分组仍被配置引用",
          description: `${payload?.error ?? "删除后这些挂载会失效"}${detail}`,
          confirmText: "仍然删除",
          cancelText: "取消",
          variant: "destructive",
        })
        if (!forced) return
        res = await fetch(`/api/subscriptions?id=${encodeURIComponent(id)}&force=true`, {
          method: "DELETE",
        })
      }

      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "删除订阅失败"))
      }

      setSubscriptions((prev) => prev.filter((s) => s.id !== id))
      setExpandedSubs((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
      showToast({ title: "已删除", variant: "success" })
    } catch (error) {
      console.error("删除订阅失败:", error)
      showToast({
        title: "删除失败",
        description: error instanceof Error ? error.message : "删除订阅失败",
        variant: "destructive",
      })
    }
  }

  if (loading) {
    return <PageLoading />
  }

  return (
    <>
      <PageHeader title="订阅管理" description="管理 Clash 订阅链接，同步获取节点">
        <Button size="sm" onClick={() => setIsAddOpen(true)}>
          <Plus />
          添加订阅
        </Button>
      </PageHeader>

      {subscriptions.length === 0 ? (
        <EmptyState
          icon={Rss}
          title="暂无订阅"
          description="添加一个订阅链接，或在 YAML 标签页里直接粘贴 Clash 配置内容"
          action={
            <Button size="sm" onClick={() => setIsAddOpen(true)}>
              <Plus />
              添加订阅
            </Button>
          }
        />
      ) : (
        <div className="divide-y rounded-lg border bg-card">
          {subscriptions.map((sub) => {
            const isSyncing = syncingIds.has(sub.id)
            const isExpanded = expandedSubs.has(sub.id)
            const hasUrl = Boolean(sub.url && sub.url.trim())
            const groupsCount = sub.groups?.length || 0
            const nodeCount = sub._count?.nodes || 0

            return (
              <div key={sub.id} className="p-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md border bg-muted/40">
                    <Rss className="h-3.5 w-3.5 text-muted-foreground" />
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-[13px] font-medium text-foreground">{sub.name}</p>
                      <Badge variant={sub.enabled ? "success" : "secondary"}>
                        {sub.enabled ? "启用" : "禁用"}
                      </Badge>
                      <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                        {nodeCount} 节点
                      </span>
                    </div>
                    <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                      {hasUrl ? sub.url : "本地 YAML 导入（无远程订阅链接）"}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1">
                    {sub.lastSyncAt && (
                      <span className="mr-1 hidden text-[11px] text-muted-foreground lg:inline">
                        {formatDate(sub.lastSyncAt)}
                      </span>
                    )}
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleSync(sub.id)}
                      disabled={isSyncing}
                    >
                      {isSyncing ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                      {hasUrl ? "同步" : "重新解析"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => toggleExpand(sub.id)}
                      aria-label={isExpanded ? `收起 ${sub.name} 分组` : `展开 ${sub.name} 分组`}
                      aria-expanded={isExpanded}
                    >
                      {isExpanded ? <ChevronDown /> : <ChevronRight />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`删除订阅 ${sub.name}`}
                      title="删除订阅"
                      className="hover:bg-destructive/10 hover:text-destructive"
                      onClick={() => handleDelete(sub.id, sub.name)}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                </div>

                {/* 展开显示分组信息（空分组也给出明确提示） */}
                {isExpanded && (
                  <div className="mt-4 pl-12">
                    <p className="text-label">分组列表</p>
                    {groupsCount > 0 ? (
                      <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                        {sub.groups!.map((group) => (
                          <div
                            key={group.id}
                            className="flex items-center gap-2 rounded-md border bg-muted/30 px-2 py-1.5"
                          >
                            <Folder className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 flex-1 truncate text-[12px] text-foreground">
                              {group.name}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                              {group._count?.nodes || 0}
                            </span>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <p className="mt-1.5 text-[12px] text-muted-foreground">
                        暂无关联分组，同步订阅后将自动生成默认分组
                      </p>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}

      {/* 添加订阅对话框 */}
      <Dialog open={isAddOpen} onOpenChange={handleAddOpenChange}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>添加订阅</DialogTitle>
            <DialogDescription>远程链接会定时解析节点；YAML 导入直接解析粘贴的内容</DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <Label htmlFor="sub-name">订阅名称</Label>
              <Input
                id="sub-name"
                placeholder="例如: 我的订阅"
                value={newSub.name}
                onChange={(e) => setNewSub((prev) => ({ ...prev, name: e.target.value }))}
              />
            </div>

            <Tabs value={addTab} onValueChange={setAddTab}>
              <TabsList className="grid w-full grid-cols-2">
                <TabsTrigger value="url">
                  <Rss className="h-3.5 w-3.5" />
                  远程订阅
                </TabsTrigger>
                <TabsTrigger value="yaml">
                  <FileText className="h-3.5 w-3.5" />
                  YAML 导入
                </TabsTrigger>
              </TabsList>

              <TabsContent value="url" className="space-y-1.5">
                <Label htmlFor="sub-url">订阅链接</Label>
                <Input
                  id="sub-url"
                  placeholder="https://…"
                  value={newSub.url}
                  onChange={(e) => setNewSub((prev) => ({ ...prev, url: e.target.value }))}
                />
              </TabsContent>

              <TabsContent value="yaml" className="space-y-1.5">
                <Label htmlFor="sub-yaml">YAML 内容</Label>
                <Textarea
                  id="sub-yaml"
                  placeholder={"mixed-port: 7890\nproxies:\n  - name: 节点1\n    type: trojan\n    …"}
                  value={yamlContent}
                  onChange={(e) => setYamlContent(e.target.value)}
                  className="min-h-[200px] font-mono text-[12px] leading-relaxed"
                />
                <p className="text-[11px] text-muted-foreground">直接粘贴 Clash 配置文件或节点 URL 列表</p>
              </TabsContent>
            </Tabs>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => handleAddOpenChange(false)}>
              取消
            </Button>
            <Button onClick={handleAdd} disabled={isAdding}>
              {isAdding ? "提交中…" : addTab === "yaml" ? "导入" : "添加订阅"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
