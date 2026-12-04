import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { gunzipSync, inflateRawSync } from 'node:zlib'
import type { MihomoUpdateInfo, ProxyGatewaySettings } from '../types'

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

function isExecutable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.X_OK)
    return true
  } catch {
    return false
  }
}

interface ParsedVersion {
  nums: number[]
  pre: string | null
}

function parseMihomoVersion(raw: string | null | undefined): ParsedVersion | null {
  if (!raw) return null
  const match = raw.trim().match(/^v?(\d+(?:\.\d+)*)(?:-(.+))?$/i)
  if (!match) return null
  return {
    nums: match[1].split('.').map((part) => Number(part)),
    pre: match[2] ?? null,
  }
}

/**
 * 比较两个 Mihomo 版本号（a > b 返回正数，a < b 返回负数，相等返回 0）。
 * 主版本相同时，正式版高于带 prerelease 后缀的版本。
 */
export function compareMihomoVersions(a: string | null, b: string | null): number {
  const pa = parseMihomoVersion(a)
  const pb = parseMihomoVersion(b)
  if (!pa && !pb) return 0
  if (!pa) return -1
  if (!pb) return 1

  const len = Math.max(pa.nums.length, pb.nums.length)
  for (let i = 0; i < len; i += 1) {
    const da = pa.nums[i] ?? 0
    const db = pb.nums[i] ?? 0
    if (da !== db) return da - db
  }

  if (pa.pre === pb.pre) return 0
  if (!pa.pre) return 1
  if (!pb.pre) return -1
  return pa.pre < pb.pre ? -1 : 1
}

/** 查找可用二进制：MIHOMO_BIN → data/bin 与 /usr/local/bin 中较新版本 → PATH */
export function resolveMihomoBinary(): string | null {
  const envBin = process.env.MIHOMO_BIN?.trim()
  if (envBin && isExecutable(envBin)) return envBin

  const name = binaryName()
  const dataBin = path.join(process.cwd(), 'data', 'bin', name)
  const systemBin = path.join('/usr/local/bin', name)
  const hasDataBin = isExecutable(dataBin)
  const hasSystemBin = isExecutable(systemBin)

  if (hasDataBin && hasSystemBin) {
    const dataVer = readMihomoVersion(dataBin)
    const sysVer = readMihomoVersion(systemBin)
    return compareMihomoVersions(sysVer, dataVer) > 0 ? systemBin : dataBin
  }
  if (hasDataBin) return dataBin
  if (hasSystemBin) return systemBin

  const pathEnv = process.env.PATH ?? ''
  for (const dir of pathEnv.split(path.delimiter)) {
    if (!dir) continue
    const candidate = path.join(dir, name)
    if (isExecutable(candidate)) return candidate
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

export interface GithubAsset {
  name: string
  browser_download_url: string
}

const RELEASE_API_URL = 'https://api.github.com/repos/MetaCubeX/mihomo/releases/latest'
const RELEASE_PAGE_URL = 'https://github.com/MetaCubeX/mihomo/releases/latest'
const CHECK_UPDATE_TIMEOUT_MS = 15_000

interface GithubReleaseResponse {
  tag_name?: string
  html_url?: string
  published_at?: string
  assets?: GithubAsset[]
}

function escapeRegex(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * 按平台/架构挑选 Mihomo 官方安装包：
 * 优先 `-compatible`（GOAMD64=v1，兼容无 AVX2 的老旧 CPU/NAS），Windows 选 `.zip`，其余选 `.gz`。
 */
export function selectReleaseAsset(
  assets: GithubAsset[],
  platformName: string,
  arch: string
): GithubAsset | undefined {
  const ext = platformName === 'windows' ? 'zip' : 'gz'
  const p = escapeRegex(platformName)
  const a = escapeRegex(arch)
  const compatPattern = new RegExp(`^mihomo-${p}-${a}-compatible-v[\\d.]+\\.${ext}$`)
  const exactPattern = new RegExp(`^mihomo-${p}-${a}-v[\\d.]+\\.${ext}$`)
  const prefix = `mihomo-${platformName}-${arch}`

  return (
    assets.find((item) => compatPattern.test(item.name)) ??
    assets.find((item) => exactPattern.test(item.name)) ??
    assets.find(
      (item) =>
        item.name.startsWith(prefix) &&
        item.name.includes('-compatible') &&
        item.name.endsWith(`.${ext}`) &&
        !item.name.includes('-cgo')
    ) ??
    assets.find(
      (item) =>
        item.name.startsWith(prefix) &&
        item.name.endsWith(`.${ext}`) &&
        !item.name.includes('-cgo')
    )
  )
}

function extractFirstZipEntry(archive: Buffer): Buffer {
  // 反向查找 End of Central Directory (0x06054b50)
  const minOffset = Math.max(0, archive.length - 65_557)
  let eocdOffset = -1
  for (let i = archive.length - 22; i >= minOffset; i -= 1) {
    if (archive.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset === -1) {
    throw new Error('无效的 ZIP 压缩包（未找到目录尾）')
  }

  const totalEntries = archive.readUInt16LE(eocdOffset + 10)
  let cdOffset = archive.readUInt32LE(eocdOffset + 16)

  for (let i = 0; i < totalEntries; i += 1) {
    if (cdOffset + 46 > archive.length || archive.readUInt32LE(cdOffset) !== 0x02014b50) {
      break
    }
    const method = archive.readUInt16LE(cdOffset + 10)
    const compressedSize = archive.readUInt32LE(cdOffset + 20)
    const nameLen = archive.readUInt16LE(cdOffset + 28)
    const extraLen = archive.readUInt16LE(cdOffset + 30)
    const commentLen = archive.readUInt16LE(cdOffset + 32)
    const localHeaderOffset = archive.readUInt32LE(cdOffset + 42)
    const entryName = archive.subarray(cdOffset + 46, cdOffset + 46 + nameLen).toString('utf8')

    cdOffset += 46 + nameLen + extraLen + commentLen
    if (entryName.endsWith('/')) continue
    if (totalEntries > 1 && !entryName.toLowerCase().endsWith('.exe')) continue

    if (
      localHeaderOffset + 30 > archive.length ||
      archive.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      throw new Error('无效的 ZIP 本地文件头')
    }
    const localNameLen = archive.readUInt16LE(localHeaderOffset + 26)
    const localExtraLen = archive.readUInt16LE(localHeaderOffset + 28)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const payload = archive.subarray(dataStart, dataStart + compressedSize)

    if (method === 0) return Buffer.from(payload)
    if (method === 8) return inflateRawSync(payload)
    throw new Error(`不支持的 ZIP 压缩方式: ${method}`)
  }

  throw new Error('ZIP 压缩包中未找到 Mihomo 可执行文件')
}

export function extractBinaryFromArchive(archive: Buffer, assetName: string): Buffer {
  if (assetName.toLowerCase().endsWith('.zip')) {
    return extractFirstZipEntry(archive)
  }
  return gunzipSync(archive)
}

async function fetchReleaseJson(
  url: string,
  timeoutMs = DOWNLOAD_TIMEOUT_MS
): Promise<GithubReleaseResponse> {
  const response = await fetch(url, {
    headers: { 'User-Agent': 'clash-config-manage', Accept: 'application/vnd.github+json' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    throw new Error(`查询 Mihomo 版本失败: HTTP ${response.status}`)
  }
  return (await response.json()) as GithubReleaseResponse
}

async function resolveTagByRedirectUrl(url: string, timeoutMs: number): Promise<string> {
  const response = await fetch(url, {
    method: 'HEAD',
    redirect: 'follow',
    headers: { 'User-Agent': 'clash-config-manage' },
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) {
    throw new Error(`查询 Mihomo 版本失败: HTTP ${response.status}`)
  }
  const tag = response.url.replace(/\/+$/, '').split('/').pop() ?? ''
  if (!/^v\d/.test(tag)) {
    throw new Error(`未能解析 Mihomo 最新版本标签: ${response.url}`)
  }
  return tag
}

async function fallbackReleaseByRedirect(timeoutMs: number): Promise<GithubReleaseResponse> {
  let tag: string
  try {
    tag = await resolveTagByRedirectUrl(RELEASE_PAGE_URL, timeoutMs)
  } catch (directError) {
    const proxiedUrl = withDownloadProxy(RELEASE_PAGE_URL)
    if (proxiedUrl === RELEASE_PAGE_URL) throw directError
    tag = await resolveTagByRedirectUrl(proxiedUrl, timeoutMs)
  }

  const platformName = osName()
  const arch = archName()
  const ext = platformName === 'windows' ? 'zip' : 'gz'
  const assetName =
    arch === 'amd64'
      ? `mihomo-${platformName}-${arch}-compatible-${tag}.${ext}`
      : `mihomo-${platformName}-${arch}-${tag}.${ext}`

  return {
    tag_name: tag,
    html_url: `https://github.com/MetaCubeX/mihomo/releases/tag/${tag}`,
    assets: [
      {
        name: assetName,
        browser_download_url: `https://github.com/MetaCubeX/mihomo/releases/download/${tag}/${assetName}`,
      },
    ],
  }
}

async function fetchLatestRelease(timeoutMs = DOWNLOAD_TIMEOUT_MS): Promise<GithubReleaseResponse> {
  // 优先直连 GitHub API；失败且配置了下载代理时走代理 API，最后用 releases/latest 重定向兜底
  try {
    return await fetchReleaseJson(RELEASE_API_URL, timeoutMs)
  } catch (directError) {
    const proxiedUrl = withDownloadProxy(RELEASE_API_URL)
    if (proxiedUrl !== RELEASE_API_URL) {
      try {
        return await fetchReleaseJson(proxiedUrl, timeoutMs)
      } catch {
        // 继续尝试重定向兜底
      }
    }
    try {
      return await fallbackReleaseByRedirect(timeoutMs)
    } catch {
      throw directError
    }
  }
}

async function findReleaseAsset(): Promise<GithubAsset> {
  const data = await fetchLatestRelease()
  const assets = Array.isArray(data.assets) ? data.assets : []
  const platformName = osName()
  const arch = archName()
  const asset = selectReleaseAsset(assets, platformName, arch)
  if (!asset) {
    throw new Error(`未找到匹配当前平台（${platformName}-${arch}）的 Mihomo 安装包`)
  }
  return asset
}

/**
 * 检查 GitHub 最新稳定版 Mihomo 与当前本地版本对比信息。
 */
export async function checkLatestMihomoRelease(): Promise<
  { ok: true; info: MihomoUpdateInfo } | { ok: false; error: string }
> {
  try {
    const binary = resolveMihomoBinary()
    const installed = Boolean(binary)
    const currentVersion = binary ? readMihomoVersion(binary) : null

    const data = await fetchLatestRelease(CHECK_UPDATE_TIMEOUT_MS)
    const latestVersion = data.tag_name?.trim()
    if (!latestVersion) {
      throw new Error('未能解析最新 Mihomo 版本号')
    }

    const platformName = osName()
    const arch = archName()
    const assets = Array.isArray(data.assets) ? data.assets : []
    const asset = selectReleaseAsset(assets, platformName, arch)
    const hasUpdate = !installed || compareMihomoVersions(latestVersion, currentVersion) > 0
    const envBin = process.env.MIHOMO_BIN?.trim()
    const canAutoUpdate = !envBin && Boolean(asset)
    const cannotUpdateReason = envBin
      ? '已通过环境变量 MIHOMO_BIN 固定内核路径，无法在线更新'
      : !asset
        ? `未找到匹配当前平台（${platformName}-${arch}）的官方安装包`
        : null

    return {
      ok: true,
      info: {
        installed,
        currentVersion,
        latestVersion,
        hasUpdate,
        releaseUrl:
          data.html_url || `https://github.com/MetaCubeX/mihomo/releases/tag/${latestVersion}`,
        publishedAt: data.published_at ?? null,
        assetName: asset?.name ?? null,
        canAutoUpdate,
        cannotUpdateReason,
      },
    }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '检查 Mihomo 更新失败' }
  }
}

export interface InstallMihomoOptions {
  /** 下载并校验通过后、替换正式路径前触发（例如先停止正在运行的旧进程） */
  beforeReplace?: () => Promise<void>
}

/**
 * 下载官方 Mihomo 到 data/bin/mihomo（先在临时文件验证可执行与版本，再原子替换目标文件）。
 */
export async function installMihomoBinary(
  options?: InstallMihomoOptions
): Promise<
  { ok: true; path: string; version: string | null } | { ok: false; error: string }
> {
  const targetDir = path.join(process.cwd(), 'data', 'bin')
  const name = binaryName()
  const target = path.join(targetDir, name)
  const suffix = `${process.pid}-${crypto.randomBytes(4).toString('hex')}`
  const temp =
    os.platform() === 'win32'
      ? path.join(targetDir, `mihomo.tmp-${suffix}.exe`)
      : `${target}.tmp-${suffix}`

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
    const binary = extractBinaryFromArchive(compressed, asset.name)

    fs.mkdirSync(targetDir, { recursive: true })
    fs.writeFileSync(temp, binary, { mode: 0o755 })
    fs.chmodSync(temp, 0o755)

    // 先校验临时二进制，确认可执行再替换，避免坏文件污染正式路径
    const version = readMihomoVersion(temp)
    if (!version) {
      throw new Error('下载完成但二进制无法执行（版本校验失败）')
    }
    if (options?.beforeReplace) {
      await options.beforeReplace()
    }
    fs.renameSync(temp, target)
    return { ok: true, path: target, version }
  } catch (error) {
    try {
      fs.rmSync(temp, { force: true })
    } catch {
      // 忽略清理失败
    }
    return { ok: false, error: error instanceof Error ? error.message : '下载 Mihomo 失败' }
  }
}
