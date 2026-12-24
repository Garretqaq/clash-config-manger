import { createHash, randomBytes } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getDataDir } from './config'
import {
  safeFetchBuffer,
  type SafeFetchBufferOptions,
  type SafeFetchBufferResponse,
} from './network-guard'
import type { ProxyTarget } from './proxy-agent'

const DEFAULT_CACHE_MAX_BYTES = 32 * 1024 * 1024
const DEFAULT_CACHE_TIMEOUT_MS = 20_000
const MIN_CACHE_TTL_SECONDS = 60
const MAX_CACHE_TTL_SECONDS = 86_400

export type RuleProviderCacheStatus = 'hit' | 'miss' | 'revalidated' | 'stale-cache'

export interface RuleProviderCacheMeta {
  url: string
  format: string
  contentType: string
  etag: string
  upstreamEtag?: string
  lastModified?: string
  fetchedAt: number
  size: number
}

export interface RuleProviderCacheSummary {
  cached: boolean
  fetchedAt: string | null
  size: number | null
  urlMatches: boolean
}

export interface RuleProviderFetchTarget {
  id: string
  url: string
  format: string
  interval: number
}

export interface RuleProviderCacheResult {
  buffer: Buffer
  meta: RuleProviderCacheMeta
  status: RuleProviderCacheStatus
}

export type RuleProviderBufferFetcher = (
  url: string,
  options: SafeFetchBufferOptions
) => Promise<SafeFetchBufferResponse>

export interface FetchAndCacheOptions {
  force?: boolean
  proxy?: ProxyTarget | null
  timeoutMs?: number
  maxBytes?: number
  cacheDir?: string
  now?: () => number
  fetcher?: RuleProviderBufferFetcher
}

const inFlightRequests = new Map<string, Promise<RuleProviderCacheResult>>()
const writeQueues = new Map<string, Promise<void>>()

async function runExclusiveWrite<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = writeQueues.get(key) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  const queued = prev.then(() => gate)
  writeQueues.set(key, queued)
  await prev
  try {
    return await fn()
  } finally {
    release()
    if (writeQueues.get(key) === queued) {
      writeQueues.delete(key)
    }
  }
}

export function getRuleProviderCacheDir(): string {
  return path.join(getDataDir(), 'rule-provider-cache')
}

export function getRuleProviderContentType(format: string): string {
  const normalized = format.trim().toLowerCase()
  if (normalized === 'mrs') return 'application/octet-stream'
  if (normalized === 'text') return 'text/plain; charset=utf-8'
  return 'text/yaml; charset=utf-8'
}

export function computeBufferEtag(buffer: Buffer): string {
  return `"${createHash('sha256').update(buffer).digest('hex')}"`
}

function sanitizeCacheKey(id: string): string {
  const cleaned = id.trim().replace(/[^a-zA-Z0-9_-]/g, '_')
  if (!cleaned) {
    throw new Error('无效的规则集缓存键')
  }
  return cleaned
}

function getCachePaths(id: string, cacheDir?: string): { binPath: string; metaPath: string; dir: string } {
  const dir = cacheDir ?? getRuleProviderCacheDir()
  const key = sanitizeCacheKey(id)
  return {
    dir,
    binPath: path.join(dir, `${key}.bin`),
    metaPath: path.join(dir, `${key}.meta.json`),
  }
}

async function atomicWriteFile(filePath: string, data: Buffer | string): Promise<void> {
  const dir = path.dirname(filePath)
  await fs.mkdir(dir, { recursive: true })
  const tmpPath = path.join(
    dir,
    `.${path.basename(filePath)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`
  )
  try {
    await fs.writeFile(tmpPath, data)
    await fs.rename(tmpPath, filePath)
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => {})
    throw error
  }
}

export function computeCacheTtlMs(intervalSeconds: number): number {
  const raw = Number.isFinite(intervalSeconds) && intervalSeconds > 0 ? intervalSeconds : MAX_CACHE_TTL_SECONDS
  const clamped = Math.max(MIN_CACHE_TTL_SECONDS, Math.min(raw, MAX_CACHE_TTL_SECONDS))
  return clamped * 1000
}

export function isRuleProviderCacheFresh(
  meta: RuleProviderCacheMeta,
  target: Pick<RuleProviderFetchTarget, 'url' | 'format' | 'interval'>,
  nowMs: number = Date.now()
): boolean {
  if (meta.url !== target.url.trim()) return false
  if (meta.format !== target.format.trim()) return false
  return nowMs - meta.fetchedAt < computeCacheTtlMs(target.interval)
}

export async function readRuleProviderCacheMeta(
  id: string,
  cacheDir?: string
): Promise<RuleProviderCacheMeta | null> {
  const { metaPath } = getCachePaths(id, cacheDir)
  try {
    const raw = await fs.readFile(metaPath, 'utf8')
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const data = parsed as Record<string, unknown>
    if (
      typeof data.url !== 'string' ||
      typeof data.format !== 'string' ||
      typeof data.contentType !== 'string' ||
      typeof data.etag !== 'string' ||
      typeof data.fetchedAt !== 'number' ||
      typeof data.size !== 'number'
    ) {
      return null
    }
    return {
      url: data.url,
      format: data.format,
      contentType: data.contentType,
      etag: data.etag,
      ...(typeof data.upstreamEtag === 'string' && data.upstreamEtag
        ? { upstreamEtag: data.upstreamEtag }
        : {}),
      ...(typeof data.lastModified === 'string' && data.lastModified
        ? { lastModified: data.lastModified }
        : {}),
      fetchedAt: data.fetchedAt,
      size: data.size,
    }
  } catch {
    return null
  }
}

export async function readRuleProviderCache(
  id: string,
  cacheDir?: string
): Promise<{ buffer: Buffer; meta: RuleProviderCacheMeta } | null> {
  const meta = await readRuleProviderCacheMeta(id, cacheDir)
  if (!meta) return null
  const { binPath } = getCachePaths(id, cacheDir)
  try {
    const buffer = await fs.readFile(binPath)
    return { buffer, meta }
  } catch {
    return null
  }
}

export async function writeRuleProviderCache(
  id: string,
  meta: RuleProviderCacheMeta,
  buffer: Buffer,
  cacheDir?: string
): Promise<void> {
  const { binPath, metaPath } = getCachePaths(id, cacheDir)
  await atomicWriteFile(binPath, buffer)
  await atomicWriteFile(metaPath, JSON.stringify(meta, null, 2))
}

export async function deleteRuleProviderCache(id: string, cacheDir?: string): Promise<void> {
  const { binPath, metaPath } = getCachePaths(id, cacheDir)
  await Promise.all([
    fs.unlink(binPath).catch(() => {}),
    fs.unlink(metaPath).catch(() => {}),
  ])
}

export async function getRuleProviderCacheSummary(
  target: Pick<RuleProviderFetchTarget, 'id' | 'url'>,
  cacheDir?: string
): Promise<RuleProviderCacheSummary> {
  const meta = await readRuleProviderCacheMeta(target.id, cacheDir)
  if (!meta) {
    return { cached: false, fetchedAt: null, size: null, urlMatches: false }
  }
  return {
    cached: true,
    fetchedAt: new Date(meta.fetchedAt).toISOString(),
    size: meta.size,
    urlMatches: meta.url === target.url.trim(),
  }
}

/**
 * 拉取远程规则集并缓存到本地磁盘：
 * - 支持二进制（.mrs）与文本（.yaml / .txt）
 * - 支持并发请求合并（同 ID 同一时间只向源站发起一次请求）
 * - 支持基于 ETag / Last-Modified 的 304 续期
 * - 上游失败时若同 URL 存在旧缓存则回退并返回 stale-cache
 */
export async function fetchAndCacheRuleProvider(
  target: RuleProviderFetchTarget,
  options: FetchAndCacheOptions = {}
): Promise<RuleProviderCacheResult> {
  const now = options.now ?? Date.now
  const cacheDir = options.cacheDir
  const url = target.url.trim()
  const format = target.format.trim() || 'yaml'

  if (!url) {
    throw new Error('规则集缺少远程 URL')
  }

  const existing = await readRuleProviderCache(target.id, cacheDir)
  if (!options.force && existing && isRuleProviderCacheFresh(existing.meta, target, now())) {
    return { buffer: existing.buffer, meta: existing.meta, status: 'hit' }
  }

  const writeKey = `${cacheDir ?? 'default'}:${target.id}`
  const flightKey = `${writeKey}:${format}:${url}`
  const inFlight = inFlightRequests.get(flightKey)
  if (inFlight && !options.force) {
    return inFlight
  }

  const task = (async (): Promise<RuleProviderCacheResult> => {
    const canRevalidate = existing !== null && existing.meta.url === url && existing.meta.format === format
    const reqHeaders: Record<string, string> = {}
    if (canRevalidate && !options.force) {
      if (existing.meta.upstreamEtag) {
        reqHeaders['If-None-Match'] = existing.meta.upstreamEtag
      }
      if (existing.meta.lastModified) {
        reqHeaders['If-Modified-Since'] = existing.meta.lastModified
      }
    }

    const fetcher = options.fetcher ?? safeFetchBuffer
    try {
      const response = await fetcher(url, {
        proxy: options.proxy,
        timeoutMs: options.timeoutMs ?? DEFAULT_CACHE_TIMEOUT_MS,
        maxBytes: options.maxBytes ?? DEFAULT_CACHE_MAX_BYTES,
        headers: reqHeaders,
        acceptNotModified: canRevalidate && !options.force,
      })

      if (response.status === 304 && existing && canRevalidate) {
        const refreshedMeta: RuleProviderCacheMeta = {
          ...existing.meta,
          fetchedAt: now(),
        }
        await runExclusiveWrite(writeKey, async () => {
          await atomicWriteFile(
            getCachePaths(target.id, cacheDir).metaPath,
            JSON.stringify(refreshedMeta, null, 2)
          )
        })
        return { buffer: existing.buffer, meta: refreshedMeta, status: 'revalidated' }
      }

      if (response.buffer.length === 0) {
        throw new Error('上游返回的规则集内容为空')
      }

      const contentType = getRuleProviderContentType(format)
      const upstreamEtag = response.headers.etag?.trim()
      const etag = upstreamEtag || computeBufferEtag(response.buffer)
      const lastModified = response.headers['last-modified']?.trim() || undefined

      const nextMeta: RuleProviderCacheMeta = {
        url,
        format,
        contentType,
        etag,
        ...(upstreamEtag ? { upstreamEtag } : {}),
        ...(lastModified ? { lastModified } : {}),
        fetchedAt: now(),
        size: response.buffer.length,
      }
      await runExclusiveWrite(writeKey, async () => {
        await writeRuleProviderCache(target.id, nextMeta, response.buffer, cacheDir)
      })
      return { buffer: response.buffer, meta: nextMeta, status: 'miss' }
    } catch (error) {
      if (existing && canRevalidate) {
        console.warn(`[规则集中转] 拉取上游失败（${target.id}），回退旧缓存:`, error)
        return { buffer: existing.buffer, meta: existing.meta, status: 'stale-cache' }
      }
      throw error
    }
  })()

  if (!options.force) {
    inFlightRequests.set(flightKey, task)
  }
  try {
    return await task
  } finally {
    if (!options.force && inFlightRequests.get(flightKey) === task) {
      inFlightRequests.delete(flightKey)
    }
  }
}
