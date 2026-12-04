import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { gunzipSync } from 'node:zlib'
import type { ProxyGatewaySettings } from '../types'

/**
 * Mihomo 二进制探测、安装与运行环境判断。
 * @author sgz
 * @since 2026-12-04
 */

const DOWNLOAD_TIMEOUT_MS = 120_000

export function getProxyRuntimeDir(): string {
  return path.join(process.cwd(), 'data', 'proxy-runtime')
}

export function getMihomoConfigPath(): string {
  return path.join(getProxyRuntimeDir(), 'mihomo.yaml')
}

export function isDockerEnvironment(): boolean {
  if (process.env.PROXY_GATEWAY_DOCKER === '1') return true
  try {
    if (fs.existsSync('/.dockerenv')) return true
  } catch {
    // 忽略
  }
  try {
    const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8')
    return /docker|kubepods|containerd/i.test(cgroup)
  } catch {
    return false
  }
}

export function defaultGatewaySettings(): ProxyGatewaySettings {
  return {
    enabled: false,
    listenAddress: process.env.PROXY_GATEWAY_LISTEN_ADDRESS?.trim() || (isDockerEnvironment() ? '0.0.0.0' : '127.0.0.1'),
    listenPort: 10808,
    protocol: 'mixed',
  }
}

function binaryName(): string {
  return os.platform() === 'win32' ? 'mihomo.exe' : 'mihomo'
}

/** 查找可用二进制：环境变量 → data/bin → /usr/local/bin → PATH */
export function resolveMihomoBinary(): string | null {
  const candidates: string[] = []
  const envBin = process.env.MIHOMO_BIN?.trim()
  if (envBin) candidates.push(envBin)
  candidates.push(path.join(process.cwd(), 'data', 'bin', binaryName()))
  candidates.push(path.join('/usr/local/bin', binaryName()))

  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // 继续下一个
    }
  }

  const pathEnv = process.env.PATH ?? ''
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, binaryName())
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // 继续下一个
    }
  }
  return null
}

export function readMihomoVersion(binaryPath: string): string | null {
  try {
    const output = execFileSync(binaryPath, ['-v'], { encoding: 'utf8', timeout: 10_000 })
    const match = output.match(/v\d+\.\d+\.\d+[\w.-]*/i)
    return match ? match[0] : output.trim().split('\n')[0].slice(0, 80) || null
  } catch {
    return null
  }
}

function archName(): string {
  const arch = os.arch()
  if (arch === 'x64') return 'amd64'
  if (arch === 'arm64') return 'arm64'
  if (arch === 'ia32') return '386'
  if (arch === 'arm') return 'armv7'
  return arch
}

function osName(): string {
  const platform = os.platform()
  if (platform === 'darwin') return 'darwin'
  if (platform === 'win32') return 'windows'
  if (platform === 'linux') return 'linux'
  return platform
}

function withDownloadProxy(rawUrl: string): string {
  const proxy = process.env.MIHOMO_DOWNLOAD_PROXY?.trim()
  if (!proxy) return rawUrl
  if (proxy.includes('{url}')) return proxy.replace('{url}', rawUrl)
  return `${proxy.replace(/\/+$/, '')}/${rawUrl}`
}

interface GithubAsset {
  name: string
  browser_download_url: string
}

async function findReleaseAsset(): Promise<GithubAsset> {
  const response = await fetch(withDownloadProxy('https://api.github.com/repos/MetaCubeX/mihomo/releases/latest'), {
    headers: { 'User-Agent': 'clash-config-manage', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
  })
  if (!response.ok) {
    throw new Error(`查询 Mihomo 版本失败: HTTP ${response.status}`)
  }
  const data = (await response.json()) as { assets?: GithubAsset[] }
  const assets = Array.isArray(data.assets) ? data.assets : []
  const pattern = new RegExp(
    `^mihomo-${osName()}-${archName()}(-compatible)?-v[\\d.]+\\.gz$`
  )
  const asset =
    assets.find((item) => pattern.test(item.name)) ??
    assets.find((item) => item.name.startsWith(`mihomo-${osName()}-${archName()}`) && item.name.endsWith('.gz'))
  if (!asset) {
    throw new Error(`未找到匹配当前平台（${osName()}-${archName()}）的 Mihomo 安装包`)
  }
  return asset
}

/**
 * 下载官方 Mihomo 到 data/bin/mihomo（原子写入 + 可执行权限 + 版本校验）。
 */
export async function installMihomoBinary(): Promise<
  { ok: true; path: string; version: string | null } | { ok: false; error: string }
> {
  try {
    const asset = await findReleaseAsset()
    const response = await fetch(withDownloadProxy(asset.browser_download_url), {
      headers: { 'User-Agent': 'clash-config-manage' },
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    })
    if (!response.ok) {
      throw new Error(`下载 Mihomo 失败: HTTP ${response.status}`)
    }
    const compressed = Buffer.from(await response.arrayBuffer())
    const binary = gunzipSync(compressed)

    const targetDir = path.join(process.cwd(), 'data', 'bin')
    fs.mkdirSync(targetDir, { recursive: true })
    const target = path.join(targetDir, binaryName())
    const temp = `${target}.tmp-${process.pid}`
    fs.writeFileSync(temp, binary, { mode: 0o755 })
    fs.renameSync(temp, target)
    fs.chmodSync(target, 0o755)

    const version = readMihomoVersion(target)
    if (!version) {
      throw new Error('下载完成但二进制无法执行（版本校验失败）')
    }
    return { ok: true, path: target, version }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '下载 Mihomo 失败' }
  }
}
