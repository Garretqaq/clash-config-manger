/**
 * 内置规则集预设。
 *
 * 首次访问规则集库时整批写入数据库（`isPreset: true`），之后可自由编辑或删除。
 * 仅在库中不存在任何预设时才会重新写入，因此单个预设在删除后不会自动复活。
 */

export interface PresetRuleProvider {
  name: string
  type: 'http' | 'file'
  behavior: 'domain' | 'ipcidr' | 'classical'
  format: 'yaml' | 'text' | 'mrs'
  url: string
  path: string
  interval: number
  isPreset: true
  presetTag: string
}

const LOYALSOLDIER_CDN = 'https://cdn.jsdelivr.net/gh/Loyalsoldier/clash-rules@release/'
const METACUBEX_CDN = 'https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/'

function loyalsoldier(name: string, behavior: 'domain' | 'ipcidr' | 'classical'): PresetRuleProvider {
  return {
    name,
    type: 'http',
    behavior,
    format: 'text',
    url: `${LOYALSOLDIER_CDN}${name}.txt`,
    path: `./ruleset/${name}.txt`,
    interval: 86400,
    isPreset: true,
    presetTag: 'loyalsoldier',
  }
}

function mrs(
  kind: 'geosite' | 'geoip',
  file: string,
  name: string = `${kind}-${file}`
): PresetRuleProvider {
  return {
    name,
    type: 'http',
    behavior: kind === 'geoip' ? 'ipcidr' : 'domain',
    format: 'mrs',
    url: `${METACUBEX_CDN}${kind}/${file}.mrs`,
    path: `./ruleset/${name}.mrs`,
    interval: 86400,
    isPreset: true,
    presetTag: 'metacubex',
  }
}

export const PRESET_RULE_PROVIDERS: PresetRuleProvider[] = [
  // Loyalsoldier（文本规则集，域名/IP 列表）
  loyalsoldier('reject', 'domain'),
  loyalsoldier('icloud', 'domain'),
  loyalsoldier('apple', 'domain'),
  loyalsoldier('google', 'domain'),
  loyalsoldier('proxy', 'domain'),
  loyalsoldier('direct', 'domain'),
  loyalsoldier('private', 'domain'),
  loyalsoldier('gfw', 'domain'),
  loyalsoldier('tld-not-cn', 'domain'),
  loyalsoldier('telegramcidr', 'ipcidr'),
  loyalsoldier('cncidr', 'ipcidr'),
  loyalsoldier('lancidr', 'ipcidr'),
  loyalsoldier('applications', 'classical'),

  // MetaCubeX（mihomo 原生 mrs 格式）
  mrs('geosite', 'cn'),
  mrs('geosite', 'geolocation-!cn'),
  mrs('geosite', 'geolocation-cn'),
  mrs('geosite', 'gfw'),
  mrs('geosite', 'category-ads-all'),
  mrs('geosite', 'private'),
  mrs('geosite', 'apple'),
  mrs('geosite', 'google'),
  mrs('geosite', 'microsoft'),
  mrs('geosite', 'github'),
  mrs('geosite', 'openai'),
  mrs('geosite', 'youtube'),
  mrs('geosite', 'netflix'),
  mrs('geosite', 'disney'),
  mrs('geosite', 'spotify'),
  mrs('geosite', 'steam'),
  mrs('geosite', 'telegram'),
  mrs('geosite', 'twitter'),
  mrs('geosite', 'tiktok'),
  mrs('geosite', 'bilibili'),
  mrs('geoip', 'cn'),
  mrs('geoip', 'private'),
  mrs('geoip', 'telegram'),
  mrs('geoip', 'google'),
  mrs('geoip', 'netflix'),
  mrs('geoip', 'twitter'),
]
