import yaml from 'js-yaml'
import type { ClashConfig, ClashProxyConfig, ClashProxyGroup } from './types'
import {
  DEFAULT_HEALTH_CHECK_INTERVAL,
  DEFAULT_HEALTH_CHECK_URL,
  KNOWN_PROXY_GROUP_KEYS,
  type ProxyGroupMeta,
} from './clash-proxy-providers'
import { MANAGED_SECTION_KEYS } from './clash-general'

interface GenerateOptions {
  template: string
  proxies: ClashProxyConfig[]
  nodeMapping: Record<string, string[]> // groupName -> (nodeNames | groupNames)
  useMapping?: Record<string, string[]> // groupName -> proxy-provider keys
  proxyProviders?: Record<string, object> // 覆盖模板 proxy-providers；空对象清除已有段
  groupMeta?: Record<string, ProxyGroupMeta> // 覆盖策略组 type / 测速 / 筛选参数
  removeUnusedGroups?: boolean // 是否移除不在 nodeMapping 中的分组
  rules?: string[] // 覆盖模板 rules；未传则维持模板原样
  ruleProviders?: Record<string, object> // 覆盖模板 rule-providers；未传则维持原样（前端已 serializeRuleProviders）
  dns?: Record<string, unknown> // 覆盖模板 dns；空对象 = 删除已有 dns 段（源无该段则不注入）
  general?: Record<string, unknown> // 覆盖模板顶层基础配置（非托管段）；未传则维持源原样
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function applyGroupFields(
  baseGroup: ClashProxyGroup,
  mappedProxies: string[] | undefined,
  mappedUse: string[] | undefined,
  hasUseMapping: boolean,
  meta?: ProxyGroupMeta
): ClashProxyGroup {
  let nextGroup: ClashProxyGroup

  if (meta) {
    nextGroup = {
      name: baseGroup.name,
      type: meta.type,
    }
    if (!hasUseMapping && baseGroup.use !== undefined) {
      nextGroup.use = baseGroup.use
    }
    if (meta.type !== 'select') {
      nextGroup.url = meta.url?.trim() || DEFAULT_HEALTH_CHECK_URL
      nextGroup.interval =
        meta.interval && meta.interval > 0 ? meta.interval : DEFAULT_HEALTH_CHECK_INTERVAL
      if (meta.type === 'url-test' && meta.tolerance !== undefined) {
        nextGroup.tolerance = meta.tolerance
      }
      if (meta.type === 'load-balance' && meta.strategy?.trim()) {
        nextGroup.strategy = meta.strategy.trim()
      }
    }

    if (meta.filter?.trim()) {
      nextGroup.filter = meta.filter.trim()
    }
    if (meta.excludeFilter?.trim()) {
      nextGroup['exclude-filter'] = meta.excludeFilter.trim()
    }
    if (meta.extra) {
      for (const [k, v] of Object.entries(meta.extra)) {
        if (!KNOWN_PROXY_GROUP_KEYS.has(k) && v !== undefined) {
          nextGroup[k] = v
        }
      }
    }
  } else {
    nextGroup = { ...baseGroup }
  }

  if (hasUseMapping) {
    if (mappedUse && mappedUse.length > 0) {
      nextGroup.use = mappedUse
    } else {
      delete nextGroup.use
    }
  }

  const effectiveUse = Array.isArray(nextGroup.use) ? nextGroup.use : []
  const proxiesList = Array.isArray(mappedProxies) ? mappedProxies : []
  const hasIncludeAll =
    nextGroup['include-all'] === true ||
    nextGroup['include-all-proxies'] === true ||
    nextGroup['include-all-providers'] === true

  if (proxiesList.length > 0) {
    nextGroup.proxies = proxiesList
  } else if (effectiveUse.length > 0 || hasIncludeAll) {
    // 仅通过 use 或 include-all 动态加载节点时省略 proxies，避免生成空 proxies: []
    delete nextGroup.proxies
  } else {
    // Clash / Mihomo 要求策略组 proxies 与 use 不能同时为空，兜底填入 DIRECT 避免整份配置拒载
    nextGroup.proxies = ['DIRECT']
  }

  return nextGroup
}

export class ClashGenerator {
  /**
   * 生成完整的 Clash 配置
   */
  static generate(options: GenerateOptions): string {
    const {
      template,
      proxies,
      nodeMapping,
      useMapping,
      proxyProviders,
      groupMeta,
      removeUnusedGroups = false,
      rules,
      ruleProviders,
      dns,
      general,
    } = options

    if (typeof template !== 'string' || !template.trim()) {
      throw new Error('模板内容不能为空')
    }

    // 解析模板并严格校验为非空普通对象
    const loaded = yaml.load(template)
    if (!isPlainObject(loaded)) {
      throw new Error('模板根节点必须是有效的 YAML 对象')
    }

    let config: ClashConfig
    if (general !== undefined) {
      config = {}
      for (const [k, v] of Object.entries(general)) {
        if (!MANAGED_SECTION_KEYS.has(k) && v !== undefined) {
          config[k] = v
        }
      }
      for (const [k, v] of Object.entries(loaded)) {
        if (MANAGED_SECTION_KEYS.has(k) && v !== undefined) {
          config[k] = v
        }
      }
    } else {
      config = loaded as ClashConfig
    }

    // 设置代理节点
    config.proxies = proxies

    // 覆盖 proxy-providers（若调用方提供）
    if (proxyProviders !== undefined) {
      if (Object.keys(proxyProviders).length > 0) {
        config['proxy-providers'] = proxyProviders
      } else if (config['proxy-providers'] !== undefined) {
        delete config['proxy-providers']
      }
    }

    // 覆盖规则（若调用方提供）
    if (rules) {
      // 非空数组总是覆盖；空数组仅在模板已有 rules 段时覆盖（避免向无 rules 模板注入 rules: []）
      if (rules.length > 0 || config.rules !== undefined) {
        config.rules = rules
      }
    }

    // 覆盖 rule-providers（若调用方提供）
    if (ruleProviders) {
      // 非空对象总是覆盖；空对象仅在源已有 rule-providers 段时删除该段（与 dns 行为一致）
      if (Object.keys(ruleProviders).length > 0) {
        config['rule-providers'] = ruleProviders
      } else if (config['rule-providers'] !== undefined) {
        delete config['rule-providers']
      }
    }

    // 覆盖 dns（若调用方提供）
    if (dns) {
      // 非空对象总是覆盖；空对象仅在源已有 dns 段时生效（删除该段），
      // 避免向无 dns 的模板注入 dns: {}
      if (Object.keys(dns).length > 0) {
        config.dns = dns
      } else if (config.dns !== undefined) {
        delete config.dns
      }
    }

    const nodeMappingGroupNames = Object.keys(nodeMapping)
    const hasGroupInMapping = (name: string) =>
      Object.prototype.hasOwnProperty.call(nodeMapping, name)
    const hasUseMapping = useMapping !== undefined
    const getGroupUse = (name: string) =>
      useMapping && Object.prototype.hasOwnProperty.call(useMapping, name)
        ? useMapping[name]
        : undefined
    const getGroupMeta = (name: string) =>
      groupMeta && Object.prototype.hasOwnProperty.call(groupMeta, name)
        ? groupMeta[name]
        : undefined

    // 更新或构建 proxy-groups
    if (removeUnusedGroups) {
      const existingGroups = Array.isArray(config['proxy-groups']) ? config['proxy-groups'] : []
      if (existingGroups.length > 0 || nodeMappingGroupNames.length > 0) {
        const existingByName = new Map(existingGroups.map((g) => [g.name, g]))
        // 严格按 nodeMapping 键顺序生成分组，保证 YAML 编辑重排分组后生效
        config['proxy-groups'] = nodeMappingGroupNames.map((name) =>
          applyGroupFields(
            existingByName.get(name) ?? { name, type: 'select' },
            nodeMapping[name],
            getGroupUse(name),
            hasUseMapping,
            getGroupMeta(name)
          )
        )
      }
    } else if (Array.isArray(config['proxy-groups'])) {
      config['proxy-groups'] = config['proxy-groups'].map((group) => {
        if (hasGroupInMapping(group.name)) {
          return applyGroupFields(
            group,
            nodeMapping[group.name],
            getGroupUse(group.name),
            hasUseMapping,
            getGroupMeta(group.name)
          )
        }
        return group
      })
    }

    return yaml.dump(config, {
      indent: 2,
      lineWidth: -1,
      noRefs: true,
      sortKeys: false,
    })
  }

  /**
   * 生成代理节点配置
   */
  static generateProxies(nodes: Array<{
    name: string
    type: string
    server: string
    port: number
    config: Record<string, unknown>
  }>): ClashProxyConfig[] {
    return nodes.map((node) => {
      const safeConfig: Record<string, unknown> = {}
      if (isPlainObject(node.config)) {
        for (const [key, value] of Object.entries(node.config)) {
          if (key === 'name' || key === 'type' || key === 'server' || key === 'port') {
            continue
          }
          safeConfig[key] = value
        }
      }

      return {
        ...safeConfig,
        name: node.name,
        type: node.type,
        // Tailscale 等无 server/port 的协议，空值时不输出
        ...(node.server ? { server: node.server } : {}),
        ...(node.port > 0 ? { port: node.port } : {}),
      }
    })
  }

  /**
   * 创建默认分组配置
   */
  static createDefaultGroups(): ClashProxyGroup[] {
    return [
      {
        name: 'Proxy',
        type: 'select',
        proxies: [],
      },
      {
        name: 'Auto',
        type: 'url-test',
        proxies: [],
        url: 'http://www.gstatic.com/generate_204',
        interval: 300,
      },
    ]
  }

  /**
   * 验证模板格式
   */
  static validateTemplate(template: string): { valid: boolean; error?: string } {
    if (typeof template !== 'string' || !template.trim()) {
      return { valid: false, error: '配置为空' }
    }
    try {
      const config = yaml.load(template)
      if (!isPlainObject(config)) {
        return { valid: false, error: '模板根节点必须是有效的 YAML 对象' }
      }
      return { valid: true }
    } catch (error) {
      return { valid: false, error: String(error) }
    }
  }
}
