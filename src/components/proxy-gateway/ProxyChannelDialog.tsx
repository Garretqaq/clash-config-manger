"use client"

import { useEffect, useMemo, useState } from "react"
import { Plus, Trash2 } from "lucide-react"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import { Checkbox } from "@/components/ui/checkbox"
import { ScrollArea } from "@/components/ui/scroll-area"
import { showToast } from "@/components/ui/toast"
import {
  MAX_CHAIN_HOPS,
  PROXY_CHANNEL_PROTOCOL_LABELS,
  PROXY_STRATEGY_LABELS,
  type Group,
  type ProxyChainHop,
  type ProxyChannel,
  type ProxyChannelProtocol,
  type ProxyChannelStrategy,
  type ProxyLoadBalanceStrategy,
  type ProxyNode,
} from "@/lib/types"

const SELECT_CLASS =
  "flex h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-ring"

interface HopForm {
  kind: "node" | "group"
  targetId: string
  filter: string
  excludeFilter: string
}

interface ChannelForm {
  name: string
  enabled: boolean
  remark: string
  accessMode: "gateway" | "standalone"
  username: string
  password: string
  listenAddress: string
  listenPort: string
  protocol: ProxyChannelProtocol
  strategy: ProxyChannelStrategy
  loadBalanceStrategy: ProxyLoadBalanceStrategy
  hashKey: string
  nodeIds: string[]
  groupIds: string[]
  blockedNodeIds: string[]
  filter: string
  excludeFilter: string
  probeUrl: string
  probeInterval: string
  hops: HopForm[]
}

const EMPTY_FORM: ChannelForm = {
  name: "",
  enabled: true,
  remark: "",
  accessMode: "gateway",
  username: "",
  password: "",
  listenAddress: "127.0.0.1",
  listenPort: "10809",
  protocol: "mixed",
  strategy: "manual",
  loadBalanceStrategy: "round-robin",
  hashKey: "",
  nodeIds: [],
  groupIds: [],
  blockedNodeIds: [],
  filter: "",
  excludeFilter: "",
  probeUrl: "https://www.gstatic.com/generate_204",
  probeInterval: "300",
  hops: [],
}

function hopToForm(hop: ProxyChainHop): HopForm {
  return {
    kind: hop.groupId ? "group" : "node",
    targetId: hop.groupId ?? hop.nodeId ?? "",
    filter: hop.filter ?? "",
    excludeFilter: hop.excludeFilter ?? "",
  }
}

function channelToForm(channel: ProxyChannel): ChannelForm {
  return {
    name: channel.name,
    enabled: channel.enabled,
    remark: channel.remark,
    accessMode: channel.accessMode,
    username: channel.username,
    password: "",
    listenAddress: channel.listenAddress || "127.0.0.1",
    listenPort: channel.listenPort ? String(channel.listenPort) : "10809",
    protocol: channel.protocol,
    strategy: channel.strategy,
    loadBalanceStrategy: channel.loadBalanceStrategy,
    hashKey: channel.hashKey,
    nodeIds: channel.nodeIds,
    groupIds: channel.groupIds,
    blockedNodeIds: channel.blockedNodeIds,
    filter: channel.filter,
    excludeFilter: channel.excludeFilter,
    probeUrl: channel.probeUrl,
    probeInterval: String(channel.probeInterval),
    hops: channel.chainHops.map(hopToForm),
  }
}

function formToPayload(form: ChannelForm) {
  return {
    name: form.name.trim(),
    enabled: form.enabled,
    remark: form.remark.trim(),
    accessMode: form.accessMode,
    username: form.username.trim(),
    ...(form.password ? { password: form.password } : {}),
    listenAddress: form.listenAddress.trim(),
    listenPort: form.accessMode === "standalone" ? Number(form.listenPort) : null,
    protocol: form.protocol,
    strategy: form.strategy,
    loadBalanceStrategy: form.loadBalanceStrategy,
    hashKey: form.hashKey.trim(),
    nodeIds: form.nodeIds,
    groupIds: form.groupIds,
    blockedNodeIds: form.blockedNodeIds,
    filter: form.filter.trim(),
    excludeFilter: form.excludeFilter.trim(),
    chainHops: form.hops
      .filter((hop) => hop.targetId)
      .map((hop) => ({
        ...(hop.kind === "node" ? { nodeId: hop.targetId } : { groupId: hop.targetId }),
        ...(hop.filter.trim() ? { filter: hop.filter.trim() } : {}),
        ...(hop.excludeFilter.trim() ? { excludeFilter: hop.excludeFilter.trim() } : {}),
      })),
    probeUrl: form.probeUrl.trim(),
    probeInterval: Number(form.probeInterval),
  }
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown }
    return typeof data.error === "string" && data.error ? data.error : fallback
  } catch {
    return fallback
  }
}

interface ProxyChannelDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** 编辑时传入；新建为空 */
  channel: ProxyChannel | null
  prefillNodeIds?: string[]
  prefillGroupIds?: string[]
  onSaved: () => void
}

export function ProxyChannelDialog({
  open,
  onOpenChange,
  channel,
  prefillNodeIds,
  prefillGroupIds,
  onSaved,
}: ProxyChannelDialogProps) {
  const [form, setForm] = useState<ChannelForm>(EMPTY_FORM)
  const [nodes, setNodes] = useState<ProxyNode[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [nodeSearch, setNodeSearch] = useState("")
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setForm(
      channel
        ? channelToForm(channel)
        : {
            ...EMPTY_FORM,
            nodeIds: prefillNodeIds ?? [],
            groupIds: prefillGroupIds ?? [],
          }
    )
    setNodeSearch("")
  }, [open, channel, prefillNodeIds, prefillGroupIds])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    Promise.all([
      fetch("/api/nodes").then((res) => (res.ok ? res.json() : [])),
      fetch("/api/groups").then((res) => (res.ok ? res.json() : [])),
    ])
      .then(([nodeData, groupData]) => {
        if (cancelled) return
        if (Array.isArray(nodeData)) setNodes(nodeData as ProxyNode[])
        if (Array.isArray(groupData)) setGroups(groupData as Group[])
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open])

  const filteredNodes = useMemo(() => {
    const keyword = nodeSearch.trim().toLowerCase()
    if (!keyword) return nodes
    return nodes.filter((node) =>
      `${node.name} ${node.server}`.toLowerCase().includes(keyword)
    )
  }, [nodes, nodeSearch])

  const update = <K extends keyof ChannelForm>(key: K, value: ChannelForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const toggleNode = (list: "nodeIds" | "blockedNodeIds", nodeId: string, checked: boolean) => {
    setForm((prev) => ({
      ...prev,
      [list]: checked ? [...prev[list], nodeId] : prev[list].filter((id) => id !== nodeId),
    }))
  }

  const toggleGroup = (groupId: string, checked: boolean) => {
    setForm((prev) => ({
      ...prev,
      groupIds: checked ? [...prev.groupIds, groupId] : prev.groupIds.filter((id) => id !== groupId),
    }))
  }

  const updateHop = (index: number, patch: Partial<HopForm>) => {
    setForm((prev) => ({
      ...prev,
      hops: prev.hops.map((hop, i) => (i === index ? { ...hop, ...patch } : hop)),
    }))
  }

  const handleSave = async () => {
    if (!form.name.trim()) {
      showToast({ title: "请填写通道名称", variant: "destructive" })
      return
    }
    if (form.accessMode === "gateway") {
      if (!form.username.trim()) {
        showToast({ title: "共享网关模式必须填写代理账号", variant: "destructive" })
        return
      }
      if (!channel?.hasPassword && !form.password) {
        showToast({ title: "共享网关模式必须填写代理密码", variant: "destructive" })
        return
      }
    }
    setSaving(true)
    try {
      const res = await fetch(
        channel ? `/api/proxy-gateway/channels/${channel.id}` : "/api/proxy-gateway/channels",
        {
          method: channel ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(formToPayload(form)),
        }
      )
      if (!res.ok) {
        showToast({
          title: "保存失败",
          description: await readErrorMessage(res, "请检查填写内容"),
          variant: "destructive",
        })
        return
      }
      showToast({ title: channel ? "通道已更新" : "通道已创建", variant: "success" })
      onOpenChange(false)
      onSaved()
    } catch {
      showToast({ title: "保存失败", description: "网络错误", variant: "destructive" })
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[88vh] max-w-2xl overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{channel ? "编辑代理通道" : "新建代理通道"}</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[12px]">名称</Label>
              <Input
                className="h-8 text-[12px]"
                value={form.name}
                onChange={(e) => update("name", e.target.value)}
                placeholder="例如：香港出口"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[12px]">接入方式</Label>
              <select
                className={SELECT_CLASS}
                value={form.accessMode}
                onChange={(e) =>
                  update("accessMode", e.target.value as ChannelForm["accessMode"])
                }
              >
                <option value="gateway">共享网关（账号区分）</option>
                <option value="standalone">独立端口</option>
              </select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[12px]">代理账号</Label>
              <Input
                className="h-8 font-mono text-[12px]"
                value={form.username}
                onChange={(e) => update("username", e.target.value)}
                placeholder="字母数字 . _ -"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[12px]">代理密码</Label>
              <Input
                type="password"
                className="h-8 text-[12px]"
                value={form.password}
                onChange={(e) => update("password", e.target.value)}
                placeholder={channel?.hasPassword ? "已保存，留空不修改" : "密码"}
              />
            </div>
          </div>

          {form.accessMode === "standalone" && (
            <div className="grid gap-3 sm:grid-cols-3">
              <div className="space-y-1.5">
                <Label className="text-[12px]">监听地址</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  value={form.listenAddress}
                  onChange={(e) => update("listenAddress", e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">监听端口</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  value={form.listenPort}
                  onChange={(e) => update("listenPort", e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">协议</Label>
                <select
                  className={SELECT_CLASS}
                  value={form.protocol}
                  onChange={(e) =>
                    update("protocol", e.target.value as ProxyChannelProtocol)
                  }
                >
                  {Object.entries(PROXY_CHANNEL_PROTOCOL_LABELS).map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[12px]">选路策略</Label>
              <select
                className={SELECT_CLASS}
                value={form.strategy}
                onChange={(e) => update("strategy", e.target.value as ProxyChannelStrategy)}
              >
                {Object.entries(PROXY_STRATEGY_LABELS).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1.5">
              <Label className="text-[12px]">探测地址 / 间隔（秒）</Label>
              <div className="flex gap-2">
                <Input
                  className="h-8 text-[12px]"
                  value={form.probeUrl}
                  onChange={(e) => update("probeUrl", e.target.value)}
                />
                <Input
                  className="h-8 w-20 text-[12px]"
                  value={form.probeInterval}
                  onChange={(e) => update("probeInterval", e.target.value)}
                />
              </div>
            </div>
          </div>

          {form.strategy === "load-balance" && (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label className="text-[12px]">负载均衡方式</Label>
                <select
                  className={SELECT_CLASS}
                  value={form.loadBalanceStrategy}
                  onChange={(e) =>
                    update("loadBalanceStrategy", e.target.value as ProxyLoadBalanceStrategy)
                  }
                >
                  <option value="round-robin">轮询</option>
                  <option value="consistent-hashing">一致性哈希</option>
                  <option value="sticky-sessions">会话保持</option>
                </select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">hash-key（可选）</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  value={form.hashKey}
                  onChange={(e) => update("hashKey", e.target.value)}
                  placeholder="dst-ip"
                />
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[12px]">节点筛选正则</Label>
              <Input
                className="h-8 text-[12px]"
                value={form.filter}
                onChange={(e) => update("filter", e.target.value)}
                placeholder="例如：香港|HK"
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[12px]">排除正则</Label>
              <Input
                className="h-8 text-[12px]"
                value={form.excludeFilter}
                onChange={(e) => update("excludeFilter", e.target.value)}
                placeholder="例如：过期|官网"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label className="text-[12px]">出口节点池分组</Label>
            {groups.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">暂无分组</p>
            ) : (
              <ScrollArea className="max-h-28 rounded-md border p-2">
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {groups.map((group) => (
                    <label key={group.id} className="flex items-center gap-2 text-[12px]">
                      <Checkbox
                        checked={form.groupIds.includes(group.id)}
                        onCheckedChange={(checked) => toggleGroup(group.id, checked === true)}
                      />
                      <span className="truncate">{group.name}</span>
                    </label>
                  ))}
                </div>
              </ScrollArea>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <Label className="text-[12px]">出口节点（可多选）</Label>
              <Input
                className="h-7 w-44 text-[11px]"
                value={nodeSearch}
                onChange={(e) => setNodeSearch(e.target.value)}
                placeholder="搜索节点名 / 地址"
              />
            </div>
            <ScrollArea className="max-h-40 rounded-md border p-2">
              {filteredNodes.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">没有匹配的节点</p>
              ) : (
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {filteredNodes.map((node) => (
                    <label key={node.id} className="flex items-center gap-2 text-[12px]">
                      <Checkbox
                        checked={form.nodeIds.includes(node.id)}
                        onCheckedChange={(checked) =>
                          toggleNode("nodeIds", node.id, checked === true)
                        }
                      />
                      <span className="truncate">{node.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </ScrollArea>
          </div>

          <div className="space-y-1.5">
            <Label className="text-[12px]">屏蔽节点（勾选后不参与分流）</Label>
            <ScrollArea className="max-h-28 rounded-md border p-2">
              {nodes.length === 0 ? (
                <p className="text-[11px] text-muted-foreground">暂无节点</p>
              ) : (
                <div className="grid gap-1.5 sm:grid-cols-2">
                  {nodes.map((node) => (
                    <label key={node.id} className="flex items-center gap-2 text-[12px]">
                      <Checkbox
                        checked={form.blockedNodeIds.includes(node.id)}
                        onCheckedChange={(checked) =>
                          toggleNode("blockedNodeIds", node.id, checked === true)
                        }
                      />
                      <span className="truncate">{node.name}</span>
                    </label>
                  ))}
                </div>
              )}
            </ScrollArea>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <Label className="text-[12px]">前置跳板链（按顺序串联，最多 {MAX_CHAIN_HOPS} 跳）</Label>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 px-2 text-[11px]"
                disabled={form.hops.length >= MAX_CHAIN_HOPS}
                onClick={() =>
                  update("hops", [
                    ...form.hops,
                    { kind: "node", targetId: "", filter: "", excludeFilter: "" },
                  ])
                }
              >
                <Plus className="mr-1 h-3 w-3" />
                添加跳点
              </Button>
            </div>
            {form.hops.length === 0 ? (
              <p className="text-[11px] text-muted-foreground">不设置则直接使用出口节点</p>
            ) : (
              <div className="space-y-2">
                {form.hops.map((hop, index) => (
                  <div key={index} className="space-y-1.5 rounded-md border p-2">
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-muted-foreground">第 {index + 1} 跳</span>
                      <select
                        className={SELECT_CLASS + " w-24"}
                        value={hop.kind}
                        onChange={(e) =>
                          updateHop(index, {
                            kind: e.target.value as HopForm["kind"],
                            targetId: "",
                          })
                        }
                      >
                        <option value="node">节点</option>
                        <option value="group">分组</option>
                      </select>
                      <select
                        className={SELECT_CLASS + " flex-1"}
                        value={hop.targetId}
                        onChange={(e) => updateHop(index, { targetId: e.target.value })}
                      >
                        <option value="">选择{hop.kind === "node" ? "节点" : "分组"}</option>
                        {(hop.kind === "node" ? nodes : groups).map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.name}
                          </option>
                        ))}
                      </select>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        onClick={() =>
                          update(
                            "hops",
                            form.hops.filter((_, i) => i !== index)
                          )
                        }
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </Button>
                    </div>
                    <div className="grid gap-2 sm:grid-cols-2">
                      <Input
                        className="h-7 text-[11px]"
                        value={hop.filter}
                        onChange={(e) => updateHop(index, { filter: e.target.value })}
                        placeholder="跳点筛选正则（可选）"
                      />
                      <Input
                        className="h-7 text-[11px]"
                        value={hop.excludeFilter}
                        onChange={(e) => updateHop(index, { excludeFilter: e.target.value })}
                        placeholder="跳点排除正则（可选）"
                      />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <Label className="text-[12px]">备注</Label>
            <Textarea
              className="min-h-[60px] text-[12px]"
              value={form.remark}
              onChange={(e) => update("remark", e.target.value)}
              placeholder="可选"
            />
          </div>

          <label className="flex items-center gap-2 text-[12px]">
            <Checkbox
              checked={form.enabled}
              onCheckedChange={(checked) => update("enabled", checked === true)}
            />
            启用该通道
          </label>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button onClick={handleSave} disabled={saving}>
            {saving ? "保存中…" : "保存"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
