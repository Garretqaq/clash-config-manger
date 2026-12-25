#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

function parseArgs(argv) {
  const args = {
    tag: process.env.GITHUB_REF_NAME || '',
    repo: process.env.GITHUB_REPOSITORY || '',
    out: '',
  }

  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '--tag' && i + 1 < argv.length) {
      args.tag = argv[++i]
    } else if (token === '--repo' && i + 1 < argv.length) {
      args.repo = argv[++i]
    } else if (token === '--out' && i + 1 < argv.length) {
      args.out = argv[++i]
    } else {
      throw new Error(`未知参数: ${token}`)
    }
  }

  return args
}

function runGit(args) {
  return execFileSync('git', args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function tryRunGit(args) {
  try {
    return runGit(args)
  } catch {
    return ''
  }
}

function findPreviousTag(tag) {
  const ref = `${tag}^`
  const isPrerelease = tag.includes('-')

  if (!isPrerelease) {
    const prevStable = tryRunGit([
      'describe',
      '--tags',
      '--abbrev=0',
      '--match',
      'v*',
      '--exclude',
      '*-*',
      ref,
    ])
    if (prevStable) return prevStable
  }

  const prevAny = tryRunGit([
    'describe',
    '--tags',
    '--abbrev=0',
    '--match',
    'v*',
    ref,
  ])
  return prevAny || null
}

function isIgnoredCommit(subject) {
  if (/^chore\(release\):/i.test(subject)) return true
  if (/^v?\d+\.\d+\.\d+(-[\w.]+)?$/.test(subject)) return true
  if (/^Merge\b/i.test(subject)) return true
  return false
}

const SECTION_ORDER = ['新功能', '改进', '修复', '其他']

const TYPE_TO_SECTION = {
  feat: '新功能',
  perf: '改进',
  refactor: '改进',
  style: '改进',
  docs: '改进',
  chore: '改进',
  build: '改进',
  ci: '改进',
  test: '改进',
  fix: '修复',
  revert: '修复',
}

function categorizeCommit(subject) {
  const match = /^([a-zA-Z]+)(?:\(([^)]+)\))?(!)?:\s*(.+)$/.exec(subject)
  if (!match) {
    return {
      section: '其他',
      line: `- ${subject}`,
    }
  }

  const [, rawType, scope, breaking, description] = match
  const type = rawType.toLowerCase()
  const section = TYPE_TO_SECTION[type] || '其他'
  const breakingPrefix = breaking ? '**[破坏性变更]** ' : ''
  const trimmedScope = scope ? scope.trim() : ''
  const line = trimmedScope
    ? `- ${trimmedScope}：${breakingPrefix}${description.trim()}`
    : `- ${breakingPrefix}${description.trim()}`

  return { section, line }
}

function generateReleaseNotes({ tag, repo }) {
  if (!tag) {
    throw new Error('缺少版本标签：请通过 --tag 或 GITHUB_REF_NAME 指定')
  }

  const prevTag = findPreviousTag(tag)
  const range = prevTag ? `${prevTag}..${tag}` : tag
  const rawLog = runGit([
    'log',
    '--no-merges',
    '--pretty=format:%H%x1f%s%x1e',
    range,
  ])

  const sections = new Map(SECTION_ORDER.map((name) => [name, []]))

  for (const record of rawLog.split('\x1e')) {
    const trimmedRecord = record.trim()
    if (!trimmedRecord) continue
    const sepIndex = trimmedRecord.indexOf('\x1f')
    if (sepIndex === -1) continue
    const subject = trimmedRecord.slice(sepIndex + 1).trim()
    if (!subject || isIgnoredCommit(subject)) continue

    const { section, line } = categorizeCommit(subject)
    sections.get(section).push(line)
  }

  const blocks = []
  for (const name of SECTION_ORDER) {
    const items = sections.get(name)
    if (items && items.length > 0) {
      blocks.push(`### ${name}\n\n${items.join('\n')}`)
    }
  }

  let output =
    blocks.length > 0
      ? blocks.join('\n\n')
      : '本次发布仅包含构建或版本维护更新。'

  if (prevTag && repo) {
    output += `\n\n**完整变更**：[\`${prevTag}...${tag}\`](https://github.com/${repo}/compare/${prevTag}...${tag})\n`
  } else if (prevTag) {
    output += `\n\n**完整变更**：\`${prevTag}...${tag}\`\n`
  } else {
    output += '\n'
  }

  return output
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  const notes = generateReleaseNotes(args)

  if (args.out) {
    mkdirSync(dirname(args.out), { recursive: true })
    writeFileSync(args.out, notes, 'utf8')
  } else {
    process.stdout.write(notes)
  }
}

main()
