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
import { Textarea } from "@/components/ui/textarea"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { TooltipProvider } from "@/components/ui/tooltip"
import { useConfirmDialog } from "@/components/ui/confirm-dialog"
import { showToast } from "@/components/ui/toast"
import { PageLoading } from "@/components/ui/states"
import {
  FolderPlus,
  Plus,
  ChevronDown,
  ChevronRight,
  Eye,
  Code,
  Wifi,
  CheckSquare,
  Square,
  SlidersHorizontal,
  StopCircle,
  ArrowUpDown,
  RefreshCw,
  Trash2,
  Upload,
} from "lucide-react"
import type { ProxyNode, Group, ProxyType, NodeTestMode, NodeTestResultInfo } from "@/lib/types"
import { cn } from "@/lib/utils"
import { retryDeleteWithReferenceGuard } from "@/lib/reference-guard"
import {
  DEFAULT_NODE_TEST_SETTINGS,
  extractNodeTestResult,
  loadNodeTestSettings,
  normalizeStreamTestResult,
  saveNodeTestSettings,
  sortNodesByTestResult,
  summarizeNodeTestResults,
  type NodeTestSettings,
} from "@/lib/node-test-utils"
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
  { value: "ssh", label: "SSH" },
  { value: "tuic", label: "TUIC" },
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
  ssh: [
    { key: "username", label: "用户名", placeholder: "root" },
    { key: "password", label: "密码", placeholder: "密码（可选）" },
    { key: "private-key", label: "私钥", placeholder: "-----BEGIN OPENSSH PRIVATE KEY-----" },
    { key: "private-key-passphrase", label: "私钥口令", placeholder: "口令（可选）" },
    { key: "host-key", label: "Host Key", placeholder: "可选" },
    { key: "host-key-algorithms", label: "Host Key 算法", placeholder: "ssh-ed25519" },
  ],
  tuic: [
    { key: "uuid", label: "UUID", placeholder: "UUID" },
    { key: "password", label: "密码", placeholder: "密码" },
    { key: "sni", label: "SNI", placeholder: "www.bing.com" },
    { key: "alpn", label: "ALPN", placeholder: "h3" },
    { key: "congestion-controller", label: "拥塞控制", placeholder: "bbr" },
    { key: "udp-relay-mode", label: "UDP 中继模式", placeholder: "native" },
    { key: "skip-cert-verify", label: "跳过证书验证", placeholder: "true/false" },
    { key: "disable-sni", label: "禁用 SNI", placeholder: "true/false" },
    { key: "reduce-rtt", label: "Reduce RTT", placeholder: "true/false" },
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
const TEST_BATCH_SIZE = 500
type TestStatusFilter = "all" | "connected" | "failed" | "unsupported" | "untested"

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
  const [testResults, setTestResults] = useState<Record<string, NodeTestResultInfo>>({})
  const [testingCounts, setTestingCounts] = useState<Map<string, number>>(new Map())
  const [testSettings, setTestSettings] = useState<NodeTestSettings>(DEFAULT_NODE_TEST_SETTINGS)
  const [statusFilter, setStatusFilter] = useState<TestStatusFilter>("all")
  const [sortByLatency, setSortByLatency] = useState(false)
  const [testProgress, setTestProgress] = useState<{ total: number; completed: number } | null>(null)
  const [selectionMode, setSelectionMode] = useState(false)
  const [selectedNodes, setSelectedNodes] = useState<Set<string>>(new Set())
  const [lastSelectedId, setLastSelectedId] = useState<string | null>(null)
  const [syncingGroupId, setSyncingGroupId] = useState<string | null>(null)
  const [isImportOpen, setIsImportOpen] = useState(false)
  const [importContent, setImportContent] = useState("")
  const [importGroupId, setImportGroupId] = useState("none")
  const [importNamePrefix, setImportNamePrefix] = useState("")
  const [importFilter, setImportFilter] = useState("")
  const [importExcludeFilter, setImportExcludeFilter] = useState("")
  const [importing, setImporting] = useState(false)
  const [importPreviewing, setImportPreviewing] = useState(false)
  const [importPreview, setImportPreview] = useState<
    { name: string; type: string; server: string; port: number }[] | null
  >(null)
  const lastSelectedIdRef = useRef<string | null>(null)
  const activeControllersRef = useRef<Set<AbortController>>(new Set())
  const userAbortedControllersRef = useRef<WeakSet<AbortController>>(new WeakSet())
  const { confirm } = useConfirmDialog()

  const testingNodes = useMemo(() => new Set(testingCounts.keys()), [testingCounts])

  useEffect(() => {
    setTestSettings(loadNodeTestSettings())
    const controllers = activeControllersRef.current
    return () => {
      controllers.forEach((c) => c.abort())
      controllers.clear()
    }
  }, [])

  const updateTestSettings = useCallback((patch: Partial<NodeTestSettings>) => {
    setTestSettings((prev) => {
      const next = { ...prev, ...patch }
      saveNodeTestSettings(next)
      return next
    })
  }, [])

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

  const overallSummary = useMemo(
    () => summarizeNodeTestResults(nodes, testResults),
    [nodes, testResults]
  )

  const hasAnyResults =
    overallSummary.connected > 0 || overallSummary.failed > 0 || overallSummary.unsupported > 0

  const failedNodeIds = useMemo(
    () => nodes.filter((n) => testResults[n.id]?.status === "failed").map((n) => n.id),
    [nodes, testResults]
  )

  const transformNodes = useCallback(
    (list: ProxyNode[]) => {
      const filtered =
        statusFilter === "all"
          ? list
          : list.filter((n) => {
              const res = testResults[n.id]
              if (statusFilter === "untested") return !res
              return res?.status === statusFilter
            })
      return sortByLatency ? sortNodesByTestResult(filtered, testResults) : filtered
    },
    [statusFilter, sortByLatency, testResults]
  )

  const visiblePoolNodes = useMemo(() => transformNodes(poolNodes), [poolNodes, transformNodes])

  const visibleNodesByGroup = useMemo(() => {
    const map = new Map<string, ProxyNode[]>()
    for (const group of groups) {
      map.set(group.id, transformNodes(nodesByGroup.get(group.id) || []))
    }
    return map
  }, [groups, nodesByGroup, transformNodes])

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
      const hydratedResults: Record<string, NodeTestResultInfo> = {}
      for (const node of nodesData as ProxyNode[]) {
        const extracted = extractNodeTestResult(node)
        if (extracted) {
          hydratedResults[node.id] = extracted
        }
      }
      setTestResults(hydratedResults)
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

  const buildImportPayload = (preview: boolean) => ({
    content: importContent,
    preview,
    groupId: importGroupId === "none" ? undefined : importGroupId,
    namePrefix: importNamePrefix,
    filter: importFilter,
    excludeFilter: importExcludeFilter,
  })

  const handlePreviewImport = async () => {
    if (importPreviewing) return
    if (!importContent.trim()) {
      showToast({ title: "请先粘贴节点内容", variant: "destructive" })
      return
    }
    setImportPreviewing(true)
    try {
      const res = await fetch("/api/nodes/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildImportPayload(true)),
      })
      if (!res.ok) throw new Error(await readErrorMessage(res, "解析失败"))
      const data = (await res.json()) as {
        total: number
        nodes: { name: string; type: string; server: string; port: number }[]
      }
      setImportPreview(data.nodes)
      showToast({ title: "解析完成", description: `共识别 ${data.total} 个节点`, variant: "success" })
    } catch (error) {
      setImportPreview(null)
      showToast({
        title: "解析失败",
        description: error instanceof Error ? error.message : "解析失败",
        variant: "destructive",
      })
    } finally {
      setImportPreviewing(false)
    }
  }

  const handleImportNodes = async () => {
    if (importing) return
    if (!importContent.trim()) {
      showToast({ title: "请先粘贴节点内容", variant: "destructive" })
      return
    }
    setImporting(true)
    try {
      const res = await fetch("/api/nodes/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildImportPayload(false)),
      })
      if (!res.ok) throw new Error(await readErrorMessage(res, "导入失败"))
      const data = (await res.json()) as { created: number }
      showToast({
        title: "导入成功",
        description: `已导入 ${data.created} 个节点`,
        variant: "success",
      })
      setIsImportOpen(false)
      setImportContent("")
      setImportGroupId("none")
      setImportNamePrefix("")
      setImportFilter("")
      setImportExcludeFilter("")
      setImportPreview(null)
      await fetchData()
    } catch (error) {
      showToast({
        title: "导入失败",
        description: error instanceof Error ? error.message : "导入失败",
        variant: "destructive",
      })
    } finally {
      setImporting(false)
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
      setTestResults((prev) => {
        const next = { ...prev }
        if (updatedNode && typeof updatedNode.id === "string") {
          const extracted = extractNodeTestResult(updatedNode as ProxyNode)
          if (extracted) next[updatedNode.id] = extracted
          else delete next[updatedNode.id]
        } else {
          delete next[editingNode.id]
        }
        return next
      })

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
        const initial = await fetch(`/api/groups?id=${encodeURIComponent(id)}`, { method: "DELETE" })
        const res = await retryDeleteWithReferenceGuard({
          response: initial,
          forceUrl: `/api/groups?id=${encodeURIComponent(id)}&force=true`,
          confirm,
          title: "该分组仍被配置整组引用",
        })
        if (!res) return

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
        setTestResults((prev) => {
          const next = { ...prev }
          idsToDelete.forEach((id) => delete next[id])
          return next
        })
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

  const handleStopTest = useCallback(() => {
    activeControllersRef.current.forEach((controller) => {
      userAbortedControllersRef.current.add(controller)
      controller.abort()
    })
  }, [])

  const handleTestNodes = useCallback(
    async (nodeIds: string[]) => {
      if (nodeIds.length === 0) return

      const uniqueIds = Array.from(new Set(nodeIds))
      const remainingIds = new Set(uniqueIds)
      const controller = new AbortController()
      activeControllersRef.current.add(controller)

      const adjustTestingCounts = (ids: string[], delta: number) => {
        if (ids.length === 0) return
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
      setTestProgress((prev) => ({
        total: (prev?.total ?? 0) + uniqueIds.length,
        completed: prev?.completed ?? 0,
      }))

      let totalSuccess = 0
      let totalFailed = 0
      let totalUnsupported = 0
      let totalCompleted = 0
      let lastSingleError: string | null = null

      try {
        for (let i = 0; i < uniqueIds.length; i += TEST_BATCH_SIZE) {
          if (controller.signal.aborted) break
          const batchIds = uniqueIds.slice(i, i + TEST_BATCH_SIZE)

          try {
            const res = await fetch("/api/nodes/test", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              signal: controller.signal,
              body: JSON.stringify({
                nodeIds: batchIds,
                options: {
                  concurrency: testSettings.concurrency,
                  timeout: testSettings.timeout,
                  mode: testSettings.mode,
                  stream: true,
                  persist: true,
                },
              }),
            })

            if (!res.ok) {
              throw new Error(await readErrorMessage(res, "测试失败"))
            }

            const contentType = res.headers.get("content-type") || ""
            if (contentType.includes("application/x-ndjson") && res.body) {
              const reader = res.body.getReader()
              const decoder = new TextDecoder()
              let buffer = ""

              const processEventLine = (line: string) => {
                const trimmed = line.trim()
                if (!trimmed) return
                let event: Record<string, unknown>
                try {
                  event = JSON.parse(trimmed) as Record<string, unknown>
                } catch {
                  return
                }
                if (event.type === "result") {
                  const normalized = normalizeStreamTestResult(event.result)
                  if (!normalized) return
                  const { nodeId, info } = normalized
                  if (info.error === "测试已取消") return

                  if (remainingIds.has(nodeId)) {
                    remainingIds.delete(nodeId)
                    adjustTestingCounts([nodeId], -1)
                  }
                  setTestResults((prev) => ({ ...prev, [nodeId]: info }))
                  setTestProgress((prev) =>
                    prev
                      ? { ...prev, completed: Math.min(prev.total, prev.completed + 1) }
                      : null
                  )
                  if (info.status === "connected") totalSuccess += 1
                  else if (info.status === "unsupported") totalUnsupported += 1
                  else totalFailed += 1
                  if (info.status !== "connected" && info.error) {
                    lastSingleError = info.error
                  }
                  totalCompleted += 1
                } else if (event.type === "error" && typeof event.error === "string") {
                  throw new Error(event.error)
                }
              }

              while (true) {
                const { done, value } = await reader.read()
                if (done) break
                buffer += decoder.decode(value, { stream: true })
                const lines = buffer.split("\n")
                buffer = lines.pop() ?? ""
                for (const line of lines) {
                  processEventLine(line)
                }
              }
              buffer += decoder.decode()
              if (buffer.trim()) {
                processEventLine(buffer)
              }
            } else {
              const data = await res.json()
              const rawResults: unknown[] = Array.isArray(data?.results) ? data.results : []
              const updates: Record<string, NodeTestResultInfo> = {}
              for (const raw of rawResults) {
                const normalized = normalizeStreamTestResult(raw)
                if (!normalized || normalized.info.error === "测试已取消") continue
                updates[normalized.nodeId] = normalized.info
                if (normalized.info.status === "connected") totalSuccess += 1
                else if (normalized.info.status === "unsupported") totalUnsupported += 1
                else totalFailed += 1
                if (normalized.info.status !== "connected" && normalized.info.error) {
                  lastSingleError = normalized.info.error
                }
                totalCompleted += 1
              }
              setTestResults((prev) => ({ ...prev, ...updates }))
            }
          } finally {
            const finishedInBatch = batchIds.filter((id) => remainingIds.has(id))
            finishedInBatch.forEach((id) => remainingIds.delete(id))
            adjustTestingCounts(finishedInBatch, -1)
          }
        }

        if (userAbortedControllersRef.current.has(controller)) {
          showToast({
            title: "已停止测试",
            description: `已完成 ${totalCompleted} 个节点，其中 ${totalSuccess} 个正常`,
          })
          return
        }

        if (uniqueIds.length === 1 && totalCompleted === 1) {
          const onlyNode = nodes.find((n) => n.id === uniqueIds[0])
          const label = onlyNode?.name || "节点"
          if (totalSuccess === 1) {
            showToast({ title: "测试通过", description: `${label} 连通正常`, variant: "success" })
          } else if (totalUnsupported === 1) {
            showToast({
              title: "暂不支持直连测试",
              description: lastSingleError || label,
            })
          } else {
            showToast({
              title: "连接失败",
              description: lastSingleError ? `${label}：${lastSingleError}` : label,
              variant: "destructive",
            })
          }
          return
        }

        const summaryParts = [`正常 ${totalSuccess}`]
        if (totalFailed > 0) summaryParts.push(`失败 ${totalFailed}`)
        if (totalUnsupported > 0) summaryParts.push(`不支持 ${totalUnsupported}`)

        showToast({
          title: "测试完成",
          description:
            totalFailed === 0 && totalUnsupported === 0
              ? `${totalSuccess}/${totalCompleted} 个节点连通`
              : `${summaryParts.join(" · ")}（共 ${totalCompleted} 个）`,
          variant: totalCompleted > 0 && totalSuccess === totalCompleted ? "success" : "default",
        })
      } catch (error) {
        if (userAbortedControllersRef.current.has(controller) || controller.signal.aborted) {
          showToast({
            title: "已停止测试",
            description: `已完成 ${totalCompleted} 个节点，其中 ${totalSuccess} 个正常`,
          })
          return
        }
        console.error("测试失败:", error)
        showToast({
          title: "测试失败",
          description: error instanceof Error ? error.message : "请稍后重试",
          variant: "destructive",
        })
      } finally {
        activeControllersRef.current.delete(controller)
        if (remainingIds.size > 0) {
          adjustTestingCounts(Array.from(remainingIds), -1)
        }
        if (activeControllersRef.current.size === 0) {
          setTestProgress(null)
        }
      }
    },
    [nodes, testSettings]
  )

  const handleSelectFailedNodes = useCallback(() => {
    if (failedNodeIds.length === 0) return
    setSelectionMode(true)
    setSelectedNodes(new Set(failedNodeIds))
    lastSelectedIdRef.current = null
    setLastSelectedId(null)
    if (statusFilter !== "all" && statusFilter !== "failed") {
      setStatusFilter("all")
    }
    showToast({
      title: `已选中 ${failedNodeIds.length} 个失败节点`,
      description: "核对后可点击「删除所选」或「测试所选」",
    })
  }, [failedNodeIds, statusFilter])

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
  const isTestingAny = testingNodes.size > 0
  const progressPercent =
    testProgress && testProgress.total > 0
      ? Math.min(100, Math.round((testProgress.completed / testProgress.total) * 100))
      : 0

  const statusFilterOptions: { key: TestStatusFilter; label: string; count: number }[] = [
    { key: "all", label: "全部", count: overallSummary.total },
    { key: "connected", label: "正常", count: overallSummary.connected },
    { key: "failed", label: "失败", count: overallSummary.failed },
    ...(overallSummary.unsupported > 0 || statusFilter === "unsupported"
      ? [{ key: "unsupported" as const, label: "不支持", count: overallSummary.unsupported }]
      : []),
    ...(overallSummary.untested > 0 || statusFilter === "untested"
      ? [{ key: "untested" as const, label: "未测", count: overallSummary.untested }]
      : []),
  ]

  if (loading) {
    return <PageLoading />
  }

  return (
    <TooltipProvider delayDuration={200}>
      <DndContext onDragStart={handleDragStart} onDragEnd={handleDragEnd} onDragCancel={handleDragCancel}>
        <PageHeader
          title="节点管理"
          description={selectionMode ? "选择节点进行批量操作" : "管理代理节点，拖拽节点到分组中"}
        >
          <div className="flex flex-wrap items-center gap-2">
            {selectionMode ? (
              <>
                {selectedNodes.size > 0 && (
                  <>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => handleTestNodes(Array.from(selectedNodes))}
                      disabled={isTestingAny}
                    >
                      <Wifi />
                      测试所选 ({selectedNodes.size})
                    </Button>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => handleBatchDeleteNodes(Array.from(selectedNodes))}
                    >
                      <Trash2 />
                      删除所选 ({selectedNodes.size})
                    </Button>
                  </>
                )}
                <Button variant="outline" size="sm" onClick={toggleSelectionMode}>
                  <Square />
                  取消选择
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" onClick={() => setIsAddNodeOpen(true)}>
                  <Plus />
                  添加节点
                </Button>
                <Button variant="outline" size="sm" onClick={() => setIsImportOpen(true)}>
                  <Upload />
                  批量导入
                </Button>
                <Button variant="outline" size="sm" onClick={() => setIsAddGroupOpen(true)}>
                  <FolderPlus />
                  新建分组
                </Button>
                {nodes.length > 0 && (
                  <div className="flex items-center gap-1">
                    {isTestingAny ? (
                      <Button variant="outline" size="sm" onClick={handleStopTest}>
                        <StopCircle className="text-destructive" />
                        停止测试
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => handleTestNodes(nodes.map((n) => n.id))}
                      >
                        <Wifi />
                        测试连通
                      </Button>
                    )}

                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button
                          variant="outline"
                          size="icon"
                          className="h-8 w-8"
                          aria-label="测试设置"
                          title="测试设置"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-52">
                        <DropdownMenuLabel>探测方式</DropdownMenuLabel>
                        <DropdownMenuRadioGroup
                          value={testSettings.mode}
                          onValueChange={(value) =>
                            updateTestSettings({ mode: value as NodeTestMode })
                          }
                        >
                          <DropdownMenuRadioItem value="smart">
                            智能探测 (TCP/TLS/QUIC)
                          </DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="tcp">仅 TCP 握手</DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel>超时时间</DropdownMenuLabel>
                        <DropdownMenuRadioGroup
                          value={String(testSettings.timeout)}
                          onValueChange={(value) =>
                            updateTestSettings({ timeout: Number(value) })
                          }
                        >
                          <DropdownMenuRadioItem value="2000">2 秒</DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="3000">3 秒（默认）</DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="5000">5 秒</DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="8000">8 秒</DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuLabel>并发数</DropdownMenuLabel>
                        <DropdownMenuRadioGroup
                          value={String(testSettings.concurrency)}
                          onValueChange={(value) =>
                            updateTestSettings({ concurrency: Number(value) })
                          }
                        >
                          <DropdownMenuRadioItem value="5">5 并发</DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="10">10 并发（默认）</DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="15">15 并发</DropdownMenuRadioItem>
                          <DropdownMenuRadioItem value="20">20 并发</DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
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
          {nodes.length > 0 && (isTestingAny || hasAnyResults) && (
            <div className="space-y-2 rounded-lg border bg-card px-3.5 py-2.5">
              {testProgress && (
                <div className="space-y-1.5">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
                    <span className="font-mono tabular-nums text-foreground">
                      测试中 {testProgress.completed}/{testProgress.total} ({progressPercent}%)
                    </span>
                    <button
                      type="button"
                      onClick={handleStopTest}
                      className="text-[12px] font-medium text-destructive hover:underline"
                    >
                      停止
                    </button>
                  </div>
                  <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full bg-primary transition-all duration-200"
                      style={{ width: `${progressPercent}%` }}
                    />
                  </div>
                </div>
              )}

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  {statusFilterOptions.map((item) => {
                    const active = statusFilter === item.key
                    return (
                      <button
                        key={item.key}
                        type="button"
                        onClick={() => setStatusFilter(item.key)}
                        className={cn(
                          "inline-flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[12px] font-medium transition-colors",
                          active
                            ? "bg-primary text-primary-foreground"
                            : "bg-muted/60 text-muted-foreground hover:bg-accent hover:text-foreground"
                        )}
                      >
                        <span>{item.label}</span>
                        <span
                          className={cn(
                            "font-mono text-[11px] tabular-nums",
                            active ? "text-primary-foreground/85" : "text-muted-foreground"
                          )}
                        >
                          {item.count}
                        </span>
                      </button>
                    )
                  })}
                </div>

                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setSortByLatency((prev) => !prev)}
                    className={cn(
                      "inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[12px] font-medium transition-colors",
                      sortByLatency
                        ? "border-primary/40 bg-primary/10 text-primary"
                        : "border-input text-foreground hover:border-foreground/20 hover:bg-accent"
                    )}
                  >
                    <ArrowUpDown className="h-3.5 w-3.5" />
                    {sortByLatency ? "延迟优先" : "默认顺序"}
                  </button>

                  {failedNodeIds.length > 0 && !isTestingAny && (
                    <>
                      <button
                        type="button"
                        onClick={() => handleTestNodes(failedNodeIds)}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-input px-2 text-[12px] font-medium text-foreground transition-colors hover:border-foreground/20 hover:bg-accent"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        重测失败 ({failedNodeIds.length})
                      </button>
                      <button
                        type="button"
                        onClick={handleSelectFailedNodes}
                        className="inline-flex h-7 items-center gap-1 rounded-md border border-destructive/30 bg-destructive/5 px-2 text-[12px] font-medium text-destructive transition-colors hover:bg-destructive/10"
                      >
                        <CheckSquare className="h-3.5 w-3.5" />
                        选中失效 ({failedNodeIds.length})
                      </button>
                    </>
                  )}
                </div>
              </div>
            </div>
          )}

          <NodePool
            nodes={visiblePoolNodes}
            totalCount={poolNodes.length}
            onDeleteNode={handleDeleteNode}
            onBatchDelete={handleBatchDeleteNodes}
            onBatchTest={handleTestNodes}
            onEditNode={handleOpenEditNode}
            onTestNodes={handleTestNodes}
            testResults={testResults}
            testingNodes={testingNodes}
            selectionMode={selectionMode}
            selectedNodes={selectedNodes}
            lastSelectedId={lastSelectedId}
            onSelectionChange={handleSelectionChange}
          />

          <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
            {groups.map((group) => {
              const rawGroupNodes = nodesByGroup.get(group.id) || []
              const visibleGroupNodes = visibleNodesByGroup.get(group.id) || []
              return (
                <GroupCard
                  key={group.id}
                  group={group}
                  nodes={visibleGroupNodes}
                  totalCount={rawGroupNodes.length}
                  onDeleteGroup={handleDeleteGroup}
                  onSyncGroup={handleSyncGroup}
                  isSyncingGroup={syncingGroupId === group.id}
                  onDeleteNode={handleDeleteNode}
                  onBatchDelete={handleBatchDeleteNodes}
                  onBatchTest={handleTestNodes}
                  onEditNode={handleOpenEditNode}
                  onTestNodes={handleTestNodes}
                  testResults={testResults}
                  testingNodes={testingNodes}
                  selectionMode={selectionMode}
                  selectedNodes={selectedNodes}
                  lastSelectedId={lastSelectedId}
                  onSelectionChange={handleSelectionChange}
                />
              )
            })}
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
        <DialogContent className="max-w-2xl">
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
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className={cn("space-y-1.5", newNode.type === "tailscale" && "col-span-full")}>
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

      {/* 批量导入对话框 */}
      <Dialog
        open={isImportOpen}
        onOpenChange={(open) => {
          setIsImportOpen(open)
          if (!open) setImportPreview(null)
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>批量导入节点</DialogTitle>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label className="text-[12px]">节点内容</Label>
              <Textarea
                className="min-h-[160px] font-mono text-[12px]"
                placeholder={"proxies:\n  - name: 香港 01\n    type: ss\n    server: 1.2.3.4\n    port: 8388\n    cipher: aes-256-gcm\n    password: xxx"}
                value={importContent}
                onChange={(e) => {
                  setImportContent(e.target.value)
                  setImportPreview(null)
                }}
              />
              <p className="text-[11px] text-muted-foreground">
                支持 Clash YAML 的 proxies 列表或整份订阅配置，服务端解析后逐个入库
              </p>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-[12px]">目标分组</Label>
                <Select value={importGroupId} onValueChange={setImportGroupId}>
                  <SelectTrigger className="h-8 text-[12px]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">不指定分组</SelectItem>
                    {groups.map((group) => (
                      <SelectItem key={group.id} value={group.id}>
                        {group.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">名称前缀（可选）</Label>
                <Input
                  className="h-8 text-[12px]"
                  placeholder="如：机场A-"
                  value={importNamePrefix}
                  onChange={(e) => setImportNamePrefix(e.target.value)}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label className="text-[12px]">节点名过滤（正则，可选）</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  placeholder="如：香港|HK"
                  value={importFilter}
                  onChange={(e) => setImportFilter(e.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label className="text-[12px]">排除过滤（正则，可选）</Label>
                <Input
                  className="h-8 font-mono text-[12px]"
                  placeholder="如：过期|官网"
                  value={importExcludeFilter}
                  onChange={(e) => setImportExcludeFilter(e.target.value)}
                />
              </div>
            </div>

            {importPreview && (
              <div className="space-y-1.5">
                <Label className="text-[12px]">预览（{importPreview.length} 个）</Label>
                <div className="max-h-48 overflow-auto rounded-md border bg-muted/20 p-2">
                  {importPreview.length === 0 ? (
                    <p className="px-1 py-2 text-[12px] text-muted-foreground">
                      没有可导入的节点
                    </p>
                  ) : (
                    importPreview.map((item, index) => (
                      <div
                        key={`${item.name}-${index}`}
                        className="flex items-center gap-2 px-1 py-0.5 font-mono text-[11px] tabular-nums"
                      >
                        <span className="min-w-0 flex-1 truncate text-foreground">
                          {item.name}
                        </span>
                        <span className="shrink-0 text-muted-foreground">{item.type}</span>
                        <span className="shrink-0 text-muted-foreground">
                          {item.server}:{item.port}
                        </span>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => {
                setIsImportOpen(false)
                setImportPreview(null)
              }}
            >
              取消
            </Button>
            <Button variant="outline" onClick={handlePreviewImport} disabled={importPreviewing}>
              {importPreviewing ? "解析中…" : "解析预览"}
            </Button>
            <Button
              onClick={handleImportNodes}
              disabled={importing || !importPreview || importPreview.length === 0}
            >
              {importing ? "导入中…" : importPreview ? `导入 ${importPreview.length} 个` : "导入"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 编辑节点对话框 */}
      <Dialog open={isEditNodeOpen} onOpenChange={handleEditNodeOpenChange}>
        <DialogContent className="max-w-2xl">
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
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                <div className={cn("space-y-1.5", editNode.type === "tailscale" && "col-span-full")}>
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
    </TooltipProvider>
  )
}
