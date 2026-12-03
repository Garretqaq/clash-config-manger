"use client"

import { useMemo, useCallback } from "react"
import { Plus } from "lucide-react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import type { ProxyGroupMeta } from "@/lib/clash-proxy-providers"
import type { RuleItem } from "@/lib/clash-rules"
import {
  parseProxyGroupsYaml,
  serializeProxyGroupsYaml,
} from "@/lib/clash-proxy-groups-yaml"
import type { NodeMappingValue, ProxyNode, Subscription } from "@/lib/types"
import { DraggableGroupCard } from "./shared-components"
import { separateNestedGroupsAndNodes } from "./shared-utils"
import {
  EditorModeToggle,
  SectionYamlEditor,
  useSectionYamlSync,
} from "./yaml-section"

interface ParsedGroupsPayload {
  nodeMapping: Record<string, NodeMappingValue[]>
  groupMeta: Record<string, ProxyGroupMeta>
}

export function ProxyGroupsEditor({
  nodeMapping,
  groupMeta,
  nodes,
  subscriptions,
  rules,
  resetEpoch = 0,
  onApplyParsed,
  onAddGroup,
  onRemoveNode,
  onRemoveGroup,
  onRemoveNestedGroup,
  onRemoveSubscriptionProvider,
  onRemoveMountedGroup,
  onEditGroupMeta,
  onYamlErrorChange,
}: {
  nodeMapping: Record<string, NodeMappingValue[]>
  groupMeta: Record<string, ProxyGroupMeta>
  nodes: ProxyNode[]
  subscriptions: Subscription[]
  rules?: RuleItem[]
  resetEpoch?: number
  onApplyParsed: (
    nextNodeMapping: Record<string, NodeMappingValue[]>,
    nextGroupMeta: Record<string, ProxyGroupMeta>
  ) => void
  onAddGroup: () => void
  onRemoveNode: (groupName: string, nodeId: string) => void
  onRemoveGroup: (groupName: string) => void
  onRemoveNestedGroup: (groupName: string, nestedGroupName: string) => void
  onRemoveSubscriptionProvider: (
    groupName: string,
    subscriptionId: string,
    subscriptionName: string
  ) => void
  onRemoveMountedGroup: (
    groupName: string,
    nodeGroupId: string,
    nodeGroupName: string
  ) => void
  onEditGroupMeta: (groupName: string) => void
  onYamlErrorChange?: (error: string | null) => void
}) {
  const externalText = useMemo(
    () => serializeProxyGroupsYaml(nodeMapping, groupMeta, subscriptions),
    [nodeMapping, groupMeta, subscriptions]
  )

  const serializePayload = useCallback(
    (payload: ParsedGroupsPayload) =>
      serializeProxyGroupsYaml(payload.nodeMapping, payload.groupMeta, subscriptions),
    [subscriptions]
  )

  const parsePayload = useCallback(
    (text: string) => {
      const result = parseProxyGroupsYaml(text, {
        nodes,
        subscriptions,
        prevNodeMapping: nodeMapping,
        prevGroupMeta: groupMeta,
        rules,
      })
      if (!result.ok) {
        return { ok: false as const, error: result.error }
      }
      return {
        ok: true as const,
        value: {
          nodeMapping: result.nodeMapping,
          groupMeta: result.groupMeta,
        },
        warnings: result.warnings,
      }
    },
    [nodes, subscriptions, nodeMapping, groupMeta, rules]
  )

  const applyPayload = useCallback(
    (payload: ParsedGroupsPayload) => {
      onApplyParsed(payload.nodeMapping, payload.groupMeta)
    },
    [onApplyParsed]
  )

  const yamlSync = useSectionYamlSync<ParsedGroupsPayload>({
    externalText,
    resetEpoch,
    serialize: serializePayload,
    parse: parsePayload,
    onApply: applyPayload,
    onYamlErrorChange,
  })

  const groupNames = Object.keys(nodeMapping)

  return (
    <Card>
      <CardHeader className="flex-row items-center gap-2 space-y-0 border-b pb-3">
        <CardTitle className="text-[13px]">分组配置</CardTitle>
        <Badge variant="mono">{groupNames.length}</Badge>
        <div className="ml-auto">
          <EditorModeToggle
            mode={yamlSync.mode}
            onChange={yamlSync.handleModeChange}
            hasError={Boolean(yamlSync.displayError)}
          />
        </div>
      </CardHeader>
      <CardContent className="pt-3">
        {yamlSync.mode === "yaml" ? (
          <SectionYamlEditor
            value={yamlSync.displayText}
            onChange={yamlSync.handleYamlChange}
            error={yamlSync.displayError}
            warnings={yamlSync.displayWarnings}
            onFormat={yamlSync.handleFormat}
            onReset={yamlSync.handleReset}
            canFormat={!yamlSync.displayError && yamlSync.hasDraftDiff}
            canReset={Boolean(yamlSync.displayError) || yamlSync.hasDraftDiff}
            hint="编辑 proxy-groups 列表；proxies 引用节点池中的节点名、其他分组名或内置策略，use 引用已启用的订阅名"
            placeholder={"- name: Proxy\n  type: select\n  proxies:\n    - Auto"}
            minRows={10}
          />
        ) : (
          <>
            <div className="grid gap-3 md:grid-cols-2 2xl:grid-cols-3">
              {groupNames.map((groupName) => {
                const items = nodeMapping[groupName] || []
                const {
                  nestedGroups,
                  subscriptionProviders,
                  mountedGroups,
                  nodes: groupNodes,
                } = separateNestedGroupsAndNodes(items, nodeMapping)

                return (
                  <DraggableGroupCard
                    key={groupName}
                    groupName={groupName}
                    groupMeta={groupMeta[groupName]}
                    nodes={groupNodes}
                    nestedGroups={nestedGroups}
                    subscriptionProviders={subscriptionProviders}
                    mountedGroups={mountedGroups}
                    onRemoveNode={(nodeId) => onRemoveNode(groupName, nodeId)}
                    onRemoveGroup={() => onRemoveGroup(groupName)}
                    onRemoveNestedGroup={(nestedGroupName) =>
                      onRemoveNestedGroup(groupName, nestedGroupName)
                    }
                    onRemoveSubscriptionProvider={(subscriptionId, subscriptionName) =>
                      onRemoveSubscriptionProvider(groupName, subscriptionId, subscriptionName)
                    }
                    onRemoveMountedGroup={(nodeGroupId, nodeGroupName) =>
                      onRemoveMountedGroup(groupName, nodeGroupId, nodeGroupName)
                    }
                    onEditGroupMeta={() => onEditGroupMeta(groupName)}
                  />
                )
              })}
            </div>
            <Button
              variant="outline"
              size="sm"
              className="mt-3 w-full"
              onClick={onAddGroup}
            >
              <Plus />
              添加分组
            </Button>
          </>
        )}
      </CardContent>
    </Card>
  )
}
