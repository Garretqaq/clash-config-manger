"use client"

import { useEffect, useMemo, useState } from "react"
import { Eye, EyeOff, Loader2, Plus, Trash2 } from "lucide-react"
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
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { showToast } from "@/components/ui/toast"
import {
  MAX_CHAIN_HOPS,
  PROXY_CHANNEL_PROTOCOL_LABELS,
  PROXY_DIRECT_NODE_ID,
  PROXY_DIRECT_NODE_NAME,
  PROXY_STRATEGY_LABELS,
  type Group,
  type ProxyChainHop,
  type ProxyChannel,
  type ProxyChannelProtocol,
  type ProxyChannelStrategy,
  type ProxyLoadBalanceStrategy,
  type ProxyNode,
} from "@/lib/types"

/** Radix Select 的 value 不允许空字符串，分别表示「未选择跳点」和「默认 hash-key」 */
const NO_HOP_TARGET = "__none__"
const DEFAULT_HASH_KEY = "__default__"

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

interface NodeSection {
  id: string
  name: string
  nodes: ProxyNode[]
}

/** 按分组给节点分节：分组按排序权重排列，未分组或已失效分组的节点放最后 */
function groupNodesByGroup(nodes: ProxyNode[], groups: Group[]): NodeSection[] {
  const orderedGroups = [...groups].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)
  )
  const buckets = new Map<string, ProxyNode[]>(orderedGroups.map((group) => [group.id, []]))
  const ungrouped: ProxyNode[] = []
  for (const node of nodes) {
    const bucket = node.groupId ? buckets.get(node.groupId) : undefined
    if (bucket) bucket.push(node)
    else ungrouped.push(node)
  }
  const sections = orderedGroups
    .map((group) => ({ id: group.id, name: group.name, nodes: buckets.get(group.id) ?? [] }))
    .filter((section) => section.nodes.length > 0)
  if (ungrouped.length > 0) {
    sections.push({ id: "__ungrouped__", name: "未分组", nodes: ungrouped })
  }
  return sections
}

interface NodeChecklistProps {
  title: string
  emptyHint: string
  nodes: ProxyNode[]
  groups: Group[]
  selected: string[]
  maxHeightClass: string
  onToggle: (nodeId: string, checked: boolean) => void
}

/** 按分组分节展示的节点多选列表 */
function NodeChecklist({
  title,
  emptyHint,
  nodes,
  groups,
  selected,
  maxHeightClass,
  onToggle,
}: NodeChecklistProps) {
  const [keyword, setKeyword] = useState("")
  const selectedSet = useMemo(() => new Set(selected), [selected])
  const validSelectedCount = useMemo(() => {
    if (nodes.length === 0) return selected.length
    const existingIds = new Set(nodes.map((node) => node.id))
    return selected.filter((id) => existingIds.has(id)).length
  }, [nodes, selected])

  const sections = useMemo(() => {
    const kw = keyword.trim().toLowerCase()
    const groupName = (node: ProxyNode) =>
      groups.find((group) => group.id === node.groupId)?.name ?? ""
    const matched = kw
      ? nodes.filter((node) =>
          `${node.name} ${node.server} ${groupName(node)}`.toLowerCase().includes(kw)
        )
      : nodes
    return groupNodesByGroup(matched, groups)
  }, [nodes, groups, keyword])

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-[12px]">
          {title}
          {validSelectedCount > 0 && (
            <span className="ml-1.5 text-[11px] font-normal text-muted-foreground">
              已选 {validSelectedCount}
            </span>
          )}
        </Label>
        <Input
          className="h-7 w-44 text-[11px]"
          value={keyword}
          onChange={(e) => setKeyword(e.target.value)}
          placeholder="搜索节点 / 分组"
        />
      </div>
      <ScrollArea className={`${maxHeightClass} rounded-md border`}>
        {sections.length === 0 ? (
          <p className="p-2 text-[11px] text-muted-foreground">{emptyHint}</p>
        ) : (
          <div className="divide-y">
            {sections.map((section) => {
              const all = section.nodes.every((node) => selectedSet.has(node.id))
              const some = section.nodes.some((node) => selectedSet.has(node.id))
              return (
                <div key={section.id} className="p-2">
                  <div className="flex items-center gap-2">
                    <Checkbox
                      checked={all ? true : some ? "indeterminate" : false}
                      onCheckedChange={() => {
                        for (const node of section.nodes) {
                          if (all ? selectedSet.has(node.id) : !selectedSet.has(node.id)) {
                            onToggle(node.id, !all)
                          }
                        }
                      }}
                    />
                    <span className="truncate text-[11px] font-medium text-muted-foreground">
                      {section.name}
                      <span className="ml-1 font-normal">（{section.nodes.length}）</span>
                    </span>
                  </div>
                  <div className="mt-1.5 grid gap-1.5 pl-6 sm:grid-cols-2">
                    {section.nodes.map((node) => (
                      <label key={node.id} className="flex items-center gap-2 text-[12px]">
                        <Checkbox
                          checked={selectedSet.has(node.id)}
                          onCheckedChange={(checked) => onToggle(node.id, checked === true)}
                        />
                        <span className="truncate" title={node.name}>
                          {node.name}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </ScrollArea>
    </div>
  )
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
  const [saving, setSaving] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [loadedSavedPassword, setLoadedSavedPassword] = useState<string | null>(null)
  const [loadingPassword, setLoadingPassword] = useState(false)
  const [passwordModified, setPasswordModified] = useState(false)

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
    setShowPassword(false)
    setLoadedSavedPassword(null)
    setLoadingPassword(false)
    setPasswordModified(false)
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
        // 分组快捷入口预填时展开成具体节点，勾选语义统一为「选中节点」
        if (!channel && prefillGroupIds?.length && Array.isArray(nodeData)) {
          const prefilled = new Set(prefillGroupIds)
          const ids = (nodeData as ProxyNode[])
            .filter((node) => node.groupId && prefilled.has(node.groupId))
            .map((node) => node.id)
          setForm((prev) => ({
            ...prev,
            groupIds: [],
            nodeIds: Array.from(new Set([...prev.nodeIds, ...ids])),
          }))
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open, channel, prefillGroupIds])

  const nodeSections = useMemo(() => groupNodesByGroup(nodes, groups), [nodes, groups])

  // 旧版候选池字段不再提供编辑入口，仅在有值时提示并可一键清空
  const legacyPoolParts = [
    form.groupIds.length > 0 ? `${form.groupIds.length} 个分组引用` : "",
    form.blockedNodeIds.length > 0 ? `${form.blockedNodeIds.length} 个屏蔽节点` : "",
    form.filter.trim() ? "节点筛选正则" : "",
    form.excludeFilter.trim() ? "排除正则" : "",
  ].filter(Boolean)

  const update = <K extends keyof ChannelForm>(key: K, value: ChannelForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }))
  }

  const toggleNode = (nodeId: string, checked: boolean) => {
    setForm((prev) => ({
      ...prev,
      nodeIds: checked ? [...prev.nodeIds, nodeId] : prev.nodeIds.filter((id) => id !== nodeId),
    }))
  }

  const updateHop = (index: number, patch: Partial<HopForm>) => {
    setForm((prev) => ({
      ...prev,
      hops: prev.hops.map((hop, i) => (i === index ? { ...hop, ...patch } : hop)),
    }))
  }

  const handleTogglePassword = async () => {
    if (showPassword) {
      setShowPassword(false)
      return
    }
    if (channel?.hasPassword && !passwordModified && loadedSavedPassword === null) {
      if (channel.password !== undefined) {
        setLoadedSavedPassword(channel.password)
        setShowPassword(true)
        return
      }
      if (loadingPassword) return
      setLoadingPassword(true)
      try {
        const res = await fetch(`/api/proxy-gateway/channels/${channel.id}/password`)
        if (!res.ok) {
          showToast({
            title: "获取密码失败",
            description: await readErrorMessage(res, "请稍后重试"),
            variant: "destructive",
          })
          return
        }
        const data = (await res.json()) as { password?: unknown }
        setLoadedSavedPassword(typeof data.password === "string" ? data.password : "")
      } catch {
        showToast({ title: "获取密码失败", description: "网络错误", variant: "destructive" })
        return
      } finally {
        setLoadingPassword(false)
      }
    }
    setShowPassword(true)
  }

  const passwordDisplayValue = passwordModified
    ? form.password
    : showPassword && loadedSavedPassword !== null
      ? loadedSavedPassword
      : form.password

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
    } else if (form.username.trim() && !channel?.hasPassword && !form.password) {
      showToast({ title: "配置代理账号时必须同时填写代理密码", variant: "destructive" })
      return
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
              <Select
                value={form.accessMode}
                onValueChange={(value) => update("accessMode", value as ChannelForm["accessMode"])}
              >
                <SelectTrigger className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="gateway">共享网关（账号区分）</SelectItem>
                  <SelectItem value="standalone">独立端口</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[12px]">代理账号</Label>
              <Input
                className="h-8 font-mono text-[12px]"
                value={form.username}
                onChange={(e) => update("username", e.target.value)}
                placeholder={
                  form.accessMode === "standalone"
                    ? "留空表示无认证（字母数字 . _ -）"
                    : "字母数字 . _ -"
                }
              />
            </div>
            <div className="space-y-1.5">
              <Label className="text-[12px]">代理密码</Label>
              <div className="relative">
                <Input
                  type={showPassword ? "text" : "password"}
                  className="h-8 pr-8 font-mono text-[12px]"
                  value={passwordDisplayValue}
                  onChange={(e) => {
                    setPasswordModified(true)
                    update("password", e.target.value)
                  }}
                  placeholder={channel?.hasPassword ? "已保存，留空不修改" : "密码"}
                />
                <button
                  type="button"
                  onClick={() => void handleTogglePassword()}
                  disabled={loadingPassword}
                  aria-label={showPassword ? "隐藏代理密码" : "查看代理密码"}
                  className="absolute right-1 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:opacity-50"
                >
                  {loadingPassword ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : showPassword ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                </button>
              </div>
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
                <Select
                  value={form.protocol}
                  onValueChange={(value) => update("protocol", value as ProxyChannelProtocol)}
                >
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(PROXY_CHANNEL_PROTOCOL_LABELS).map(([value, label]) => (
                      <SelectItem key={value} value={value}>
                        {label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          <div className="grid gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label className="text-[12px]">选路策略</Label>
              <Select
                value={form.strategy}
                onValueChange={(value) => update("strategy", value as ProxyChannelStrategy)}
              >
                <SelectTrigger className="h-8 text-[12px]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {Object.entries(PROXY_STRATEGY_LABELS).map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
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
                <Select
                  value={form.loadBalanceStrategy}
                  onValueChange={(value) => {
                    const nextStrategy = value as ProxyLoadBalanceStrategy
                    setForm((prev) => ({
                      ...prev,
                      loadBalanceStrategy: nextStrategy,
                      ...(nextStrategy === "round-robin" ? { hashKey: "" } : {}),
                    }))
                  }}
                >
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="round-robin">轮询</SelectItem>
                    <SelectItem value="consistent-hashing">一致性哈希</SelectItem>
                    <SelectItem value="sticky-sessions">会话保持</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">hash-key（可选）</Label>
                <Select
                  disabled={form.loadBalanceStrategy === "round-robin"}
                  value={
                    form.loadBalanceStrategy === "round-robin" || form.hashKey !== "in-user"
                      ? DEFAULT_HASH_KEY
                      : "in-user"
                  }
                  onValueChange={(value) =>
                    update("hashKey", value === DEFAULT_HASH_KEY ? "" : value)
                  }
                >
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={DEFAULT_HASH_KEY}>默认（按目标地址哈希）</SelectItem>
                    <SelectItem value="in-user">按入站账号（in-user）</SelectItem>
                  </SelectContent>
                </Select>
                {form.loadBalanceStrategy === "round-robin" && (
                  <p className="text-[11px] text-muted-foreground">轮询策略不使用 hash-key</p>
                )}
              </div>
            </div>
          )}

          <label className="flex items-start gap-2 rounded-md border px-2.5 py-2 text-[12px]">
            <Checkbox
              className="mt-0.5"
              checked={form.nodeIds.includes(PROXY_DIRECT_NODE_ID)}
              onCheckedChange={(checked) => toggleNode(PROXY_DIRECT_NODE_ID, checked === true)}
            />
            <span className="space-y-0.5">
              <span className="block font-medium">{PROXY_DIRECT_NODE_NAME}</span>
              <span className="block text-[11px] text-muted-foreground">
                不经节点，直接用运行网关的这台机器的网络出网（可访问其所在内网）；可与节点混选，不经过前置跳板链
              </span>
            </span>
          </label>

          <NodeChecklist
            title="出口节点（可多选）"
            emptyHint={nodes.length === 0 ? "暂无节点" : "没有匹配的节点"}
            nodes={nodes}
            groups={groups}
            selected={form.nodeIds}
            maxHeightClass="max-h-56"
            onToggle={toggleNode}
          />

          {legacyPoolParts.length > 0 && (
            <p className="text-[11px] text-muted-foreground">
              旧配置仍保留 {legacyPoolParts.join("、")}（继续参与出口过滤，屏蔽节点同时作用于跳板节点）。
              <button
                type="button"
                className="ml-1 text-primary hover:underline"
                onClick={() => {
                  update("groupIds", [])
                  update("blockedNodeIds", [])
                  update("filter", "")
                  update("excludeFilter", "")
                }}
              >
                全部清空
              </button>
            </p>
          )}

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
                      <Select
                        value={hop.kind}
                        onValueChange={(value) =>
                          updateHop(index, {
                            kind: value as HopForm["kind"],
                            targetId: "",
                            filter: "",
                            excludeFilter: "",
                          })
                        }
                      >
                        <SelectTrigger className="h-8 w-24 text-[12px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="node">节点</SelectItem>
                          <SelectItem value="group">分组</SelectItem>
                        </SelectContent>
                      </Select>
                      <Select
                        value={hop.targetId || NO_HOP_TARGET}
                        onValueChange={(value) =>
                          updateHop(index, {
                            targetId: value === NO_HOP_TARGET ? "" : value,
                          })
                        }
                      >
                        <SelectTrigger className="h-8 flex-1 text-[12px]">
                          <SelectValue
                            placeholder={hop.kind === "node" ? "选择节点" : "选择分组"}
                          />
                        </SelectTrigger>
                        <SelectContent className="max-h-80">
                          <SelectItem value={NO_HOP_TARGET}>未选择</SelectItem>
                          {hop.kind === "node"
                            ? nodeSections.map((section) => (
                                <SelectGroup key={section.id}>
                                  <SelectLabel>
                                    {section.name}（{section.nodes.length}）
                                  </SelectLabel>
                                  {section.nodes.map((node) => (
                                    <SelectItem key={node.id} value={node.id}>
                                      {node.name}
                                    </SelectItem>
                                  ))}
                                </SelectGroup>
                              ))
                            : groups.map((group) => (
                                <SelectItem key={group.id} value={group.id}>
                                  {group.name}
                                </SelectItem>
                              ))}
                        </SelectContent>
                      </Select>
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
                    {hop.targetId ? (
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
                    ) : (
                      <p className="text-[11px] text-muted-foreground">
                        选择跳点后才生效，未选择的空跳点保存时自动忽略
                      </p>
                    )}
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
