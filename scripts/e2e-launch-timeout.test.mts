// e2e `electron.launch(` 显式超时的结构断言（变更 fix-e2e-launch-timeouts）。
// 只读 e2e/**/*.ts 与 playwright.config.ts，不起 Electron、不跑 e2e。
// 背景：electron.launch 默认 180s；launch 卡住（此前定位过一次握手未完成）时只会等用例 60s 总预算报通用的
// Test timeout，不点名卡在 launch。口径：41 处调用 / 38 文件全部带显式 timeout——pixel-chat-rich 两处 45_000
// （beforeAll 120s 与 standalone 用例 60s 都能在预算内点名），其余 39 处 30_000；数值都在 10_000–59_999，
// 低于 playwright.config.ts 的用例 60_000 总预算。
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const CHAT_RICH = 'e2e/pixel-chat-rich.spec.ts'
const LAUNCH_NEEDLE = 'electron.launch('

interface LaunchCall {
  file: string
  line: number
  text: string
}

// Windows 检出可能带 CRLF，读入后统一换行符再比较。
function repoFile(...segments: string[]): string {
  return readFileSync(join(repoRoot, ...segments), 'utf8').replaceAll('\r\n', '\n')
}

/** 递归列出 e2e 下全部 .ts 文件（仓库相对路径，正斜杠，已排序）。 */
function listE2eSources(dir = 'e2e'): string[] {
  const out: string[] = []
  for (const entry of readdirSync(join(repoRoot, dir), { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`
    if (entry.isDirectory()) out.push(...listE2eSources(rel))
    else if (entry.name.endsWith('.ts')) out.push(rel)
  }
  return out.sort()
}

/** 括号配平取出文本里每个 `electron.launch(` 调用的完整文本（含外层括号）。 */
function launchCalls(text: string): string[] {
  const out: string[] = []
  let from = 0
  for (;;) {
    const at = text.indexOf(LAUNCH_NEEDLE, from)
    if (at === -1) return out
    const open = at + LAUNCH_NEEDLE.length - 1
    let depth = 0
    for (let j = open; j < text.length; j += 1) {
      const c = text[j]
      if (c === '(') depth += 1
      else if (c === ')') {
        depth -= 1
        if (depth === 0) {
          out.push(text.slice(open, j + 1))
          break
        }
      }
    }
    from = at + LAUNCH_NEEDLE.length
  }
}

function allLaunchCalls(): LaunchCall[] {
  const out: LaunchCall[] = []
  for (const file of listE2eSources()) {
    const text = repoFile(file)
    for (const call of launchCalls(text)) {
      out.push({ file, line: text.slice(0, text.indexOf(call)).split('\n').length, text: call })
    }
  }
  return out
}

/** 取调用对象里的 `timeout: <数字>`（毫秒）；没有时返回 undefined。 */
function launchTimeoutMs(call: string): number | undefined {
  const m = /timeout:\s*([0-9_]+)/.exec(call)
  return m ? Number(m[1].replaceAll('_', '')) : undefined
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1
}

describe('e2e electron.launch 显式超时', () => {
  it('① e2e 全部 electron.launch 调用恰 41 处 / 38 文件，每处都带约定的显式 timeout', () => {
    const calls = allLaunchCalls()
    expect(calls).toHaveLength(41)
    expect(new Set(calls.map((c) => c.file)).size).toBe(38)
    const chatRich = calls.filter((c) => c.file === CHAT_RICH)
    const others = calls.filter((c) => c.file !== CHAT_RICH)
    expect(chatRich).toHaveLength(2)
    expect(others).toHaveLength(39)
    const missing = calls.filter((c) => launchTimeoutMs(c.text) === undefined).map((c) => `${c.file}:${c.line}`)
    expect(missing, '缺显式 timeout 的 electron.launch').toEqual([])
    for (const c of chatRich) {
      expect(c.text, `${c.file}:${c.line}`).toContain('timeout: 45_000')
      expect(c.text, `${c.file}:${c.line}`).not.toContain('timeout: 30_000')
      expect(c.text, `${c.file}:${c.line}`).not.toContain('timeout: 60_000')
    }
    for (const c of others) {
      expect(c.text, `${c.file}:${c.line}`).toContain('timeout: 30_000')
      expect(c.text, `${c.file}:${c.line}`).not.toContain('timeout: 60_000')
    }
  })

  it('② pixel-chat-rich 的 launch 注释已改写，既有超时（120s hook、15s ×7、窗口等待 30s ×2）原样', () => {
    const text = repoFile(CHAT_RICH)
    expect(text).toContain('// electron.launch 45s：Electron 进程启动与握手')
    expect(text).not.toContain('冷缓存 / 高负载下最慢的一步')
    expect(occurrences(text, 'test.setTimeout(120_000)')).toBe(1)
    expect(occurrences(text, 'timeout: 15_000')).toBe(7)
    // 两处既有窗口等待原样：expect.poll「窗口应在 30 秒内出现」与 waitForLoadState('domcontentloaded')。
    expect(occurrences(text, 'timeout: 30_000')).toBe(2)
  })

  it('③ 用例总预算仍是 60s，且每个 launch timeout 都在 10_000–59_999 之间', () => {
    expect(repoFile('playwright.config.ts')).toContain('timeout: 60_000,')
    for (const c of allLaunchCalls()) {
      const ms = launchTimeoutMs(c.text)
      expect(ms, `${c.file}:${c.line} 缺 timeout`).toBeDefined()
      expect(ms, `${c.file}:${c.line}`).toBeGreaterThanOrEqual(10_000)
      expect(ms, `${c.file}:${c.line}`).toBeLessThanOrEqual(59_999)
    }
  })
})
