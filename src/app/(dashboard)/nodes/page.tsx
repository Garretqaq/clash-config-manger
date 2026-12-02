"use client"

import { useState, useEffect, useCallback, useMemo, useRef } from "react"
import { DndContext, DragEndEvent, DragOverlay, DragStartEvent } from "@dnd-kit/core"
import { PageHeader } from "@/components/layout/PageHeader"
import { Button } from "@/components/ui/button"
import { NodePool } from "@/components/nodes/NodePool"
import { GroupCard } from "@/components/groups/GroupCard"
import { NodeCard } from "@/components/nodes/NodeCard"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { useConfirmDialog } from "@/components/ui/confirm-dialog"
import { showToast } from "@/components/ui/toast"
import { PageLoading } from "@/components/ui/states"
import { FolderPlus, Plus, ChevronDown, ChevronRight, Eye, Code, Wifi, Loader2, CheckSquare, Square } from "lucide-react"
import type { ProxyNode, Group, ProxyType } from "@/lib/types"
import { cn } from "@/lib/utils"
import yaml from "js-yaml"

const NODE_TYPES: { value: ProxyType; label: string }[] = [
  { value: "ss", label: "Shadowsocks" },
  { value: "ssr", label: "ShadowsocksR" },
  { value: "vmess", label: "VMess" },
  { value: "vless", label: "VLESS" },
  { value: "trojan", label: "Trojan" },
  { value: "socks5", label: "SOCKS5" },
  { value: "http", label: "HTTP" },
  { value: "hysteria", label: "Hysteria" },
  { value: "hysteria2", label: "Hysteria2" },
  { value: "anytls", label: "AnyTLS" },
  { value: "trusttunnel", label: "TrustTunnel" },
  { value: "openvpn", label: "OpenVPN" },
  { value: "tailscale", label: "Tailscale" },
  { value: "gost-relay", label: "GostRelay" },
]

const VALID_PROXY_TYPES = new Set<string>(NODE_TYPES.map((t) => t.value))

function isValidProxyType(value: unknown): value is ProxyType {
  return typeof value === "string" && VALID_PROXY_TYPES.has(value)
}

// 各类型节点的额外配置字段
const NODE_TYPE_PARAMS: Record<ProxyType, { key: string; label: string; placeholder?: string; type?: string }[]> = {
  ss: [
    { key: "cipher", label: "加密方式", placeholder: "aes-256-gcm" },
    { key: "password", label: "密码", placeholder: "密码" },
  ],
  ssr: [
    { key: "cipher", label: "加密方式", placeholder: "aes-256-cfb" },
    { key: "password", label: "密码", placeholder: "密码" },
    { key: "protocol", label: "协议", placeholder: "origin" },
    { key: "obfs", label: "混淆", placeholder: "plain" },
  ],
  vmess: [
    { key: "uuid", label: "UUID", placeholder: "7d1511d1-397f-4ffa-99a2-022a7cf20b83" },
    { key: "alterId", label: "Alter ID", placeholder: "0" },
    { key: "cipher", label: "加密方式", placeholder: "auto" },
    { key: "network", label: "传输方式", placeholder: "ws" },
    { key: "servername", label: "SNI/Host", placeholder: "www.bing.com" },
    { key: "ws-path", label: "WebSocket 路径", placeholder: "/" },
    { key: "tls", label: "TLS", placeholder: "true/false" },
    { key: "udp", label: "UDP", placeholder: "true/false" },
  ],
  vless: [
    { key: "uuid", label: "UUID", placeholder: "7d1511d1-397f-4ffa-99a2-022a7cf20b83" },
    { key: "network", label: "传输方式", placeholder: "ws" },
    { key: "servername", label: "SNI/Host", placeholder: "www.bing.com" },
    { key: "ws-path", label: "WebSocket 路径", placeholder: "/" },
    { key: "tls", label: "TLS", placeholder: "true/false" },
    { key: "flow", label: "Flow", placeholder: "xtls-rprx-vision" },
  ],
  trojan: [
    { key: "password", label: "密码", placeholder: "密码" },
    { key: "sni", label: "SNI", placeholder: "www.bing.com" },
    { key: "network", label: "传输方式", placeholder: "ws" },
    { key: "ws-path", label: "WebSocket 路径", placeholder: "/" },
    { key: "tls", label: "TLS", placeholder: "true/false" },
  ],
  socks5: [
    { key: "username", label: "用户名", placeholder: "用户名（可选）" },
    { key: "password", label: "密码", placeholder: "密码（可选）" },
    { key: "udp", label: "UDP", placeholder: "true/false" },
  ],
  http: [
    { key: "username", label: "用户名", placeholder: "用户名（可选）" },
    { key: "password", label: "密码", placeholder: "密码（可选）" },
  ],
  hysteria: [
    { key: "auth", label: "认证字符串", placeholder: "认证字符串" },
    { key: "upmbps", label: "上传带宽 (Mbps)", placeholder: "100" },
    { key: "downmbps", label: "下载带宽 (Mbps)", placeholder: "100" },
    { key: "sni", label: "SNI", placeholder: "www.bing.com" },
    { key: "alpn", label: "ALPN", placeholder: "h3" },
  ],
  hysteria2: [
    { key: "password", label: "密码", placeholder: "密码" },
    { key: "upmbps", label: "上传带宽 (Mbps)", placeholder: "100" },
    { key: "downmbps", label: "下载带宽 (Mbps)", placeholder: "100" },
    { key: "sni", label: "SNI", placeholder: "www.bing.com" },
  ],
  anytls: [
    { key: "password", label: "密码", placeholder: "密码" },
    { key: "client-fingerprint", label: "客户端指纹", placeholder: "chrome" },
    { key: "sni", label: "SNI", placeholder: "www.bing.com" },
    { key: "udp", label: "UDP", placeholder: "true/false" },
    { key: "skip-cert-verify", label: "跳过证书验证", placeholder: "true/false" },
    { key: "idle-session-check-interval", label: "空闲检查间隔(秒)", placeholder: "30" },
    { key: "idle-session-timeout", label: "空闲超时(秒)", placeholder: "30" },
  ],
  trusttunnel: [
    { key: "username", label: "用户名", placeholder: "用户名" },
    { key: "password", label: "密码", placeholder: "密码" },
    { key: "sni", label: "SNI", placeholder: "www.bing.com" },
    { key: "udp", label: "UDP", placeholder: "true/false" },
    { key: "client-fingerprint", label: "客户端指纹", placeholder: "chrome" },
    { key: "alpn", label: "ALPN", placeholder: "h2" },
  ],
  openvpn: [
    { key: "username", label: "用户名", placeholder: "用户名" },
    { key: "password", label: "密码", placeholder: "密码" },
    { key: "ca", label: "CA 证书", placeholder: "-----BEGIN CERTIFICATE-----" },
    { key: "proto", label: "协议", placeholder: "udp / tcp" },
    { key: "cipher", label: "加密方式", placeholder: "AES-128-GCM" },
  ],
  tailscale: [
    { key: "auth-key", label: "Auth Key", placeholder: "tskey-auth-xxxx" },
    { key: "hostname", label: "主机名", placeholder: "mihomo" },
    { key: "control-url", label: "控制服务器", placeholder: "https://controlplane.tailscale.com" },
    { key: "ephemeral", label: "临时节点", placeholder: "true/false" },
    { key: "udp", label: "UDP", placeholder: "true/false" },
  ],
  "gost-relay": [
    { key: "username", label: "用户名", placeholder: "用户名" },
    { key: "password", label: "密码", placeholder: "密码" },
    { key: "tls", label: "TLS", placeholder: "true/false" },
    { key: "sni", label: "SNI", placeholder: "www.bing.com" },
    { key: "mux", label: "多路复用", placeholder: "true/false" },
    { key: "udp", label: "UDP", placeholder: "true/false" },
  ],
}

interface NewNodeForm {
  name: string
  type: ProxyType
  server: string
  port: string
  groupId: string
  params: Record<string, string>
}

const EMPTY_NODE_FORM: NewNodeForm = {
  name: "",
  type: "vmess",
  server: "",
  port: "",
  groupId: "",
  params: {},
}

// Radix Select 不允许空字符串作为 value，用哨兵值表示"不分配分组"
const NO_GROUP_VALUE = "__no_group__"
const OBJECT_MARKER = "__is_object__"
const ARRAY_MARKER = "__is_array__"
const NUMBER_MARKER = "__is_number__"
const CORE_KEYS = new Set(["name", "type", "server", "port"])
const TEST_BATCH_SIZE = 20

function isMetaKey(key: string): boolean {
  return (
    key.startsWith(OBJECT_MARKER) ||
    key.startsWith(ARRAY_MARKER) ||
    key.startsWith(NUMBER_MARKER)
  )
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

function configObjectToParams(config: Record<string, unknown> | null | undefined): Record<string, string> {
  const params: Record<string, string> = {}
  if (!config || typeof config !== "object") return params

  for (const [key, value] of Object.entries(config)) {
    if (value == null || CORE_KEYS.has(key) || isMetaKey(key)) continue
    if (Array.isArray(value)) {
      params[key] = value.join(", ")
      params[`${ARRAY_MARKER}${key}`] = "true"
    } else if (typeof value === "object") {
      params[key] = JSON.stringify(value)
      params[`${OBJECT_MARKER}${key}`] = "true"
    } else if (typeof value === "number") {
      params[key] = String(value)
      params[`${NUMBER_MARKER}${key}`] = "true"
    } else {
      params[key] = String(value)
    }
  }
  return params
}

function buildConfigFromParams(params: Record<string, string>): Record<string, unknown> {
  const config: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(params)) {
    if (isMetaKey(key) || CORE_KEYS.has(key)) continue
    const strValue = String(value ?? "")
    if (!strValue.trim()) continue

    if (params[`${ARRAY_MARKER}${key}`] === "true") {
      const items = strValue
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
      if (items.length > 0) {
        config[key] = items
      }
    } else if (params[`${OBJECT_MARKER}${key}`] === "true") {
      try {
        config[key] = JSON.parse(strValue)
      } catch {
        config[key] = strValue
      }
    } else if (params[`${NUMBER_MARKER}${key}`] === "true" && /^-?\d+(\.\d+)?$/.test(strValue.trim())) {
      config[key] = Number(strValue.trim())
    } else if (strValue.toLowerCase() === "true") {
      config[key] = true
    } else if (strValue.toLowerCase() === "false") {
      config[key] = false
    } else {
      config[key] = strValue
    }
  }
  return config
}

function buildYamlFromNodeForm(form: NewNodeForm): string {
  const cleanConfig = buildConfigFromParams(form.params)
  const trimmedPort = form.port.trim()
  const portNum = /^\d+$/.test(trimmedPort) ? Number(trimmedPort) : NaN
  const obj: Record<string, unknown> = {
    name: form.name || "未命名节点",
    type: form.type,
    ...(form.type === "tailscale" && !form.server
      ? {}
      : { server: form.server || "xxx.xxx.xxx.xxx" }),
    ...(form.type === "tailscale" && (!trimmedPort || portNum === 0)
      ? {}
      : { port: Number.isNaN(portNum) ? (form.port || 0) : portNum }),
    ...cleanConfig,
  }

  return yaml.dump([obj], { indent: 2, lineWidth: -1, noRefs: true, sortKeys: false }).trimEnd()
}

function validateYamlText(text: string): string | null {
  if (!text.trim()) return null
  try {
    const doc = yaml.load(text)
    const obj = Array.isArray(doc) ? (doc.length === 1 ? doc[0] : null) : doc
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
      return "YAML 必须是节点映射对象或单项节点数组"
    }
    return null
  } catch (e) {
    const err = e as { message?: string; mark?: { line?: number } }
    const line = err.mark?.line != null ? `第 ${err.mark.line + 1} 行：` : ""
    return `${line}YAML 语法错误 - ${err.message || String(e)}`
  }
}

function parseYamlToForm(text: string): Partial<NewNodeForm> | null {
  let doc: unknown
  try {
    doc = yaml.load(text)
  } catch {
    return null
  }
  const obj = (Array.isArray(doc) ? (doc.length === 1 ? doc[0] : null) : doc) as Record<string, unknown> | null
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null

  const result: Partial<NewNodeForm> = { params: {} }
  result.name = obj.name != null ? String(obj.name) : ""
  if (obj.type != null) {
    result.type = String(obj.type) as ProxyType
  }
  result.server = obj.server != null ? String(obj.server) : ""
  result.port = obj.port != null ? String(obj.port) : ""
  result.params = configObjectToParams(obj)
  return result
}

function parseYamlToNode(
  text: string
): { name: string; type: ProxyType | ""; server: string; port: string; config: Record<string, unknown> } | null {
  let doc: unknown
  try {
    doc = yaml.load(text)
  } catch {
    return null
  }
  const obj = (Array.isArray(doc) ? (doc.length === 1 ? doc[0] : null) : doc) as Record<string, unknown> | null
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null

  const config: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (!CORE_KEYS.has(key) && value != null) config[key] = value
  }
  return {
    name: obj.name != null ? String(obj.name) : "",
    type: obj.type != null ? (String(obj.type) as ProxyType) : "",
    server: obj.server != null ? String(obj.server) : "",
    port: obj.port != null ? String(obj.port) : "",
    config,
  }
}

export default function NodesPage() {
  const [nodes, setNodes] = useState<ProxyNode[]>([])
  const [groups, setGroups] = useState<Group[]>([])
  const [activeNode, setActiveNode] = useState<ProxyNode | null>(null)
  const [isAddGroupOpen, setIsAddGroupOpen] = useState(false)
  const [isAddingGroup, setIsAddingGroup] = useState(false)
  const [isAddNodeOpen, setIsAddNodeOpen] = useState(false)
  const [isAddingNode, setIsAddingNode] = useState(false)
  const [isEditNodeOpen, setIsEditNodeOpen] = useState(false)
  const [isSavingEdit, setIsSavingEdit] = useState(false)
  const [editingNode, setEditingNode] = useState<ProxyNode | null>(null)
  const [editNode, setEditNode] = useState<NewNodeForm>(EMPTY_NODE_FORM)
  const [showEditAdvanced, setShowEditAdvanced] = useState(false)
  const [showEditPreview, setShowEditPreview] = useState(false)
  const [showAdvanced, setShowAdvanced] = useState(false)
  const [showPreview, setShowPreview] = useState(false)
  const [yamlEditText, setYamlEditText] = useState("")
  const [editYamlEditText, setEditYamlEditText] = useState("")
  const yamlFocused = useRef(false)
  const editYamlFocused = useRef(false)
  const [newGroupName, setNewGroupName] = useState("")
  const [newNode, setNewNode] = useState<NewNodeForm>(EMPTY_NODE_FORM)
  const [loading, setLoading] = useState(true)
  const [connections, setConnections] = useState<Record<string, { connected: boolean; port: number }>>({})
  const [testingCounts, setTestingCounts] = useState<Map<string, number>>(new Map())
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedNodes, setSelectedNodes] = useState<Set<string>>(new Set())
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null)
  const [syncingGroupId, setSyncingGroupId] = useState<string | null>(null)
  const lastSelectedIdRef = useRef<string | null>(null)
  const { confirm } = useConfirmDialog()

  const testingNodes = useMemo(() => new Set(testingCounts.keys()), [testingCounts])

  const { poolNodes, nodesByGroup } = useMemo(() => {
    const pool: ProxyNode[] = []
    const byGroup = new Map<string, ProxyNode[]>()
    for (const node of nodes) {
      if (!node.groupId) {
        pool.push(node)
      } else {
        const list = byGroup.get(node.groupId)
        if (list) list.push(node)
        else byGroup.set(node.groupId, [node])
      }
    }
    return { poolNodes: pool, nodesByGroup: byGroup }
  }, [nodes])

  const fetchData = useCallback(async () => {
    try {
      const [nodesRes, groupsRes] = await Promise.all([
        fetch("/api/nodes"),
        fetch("/api/groups"),
      ])

      if (!nodesRes.ok || !groupsRes.ok) {
        const errMsg = !nodesRes.ok
          ? await readErrorMessage(nodesRes, "获取节点列表失败")
          : await readErrorMessage(groupsRes, "获取分组列表失败")
        throw new Error(errMsg)
      }

      const [nodesData, groupsData] = await Promise.all([
        nodesRes.json(),
        groupsRes.json(),
      ])

      if (!Array.isArray(nodesData) || !Array.isArray(groupsData)) {
        throw new Error("服务端返回数据格式异常")
      }

      setNodes(nodesData)
      setGroups(groupsData)
    } catch (error) {
      console.error("获取数据失败:", error)
      showToast({
        title: "加载失败",
        description: error instanceof Error ? error.message : "无法获取节点和分组数据",
        variant: "destructive",
      })
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  // 生成 YAML 预览
  const yamlPreview = useMemo(() => buildYamlFromNodeForm(newNode), [newNode])
  const editYamlPreview = useMemo(
    () => (editingNode ? buildYamlFromNodeForm(editNode) : ""),
    [editNode, editingNode]
  )

  // 表单 → YAML：表单变化时同步 textarea（textarea 聚焦时跳过，避免覆盖用户输入）
  useEffect(() => {
    if (showPreview && !yamlFocused.current) setYamlEditText(yamlPreview)
  }, [yamlPreview, showPreview])

  useEffect(() => {
    if (showEditPreview && !editYamlFocused.current) setEditYamlEditText(editYamlPreview)
  }, [editYamlPreview, showEditPreview])

  // YAML 语法错误（实时校验，仅在对应预览打开时）
  const yamlError = useMemo(() => (showPreview ? validateYamlText(yamlEditText) : null), [showPreview, yamlEditText])
  const editYamlError = useMemo(
    () => (showEditPreview ? validateYamlText(editYamlEditText) : null),
    [showEditPreview, editYamlEditText]
  )

  const handleDragStart = (event: DragStartEvent) => {
    const { active } = event
    const node = nodes.find((n) => n.id === active.id)
    if (node) {
      setActiveNode(node)
    }
  }

  const handleDragCancel = () => {
    setActiveNode(null)
  }

  const handleDragEnd = async (event: DragEndEvent) => {
    const { active, over } = event
    setActiveNode(null)

    if (!over) return

    const nodeId = String(active.id)
    let newGroupId: string | null = null

    if (over.id === "node-pool") {
      newGroupId = null
    } else if (typeof over.id === "string" && over.id.startsWith("group-")) {
      newGroupId = over.id.replace("group-", "")
    } else {
      return
    }

    const draggedNode = nodes.find((n) => n.id === nodeId)
    if (!draggedNode) return

    const previousGroupId = draggedNode.groupId ?? null
    // 同容器拖放无需请求接口
    if (newGroupId === previousGroupId) return

    // 乐观更新本地状态，失败时回滚
    setNodes((prev) =>
      prev.map((n) => (n.id === nodeId ? { ...n, groupId: newGroupId } : n))
    )

    try {
      const res = await fetch("/api/nodes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nodeIds: [nodeId],
          groupId: newGroupId,
        }),
      })

      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "保存分组更改失败"))
      }
    } catch (error) {
      console.error("保存分组更改失败:", error)
      setNodes((prev) =>
        prev.map((n) => (n.id === nodeId ? { ...n, groupId: previousGroupId } : n))
      )
      showToast({
        title: "移动节点失败",
        description: error instanceof Error ? error.message : "请稍后重试",
        variant: "destructive",
      })
    }
  }

  const handleAddGroupOpenChange = (open: boolean) => {
    setIsAddGroupOpen(open)
    if (!open) {
      setNewGroupName("")
    }
  }

  const handleAddGroup = async () => {
    const trimmedName = newGroupName.trim()
    if (!trimmedName || isAddingGroup) return

    setIsAddingGroup(true)
    try {
      const res = await fetch("/api/groups", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: trimmedName, type: "select" }),
      })

      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "创建分组失败"))
      }

      const group = await res.json()
      setGroups((prev) => [...prev, group])
      handleAddGroupOpenChange(false)
      showToast({ title: "创建成功", description: `分组 "${group.name}" 已创建`, variant: "success" })
    } catch (error) {
      console.error("创建分组失败:", error)
      showToast({
        title: "创建失败",
        description: error instanceof Error ? error.message : "创建分组失败",
        variant: "destructive",
      })
    } finally {
      setIsAddingGroup(false)
    }
  }

  const handleAddNodeOpenChange = (open: boolean) => {
    setIsAddNodeOpen(open)
    if (!open) {
      setNewNode(EMPTY_NODE_FORM)
      setShowAdvanced(false)
      setShowPreview(false)
      setYamlEditText("")
    }
  }

  const handleAddNode = async () => {
    if (isAddingNode) return

    let formData: { name: string; type: ProxyType; server: string; port: string; groupId: string }
    let config: Record<string, unknown>

    if (showPreview && yamlEditText.trim()) {
      const err = validateYamlText(yamlEditText)
      if (err) {
        showToast({ title: "YAML 格式错误", description: err, variant: "destructive" })
        return
      }
      const yamlNode = parseYamlToNode(yamlEditText)
      if (!yamlNode) {
        showToast({ title: "YAML 格式错误", variant: "destructive" })
        return
      }
      const resolvedType = isValidProxyType(yamlNode.type) ? yamlNode.type : newNode.type
      formData = {
        name: yamlNode.name,
        type: resolvedType,
        server: yamlNode.server,
        port: yamlNode.port,
        groupId: newNode.groupId,
      }
      config = yamlNode.config
    } else {
      formData = { ...newNode }
      config = buildConfigFromParams(newNode.params)
    }

    const isTailscale = formData.type === "tailscale"
    if (!formData.name.trim() || (!isTailscale && (!formData.server.trim() || !formData.port.trim()))) {
      showToast({ title: "请填写完整信息", variant: "destructive" })
      return
    }

    const trimmedPort = formData.port.trim()
    const port = /^\d+$/.test(trimmedPort) ? Number(trimmedPort) : NaN
    if (!isTailscale && (Number.isNaN(port) || port <= 0 || port > 65535)) {
      showToast({ title: "端口号无效", description: "请输入 1-65535 之间的端口号", variant: "destructive" })
      return
    }
    if (isTailscale && trimmedPort && (Number.isNaN(port) || port < 0 || port > 65535)) {
      showToast({ title: "端口号无效", description: "请输入 0-65535 之间的端口号", variant: "destructive" })
      return
    }

    setIsAddingNode(true)
    try {
      const res = await fetch("/api/nodes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: formData.name.trim(),
          type: formData.type,
          server: formData.server.trim(),
          port: Number.isNaN(port) ? 0 : port,
          groupId: formData.groupId || null,
          config,
        }),
      })

      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "创建失败"))
      }

      const node = await res.json()
      setNodes((prev) => [node, ...prev])
      handleAddNodeOpenChange(false)
      showToast({ title: "创建成功", description: `节点 "${node.name}" 已添加`, variant: "success" })
    } catch (error) {
      console.error("创建节点失败:", error)
      showToast({
        title: "创建失败",
        description: error instanceof Error ? error.message : "创建节点失败",
        variant: "destructive",
      })
    } finally {
      setIsAddingNode(false)
    }
  }

  const handleOpenEditNode = useCallback((node: ProxyNode) => {
    setEditingNode(node)
    const configForEdit = configObjectToParams(
      node.config as unknown as Record<string, unknown> | undefined
    )
    setEditNode({
      name: node.name,
      type: node.type as ProxyType,
      server: node.server,
      port: node.port > 0 ? String(node.port) : "",
      groupId: node.groupId || "",
      params: configForEdit,
    })
    setShowEditAdvanced(false)
    setShowEditPreview(false)
    setEditYamlEditText("")
    setIsEditNodeOpen(true)
  }, [])

  const handleEditNodeOpenChange = (open: boolean) => {
    setIsEditNodeOpen(open)
    if (!open) {
      setEditingNode(null)
      setEditNode(EMPTY_NODE_FORM)
      setShowEditAdvanced(false)
      setShowEditPreview(false)
      setEditYamlEditText("")
    }
  }

  const handleEditNode = async () => {
    if (!editingNode || isSavingEdit) {
      if (!editingNode) {
        showToast({ title: "请填写完整信息", variant: "destructive" })
      }
      return
    }

    let formData: { name: string; type: ProxyType; server: string; port: string; groupId: string }
    let cleanConfig: Record<string, unknown>

    // 预览展开：YAML 为唯一真相源；表单模式：仅由当前 editNode.params 生成配置，避免合并旧协议遗留字段
    if (showEditPreview && editYamlEditText.trim()) {
      const err = validateYamlText(editYamlEditText)
      if (err) {
        showToast({ title: "YAML 格式错误", description: err, variant: "destructive" })
        return
      }
      const yamlNode = parseYamlToNode(editYamlEditText)
      if (!yamlNode) {
        showToast({ title: "YAML 格式错误", variant: "destructive" })
        return
      }
      formData = {
        name: yamlNode.name,
        type: isValidProxyType(yamlNode.type) ? yamlNode.type : editNode.type,
        server: yamlNode.server,
        port: yamlNode.port,
        groupId: editNode.groupId,
      }
      cleanConfig = yamlNode.config
    } else {
      formData = { ...editNode }
      cleanConfig = buildConfigFromParams(editNode.params)
    }

    const isTailscale = formData.type === "tailscale"
    if (!formData.name.trim() || (!isTailscale && (!formData.server.trim() || !formData.port.trim()))) {
      showToast({ title: "请填写完整信息", variant: "destructive" })
      return
    }

    const trimmedPort = formData.port.trim()
    const port = /^\d+$/.test(trimmedPort) ? Number(trimmedPort) : NaN
    if (!isTailscale && (Number.isNaN(port) || port <= 0 || port > 65535)) {
      showToast({ title: "端口号无效", description: "请输入 1-65535 之间的端口号", variant: "destructive" })
      return
    }
    if (isTailscale && trimmedPort && (Number.isNaN(port) || port < 0 || port > 65535)) {
      showToast({ title: "端口号无效", description: "请输入 0-65535 之间的端口号", variant: "destructive" })
      return
    }

    const normalizedPort = Number.isNaN(port) ? 0 : port
    const trimmedName = formData.name.trim()
    const trimmedServer = formData.server.trim()
    const normalizedGroupId = formData.groupId || null

    setIsSavingEdit(true)
    try {
      const res = await fetch("/api/nodes", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: editingNode.id,
          name: trimmedName,
          type: formData.type,
          server: trimmedServer,
          port: normalizedPort,
          groupId: normalizedGroupId,
          config: cleanConfig,
        }),
      })

      if (!res.ok) {
        throw new Error(await readErrorMessage(res, "更新失败"))
      }

      const updatedNode = await res.json().catch(() => null)
      setNodes((prev) =>
        prev.map((n) =>
          n.id === editingNode.id
            ? updatedNode && typeof updatedNode.id === "string"
              ? updatedNode
              : {
                  ...n,
                  name: trimmedName,
                  type: formData.type,
                  server: trimmedServer,
                  port: normalizedPort,
                  config: cleanConfig,
                  groupId: normalizedGroupId,
                }
            : n
        )
      )

      handleEditNodeOpenChange(false)
      showToast({ title: "更新成功", description: `节点 "${trimmedName}" 已更新`, variant: "success" })
    } catch (error) {
      console.error("更新节点失败:", error)
      showToast({
        title: "更新失败",
        description: error instanceof Error ? error.message : "更新节点失败",
        variant: "destructive",
      })
    } finally {
      setIsSavingEdit(false)
    }
  }

  const handleSyncGroup = useCallback(
    async (groupId: string) => {
      const group = groups.find((g) => g.id === groupId)
      if (!group?.subscriptionId) return

      setSyncingGroupId(groupId)
      try {
        const res = await fetch("/api/subscriptions", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: group.subscriptionId, action: "sync" }),
        })
        if (!res.ok) {
          throw new Error(await readErrorMessage(res, "同步失败"))
        }

        const payload = (await res.json().catch(() => null)) as
          | { count?: number; configsUpdated?: number; configsFailed?: string[] }
          | null
        await fetchData()

        const failed = payload?.configsFailed ?? []
        showToast({
          title: "同步完成",
          description: [
            `${payload?.count ?? 0} 个节点`,
            payload?.configsUpdated ? `联动更新 ${payload.configsUpdated} 份配置` : "",
            failed.length > 0 ? `${failed.length} 份配置重生成失败` : "",
          ]
            .filter(Boolean)
            .join("，"),
          variant: failed.length > 0 ? "destructive" : "success",
        })
      } catch (error) {
        console.error("同步分组失败:", error)
        showToast({
          title: "同步失败",
          description: error instanceof Error ? error.message : "同步分组失败",
          variant: "destructive",
        })
      } finally {
        setSyncingGroupId(null)
      }
    },
    [groups, fetchData]
  )

  const handleDeleteGroup = useCallback(
    async (id: string) => {
      const confirmed = await confirm({
        title: "删除分组",
        description: "确定要删除这个分组吗？分组内的节点将移到节点池。",
        variant: "destructive",
      })
      if (!confirmed) return

      try {
        let res = await fetch(`/api/groups?id=${encodeURIComponent(id)}`, { method: "DELETE" })

        // 有配置整体引用了该分组：二次确认后强制删除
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
            title: "该分组仍被配置整体引用",
            description: `${payload?.error ?? "删除后这些挂载会失效"}${detail}`,
            confirmText: "仍然删除",
            cancelText: "取消",
            variant: "destructive",
          })
          if (!forced) return
          res = await fetch(`/api/groups?id=${encodeURIComponent(id)}&force=true`, {
            method: "DELETE",
          })
        }

        if (!res.ok) {
          throw new Error(await readErrorMessage(res, "删除分组失败"))
        }

        setGroups((prev) => prev.filter((g) => g.id !== id))
        // 同步把该分组节点本地 groupId 置为 null，使其立即回到节点池
        setNodes((prev) => prev.map((n) => (n.groupId === id ? { ...n, groupId: null } : n)))
        showToast({ title: "已删除", variant: "success" })
      } catch (error) {
        console.error("删除分组失败:", error)
        showToast({
          title: "删除失败",
          description: error instanceof Error ? error.message : "删除分组失败",
          variant: "destructive",
        })
      }
    },
    [confirm]
  )

  const handleBatchDeleteNodes = useCallback(
    async (idsToDelete: string[]) => {
      if (idsToDelete.length === 0) return

      const confirmed = await confirm({
        title: idsToDelete.length > 1 ? "批量删除节点" : "删除节点",
        description:
          idsToDelete.length > 1
            ? `确定要删除选中的 ${idsToDelete.length} 个节点吗？`
            : "确定要删除这个节点吗？",
        variant: "destructive",
      })
      if (!confirmed) return

      try {
        const res = await fetch(`/api/nodes?ids=${encodeURIComponent(idsToDelete.join(","))}`, {
          method: "DELETE",
        })
        if (!res.ok) {
          throw new Error(await readErrorMessage(res, "删除节点失败"))
        }

        const deleteSet = new Set(idsToDelete)
        setNodes((prev) => prev.filter((n) => !deleteSet.has(n.id)))
        setSelectedNodes((prev) => {
          const next = new Set(prev)
          idsToDelete.forEach((id) => next.delete(id))
          return next
        })
        if (lastSelectedIdRef.current && deleteSet.has(lastSelectedIdRef.current)) {
          lastSelectedIdRef.current = null
          setLastSelectedId(null)
        }
        showToast({
          title: "已删除",
          description:
            idsToDelete.length > 1 ? `成功删除 ${idsToDelete.length} 个节点` : undefined,
          variant: "success",
        })
      } catch (error) {
        console.error("批量删除节点失败:", error)
        showToast({
          title: "删除失败",
          description: error instanceof Error ? error.message : "删除节点失败",
          variant: "destructive",
        })
      }
    },
    [confirm]
  )

  const handleDeleteNode = useCallback(
    async (id: string) => {
      await handleBatchDeleteNodes([id])
    },
    [handleBatchDeleteNodes]
  )

  const handleSelectionChange = useCallback(
    (selected: Set<string>, nextLastSelected: string | null) => {
      lastSelectedIdRef.current = nextLastSelected
      setLastSelectedId(nextLastSelected)
      setSelectedNodes(selected)
    },
    []
  )

  const toggleSelectionMode = () => {
    setSelectionMode((prev) => !prev)
    setSelectedNodes(new Set())
    lastSelectedIdRef.current = null
    setLastSelectedId(null)
  }

  const handleTestNodes = useCallback(async (nodeIds: string[]) => {
    if (nodeIds.length === 0) return

    const uniqueIds = Array.from(new Set(nodeIds))
    const remainingIds = new Set(uniqueIds)

    const adjustTestingCounts = (ids: string[], delta: number) => {
      setTestingCounts((prev) => {
        const next = new Map(prev)
        for (const id of ids) {
          const updated = (next.get(id) || 0) + delta
          if (updated <= 0) next.delete(id)
          else next.set(id, updated)
        }
        return next
      })
    }

    adjustTestingCounts(uniqueIds, 1)

    let totalSuccess = 0
    let totalTested = 0

    try {
      for (let i = 0; i < uniqueIds.length; i += TEST_BATCH_SIZE) {
        const batchIds = uniqueIds.slice(i, i + TEST_BATCH_SIZE)
        try {
          const res = await fetch("/api/nodes/test", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              nodeIds: batchIds,
              options: { concurrency: 5, timeout: 3000 },
            }),
          })

          if (!res.ok) {
            throw new Error(await readErrorMessage(res, "测试失败"))
          }

          const data = await res.json()
          const results: Array<{ nodeId: string; connected: boolean; port: number }> = Array.isArray(data?.results)
            ? data.results
            : []

          setConnections((prev) => {
            const updated = { ...prev }
            for (const result of results) {
              if (result && typeof result.nodeId === "string") {
                updated[result.nodeId] = {
                  connected: Boolean(result.connected),
                  port: typeof result.port === "number" ? result.port : 0,
                }
              }
            }
            return updated
          })

          totalSuccess += results.filter((r) => r.connected).length
          totalTested += results.length
        } finally {
          batchIds.forEach((id) => remainingIds.delete(id))
          adjustTestingCounts(batchIds, -1)
        }
      }

      showToast({
        title: "测试完成",
        description: `${totalSuccess}/${totalTested} 个节点连通`,
        variant: totalTested > 0 && totalSuccess === totalTested ? "success" : "default",
      })
    } catch (error) {
      console.error("测试失败:", error)
      showToast({
        title: "测试失败",
        description: error instanceof Error ? error.message : "请稍后重试",
        variant: "destructive",
      })
    } finally {
      if (remainingIds.size > 0) {
        adjustTestingCounts(Array.from(remainingIds), -1)
      }
    }
  }, [])

  const updateParam = (key: string, value: string) => {
    setNewNode((prev) => ({
      ...prev,
      params: { ...prev.params, [key]: value },
    }))
  }

  const updateEditParam = (key: string, value: string) => {
    setEditNode((prev) => ({
      ...prev,
      params: { ...prev.params, [key]: value },
    }))
  }

  const advancedParams = NODE_TYPE_PARAMS[newNode.type] || []
  const editAdvancedParams = NODE_TYPE_PARAMS[editNode.type] || []

  if (loading) {
    return <PageLoading />
  }

  return (
    <DndContext onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel}>
      <PageHeader
        title="节点管理"
        description={selectionMode ? "选择节点进行批量操作" : "管理代理节点，拖拽节点到分组中"}
      >
        <div className="flex flex-wrap items-center gap-2">
          {selectionMode ? (
            <Button variant="outline" size="sm" onClick={toggleSelectionMode}>
              <Square />
              取消选择
            </Button>
          ) : (
            <>
              <Button size="sm" onClick={() => setIsAddNodeOpen(true)}>
                <Plus />
                添加节点
              </Button>
              <Button variant="outline" size="sm" onClick={() => setIsAddGroupOpen(true)}>
                <FolderPlus />
                新建分组
              </Button>
              {nodes.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => handleTestNodes(nodes.map((n) => n.id))}
                  disabled={testingNodes.size > 0}
                >
                  {testingNodes.size > 0 ? <Loader2 className="animate-spin" /> : <Wifi />}
                  测试连通
                </Button>
              )}
              {nodes.length > 0 && (
                <Button variant="ghost" size="sm" onClick={toggleSelectionMode}>
                  <CheckSquare />
                  选择
                </Button>
              )}
            </>
          )}
        </div>
      </PageHeader>

      <div className="space-y-3">
        <NodePool
          nodes={poolNodes}
          onDeleteNode={handleDeleteNode}
          onBatchDelete={handleBatchDeleteNodes}
          onEditNode={handleOpenEditNode}
          onTestNodes={handleTestNodes}
          connections={connections}
          testingNodes={testingNodes}
          selectionMode={selectionMode}
          selectedNodes={selectedNodes}
          lastSelectedId={lastSelectedId}
          onSelectionChange={handleSelectionChange}
        />

        <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
          {groups.map((group) => (
            <GroupCard
              key={group.id}
              group={group}
              nodes={nodesByGroup.get(group.id) || []}
              onDeleteGroup={handleDeleteGroup}
              onSyncGroup={handleSyncGroup}
              isSyncingGroup={syncingGroupId === group.id}
              onDeleteNode={handleDeleteNode}
              onBatchDelete={handleBatchDeleteNodes}
              onEditNode={handleOpenEditNode}
              onTestNodes={handleTestNodes}
              connections={connections}
              testingNodes={testingNodes}
              selectionMode={selectionMode}
              selectedNodes={selectedNodes}
              lastSelectedId={lastSelectedId}
              onSelectionChange={handleSelectionChange}
            />
          ))}
        </div>
      </div>

      <DragOverlay>
        {activeNode && <NodeCard node={activeNode} />}
      </DragOverlay>

      {/* 新建分组对话框 */}
      <Dialog open={isAddGroupOpen} onOpenChange={handleAddGroupOpenChange}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>新建分组</DialogTitle>
          </DialogHeader>
          <div className="py-1">
            <Input
              placeholder="分组名称"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  handleAddGroup()
                }
              }}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => handleAddGroupOpenChange(false)}>
              取消
            </Button>
            <Button onClick={handleAddGroup} disabled={isAddingGroup || !newGroupName.trim()}>
              {isAddingGroup ? "创建中…" : "创建"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 添加节点对话框 */}
      <Dialog open={isAddNodeOpen} onOpenChange={handleAddNodeOpenChange}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>添加节点</DialogTitle>
          </DialogHeader>

          <div className="grid gap-4 py-1">
            {/* 基本信息 */}
            <div className="space-y-2.5">
              <p className="text-label">基本信息</p>
              <div className="space-y-1.5">
                <Label htmlFor="node-name">节点名称</Label>
                <Input
                  id="node-name"
                  placeholder="例如: 日本东京节点"
                  value={newNode.name}
                  onChange={(e) => setNewNode((prev) => ({ ...prev, name: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className={cn("space-y-1.5", newNode.type === "tailscale" && "col-span-3")}>
                  <Label htmlFor="node-type">类型</Label>
                  <Select
                    value={newNode.type}
                    onValueChange={(value) => {
                      const nextType = value as ProxyType
                      setNewNode((prev) => ({
                        ...prev,
                        type: nextType,
                        params: nextType === prev.type ? prev.params : {},
                        ...(nextType === "tailscale" && prev.type !== "tailscale" ? { server: "", port: "" } : {}),
                      }))
                    }}
                  >
                    <SelectTrigger id="node-type">
                      <SelectValue placeholder="选择类型" />
                    </SelectTrigger>
                    <SelectContent>
                      {NODE_TYPES.map((type) => (
                        <SelectItem key={type.value} value={type.value}>
                          {type.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {newNode.type !== "tailscale" && (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="node-server">服务器</Label>
                      <Input
                        id="node-server"
                        placeholder="jp.example.com"
                        value={newNode.server}
                        onChange={(e) => setNewNode((prev) => ({ ...prev, server: e.target.value }))}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="node-port">端口</Label>
                      <Input
                        id="node-port"
                        placeholder="443"
                        value={newNode.port}
                        onChange={(e) => setNewNode((prev) => ({ ...prev, port: e.target.value }))}
                      />
                    </div>
                  </>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="node-group">分配到分组（可选）</Label>
                <Select
                  value={newNode.groupId || NO_GROUP_VALUE}
                  onValueChange={(value) =>
                    setNewNode((prev) => ({ ...prev, groupId: value === NO_GROUP_VALUE ? "" : value }))
                  }
                >
                  <SelectTrigger id="node-group">
                    <SelectValue placeholder="节点池（不分配）" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_GROUP_VALUE}>节点池（不分配）</SelectItem>
                    {groups.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 高级配置 */}
            <div className="border-t pt-3">
              <Button
                variant="ghost"
                className="h-8 w-full justify-between px-2 text-[13px]"
                onClick={() => setShowAdvanced(!showAdvanced)}
                aria-expanded={showAdvanced}
              >
                <span className="flex items-center gap-1.5">
                  <Code className="h-3.5 w-3.5" />
                  高级配置
                </span>
                {showAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </Button>

              {showAdvanced && (
                <div className="mt-2 space-y-2.5 rounded-md border bg-muted/30 p-3">
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    根据节点类型显示对应配置项，留空则不生成该字段
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    {advancedParams.map((param) => (
                      <div key={param.key} className="space-y-1">
                        <Label htmlFor={`param-${param.key}`} className="text-xs">
                          {param.label}
                        </Label>
                        <Input
                          id={`param-${param.key}`}
                          placeholder={param.placeholder || param.label}
                          value={newNode.params[param.key] || ""}
                          onChange={(e) => updateParam(param.key, e.target.value)}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 预览 */}
            <div className="border-t pt-3">
              <Button
                variant="ghost"
                className="h-8 w-full justify-between px-2 text-[13px]"
                onClick={() => {
                  if (!showPreview) setYamlEditText(yamlPreview)
                  setShowPreview(!showPreview)
                }}
                aria-expanded={showPreview}
              >
                <span className="flex items-center gap-1.5">
                  <Eye className="h-3.5 w-3.5" />
                  YAML 预览
                </span>
                {showPreview ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </Button>

              {showPreview && (
                <textarea
                  className="mt-2 w-full resize-none whitespace-pre rounded-md border bg-muted/40 p-3 font-mono text-[12px] leading-relaxed text-foreground outline-none transition-colors focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
                  rows={Math.max(6, yamlEditText.split("\n").length + 1)}
                  value={yamlEditText}
                  onFocus={() => {
                    yamlFocused.current = true
                  }}
                  onBlur={() => {
                    yamlFocused.current = false
                  }}
                  onChange={(e) => {
                    const text = e.target.value
                    setYamlEditText(text)
                    const parsed = parseYamlToForm(text)
                    if (parsed) {
                      setNewNode((prev) => ({
                        ...prev,
                        name: parsed.name ?? "",
                        type: isValidProxyType(parsed.type) ? parsed.type : prev.type,
                        server: parsed.server ?? "",
                        port: parsed.port ?? "",
                        params: parsed.params ?? {},
                      }))
                    }
                  }}
                  spellCheck={false}
                />
              )}
              {showPreview && yamlError && (
                <p className="mt-1.5 text-[11px] text-destructive">{yamlError}</p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => handleAddNodeOpenChange(false)}>
              取消
            </Button>
            <Button onClick={handleAddNode} disabled={isAddingNode || !!yamlError}>
              {isAddingNode ? "添加中…" : "添加节点"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 编辑节点对话框 */}
      <Dialog open={isEditNodeOpen} onOpenChange={handleEditNodeOpenChange}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>编辑节点</DialogTitle>
          </DialogHeader>

          <div className="grid gap-4 py-1">
            {/* 基本信息 */}
            <div className="space-y-2.5">
              <p className="text-label">基本信息</p>
              <div className="space-y-1.5">
                <Label htmlFor="edit-node-name">节点名称</Label>
                <Input
                  id="edit-node-name"
                  placeholder="例如: 日本东京节点"
                  value={editNode.name}
                  onChange={(e) => setEditNode((prev) => ({ ...prev, name: e.target.value }))}
                />
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className={cn("space-y-1.5", editNode.type === "tailscale" && "col-span-3")}>
                  <Label htmlFor="edit-node-type">类型</Label>
                  <Select
                    value={editNode.type}
                    onValueChange={(value) => {
                      const nextType = value as ProxyType
                      setEditNode((prev) => ({
                        ...prev,
                        type: nextType,
                        // 切换协议时清空原协议专有字段
                        params: nextType === prev.type ? prev.params : {},
                        ...(nextType === "tailscale" && prev.type !== "tailscale" ? { server: "", port: "" } : {}),
                      }))
                    }}
                  >
                    <SelectTrigger id="edit-node-type">
                      <SelectValue placeholder="选择类型" />
                    </SelectTrigger>
                    <SelectContent>
                      {NODE_TYPES.map((type) => (
                        <SelectItem key={type.value} value={type.value}>
                          {type.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {editNode.type !== "tailscale" && (
                  <>
                    <div className="space-y-1.5">
                      <Label htmlFor="edit-node-server">服务器</Label>
                      <Input
                        id="edit-node-server"
                        placeholder="jp.example.com"
                        value={editNode.server}
                        onChange={(e) => setEditNode((prev) => ({ ...prev, server: e.target.value }))}
                      />
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor="edit-node-port">端口</Label>
                      <Input
                        id="edit-node-port"
                        placeholder="443"
                        value={editNode.port}
                        onChange={(e) => setEditNode((prev) => ({ ...prev, port: e.target.value }))}
                      />
                    </div>
                  </>
                )}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="edit-node-group">分配到分组（可选）</Label>
                <Select
                  value={editNode.groupId || NO_GROUP_VALUE}
                  onValueChange={(value) =>
                    setEditNode((prev) => ({ ...prev, groupId: value === NO_GROUP_VALUE ? "" : value }))
                  }
                >
                  <SelectTrigger id="edit-node-group">
                    <SelectValue placeholder="节点池（不分配）" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_GROUP_VALUE}>节点池（不分配）</SelectItem>
                    {groups.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>

            {/* 高级配置 */}
            <div className="border-t pt-3">
              <Button
                variant="ghost"
                className="h-8 w-full justify-between px-2 text-[13px]"
                onClick={() => setShowEditAdvanced(!showEditAdvanced)}
                aria-expanded={showEditAdvanced}
              >
                <span className="flex items-center gap-1.5">
                  <Code className="h-3.5 w-3.5" />
                  高级配置
                </span>
                {showEditAdvanced ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </Button>

              {showEditAdvanced && (
                <div className="mt-2 space-y-2.5 rounded-md border bg-muted/30 p-3">
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    根据节点类型显示对应配置项，留空则不生成该字段
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    {editAdvancedParams.map((param) => (
                      <div key={param.key} className="space-y-1">
                        <Label htmlFor={`edit-param-${param.key}`} className="text-xs">
                          {param.label}
                        </Label>
                        <Input
                          id={`edit-param-${param.key}`}
                          placeholder={param.placeholder || param.label}
                          value={editNode.params[param.key] || ""}
                          onChange={(e) => updateEditParam(param.key, e.target.value)}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* 预览 */}
            <div className="border-t pt-3">
              <Button
                variant="ghost"
                className="h-8 w-full justify-between px-2 text-[13px]"
                onClick={() => {
                  if (!showEditPreview) setEditYamlEditText(editYamlPreview)
                  setShowEditPreview(!showEditPreview)
                }}
                aria-expanded={showEditPreview}
              >
                <span className="flex items-center gap-1.5">
                  <Eye className="h-3.5 w-3.5" />
                  YAML 预览
                </span>
                {showEditPreview ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
              </Button>

              {showEditPreview && (
                <textarea
                  className="mt-2 w-full resize-none whitespace-pre rounded-md border bg-muted/40 p-3 font-mono text-[12px] leading-relaxed text-foreground outline-none transition-colors focus:border-primary/60 focus:ring-2 focus:ring-ring/25"
                  rows={Math.max(6, editYamlEditText.split("\n").length + 1)}
                  value={editYamlEditText}
                  onFocus={() => {
                    editYamlFocused.current = true
                  }}
                  onBlur={() => {
                    editYamlFocused.current = false
                  }}
                  onChange={(e) => {
                    const text = e.target.value
                    setEditYamlEditText(text)
                    const parsed = parseYamlToForm(text)
                    if (parsed) {
                      setEditNode((prev) => ({
                        ...prev,
                        name: parsed.name ?? "",
                        type: isValidProxyType(parsed.type) ? parsed.type : prev.type,
                        server: parsed.server ?? "",
                        port: parsed.port ?? "",
                        params: parsed.params ?? {},
                      }))
                    }
                  }}
                  spellCheck={false}
                />
              )}
              {showEditPreview && editYamlError && (
                <p className="mt-1.5 text-[11px] text-destructive">{editYamlError}</p>
              )}
            </div>
          </div>

          <DialogFooter>
            <Button variant="outline" onClick={() => handleEditNodeOpenChange(false)}>
              取消
            </Button>
            <Button onClick={handleEditNode} disabled={isSavingEdit || !!editYamlError}>
              {isSavingEdit ? "保存中…" : "保存更改"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </DndContext>
  )
}
