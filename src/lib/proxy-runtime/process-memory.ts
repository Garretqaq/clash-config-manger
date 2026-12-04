import fs from 'node:fs'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

/**
 * 读取子进程实时常驻内存（RSS，字节），适配 Linux（含 Alpine Docker）、macOS 与 Windows。
 * @author sgz
 * @since 2026-12-04
 */

const execFileAsync = promisify(execFile)
const EXEC_TIMEOUT_MS = 1_500

function kibToBytes(kib: number): number | null {
  return Number.isSafeInteger(kib) && kib > 0 ? kib * 1024 : null
}

/** 解析 Linux `/proc/<pid>/status` 中的 `VmRSS` 行，返回字节数 */
export function parseProcStatusVmRss(statusText: string): number | null {
  const match = statusText.match(/^VmRSS:\s*(\d+)\s*kB/im)
  if (!match) return null
  return kibToBytes(Number(match[1]))
}

/** 解析 `ps -o rss= -p <pid>` 输出（单位 KiB），返回字节数 */
export function parsePsRssOutput(output: string): number | null {
  const trimmed = output.trim()
  if (!/^\d+$/.test(trimmed)) return null
  return kibToBytes(Number(trimmed))
}

/** 解析 Windows `tasklist /FI "PID eq <pid>" /FO CSV /NH` 首行 CSV 中的内存占用（单位 KiB），返回字节数 */
export function parseWindowsTasklistRss(output: string): number | null {
  const firstLine = output.trim().split(/\r?\n/)[0]?.trim() ?? ''
  if (!firstLine.startsWith('"')) return null
  const columns = firstLine.split('","')
  if (columns.length === 0) return null
  const lastCol = columns[columns.length - 1]
  const digits = lastCol.replace(/[^\d]/g, '')
  if (!digits) return null
  return kibToBytes(Number(digits))
}

/** 读取指定 PID 进程的实时常驻内存（RSS，字节）；不可读或进程不存在时返回 null */
export async function readProcessRssBytes(pid: number | null | undefined): Promise<number | null> {
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) {
    return null
  }

  if (process.platform === 'linux') {
    try {
      const statusText = await fs.promises.readFile(`/proc/${pid}/status`, 'utf8')
      const bytes = parseProcStatusVmRss(statusText)
      if (bytes !== null && bytes > 0) return bytes
    } catch {
      // 忽略并尝试 ps 兜底
    }
  }

  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync(
        'tasklist',
        ['/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        { timeout: EXEC_TIMEOUT_MS }
      )
      return parseWindowsTasklistRss(stdout)
    } catch {
      return null
    }
  }

  try {
    const { stdout } = await execFileAsync('ps', ['-o', 'rss=', '-p', String(pid)], {
      timeout: EXEC_TIMEOUT_MS,
    })
    return parsePsRssOutput(stdout)
  } catch {
    return null
  }
}
