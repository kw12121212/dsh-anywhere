// macOS App 本地化完整性扫描（macos-l10n-a11y）：App 源码中用户可见中文字面量必须经
// I18n.tr 提供双语；注释与豁免清单（诊断载荷等）除外。由 scripts/macos-l10n-check.test.mts
// 在完整回归（npm run test:coverage）中断言零违规，Linux 可运行。

import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

/** 豁免文件（基名）：诊断/日志载荷，不面向界面展示。 */
export const EXEMPT_FILES: readonly string[] = ['CrashReporter.swift']

export interface Violation {
  file: string
  line: number
  literal: string
}

const CJK = /[\u4e00-\u9fff]/
const TR_CALL = /(?:I18n\.tr|\.tr)\s*\($/

/**
 * 全文单遍状态机扫描一个 Swift 源文本，返回未处于 I18n.tr(...) 调用内的顶层中文字面量。
 * 状态：注释（行/块）、字符串（含 \(...) 插值嵌套字符串与 \" 转义）、tr 调用深度（跨行配平）。
 */
export function scanText(text: string): string[] {
  const violations: string[] = []
  const n = text.length
  let i = 0
  let lineStart = 0
  let trDepth = 0 // 未闭合的 I18n.tr( / .tr( 调用数
  while (i < n) {
    const ch = text[i]
    // 行注释
    if (ch === '/' && text[i + 1] === '/') {
      while (i < n && text[i] !== '\n') {
        i += 1
      }
      continue
    }
    // 块注释
    if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < n && !(text[i] === '*' && text[i + 1] === '/')) {
        if (text[i] === '\n') {
          lineStart = i + 1
        }
        i += 1
      }
      i += 2
      continue
    }
    // 字符串字面量
    if (ch === '"') {
      let j = i + 1
      let buf = ''
      let interp = 0
      let closed = false
      while (j < n) {
        const c = text[j]
        if (c === '\\') {
          if (interp === 0 && text[j + 1] === '(') {
            buf += '\\('
            j += 2
            interp += 1
            continue
          }
          buf += text.slice(j, j + 2)
          j += 2
          continue
        }
        if (interp === 0) {
          if (c === '"') {
            closed = true
            j += 1
            break
          }
          buf += c
          j += 1
          continue
        }
        // 插值内：嵌套字符串整段吞掉；括号配平；嵌套 tr 调用计数
        if (c === '"') {
          let k = j + 1
          while (k < n) {
            if (text[k] === '\\') {
              k += 2
              continue
            }
            if (text[k] === '"') {
              break
            }
            k += 1
          }
          buf += text.slice(j, k + 1)
          j = k + 1
          continue
        }
        if (c === '(') {
          interp += 1
        } else if (c === ')') {
          interp -= 1
        }
        buf += c
        j += 1
      }
      if (closed) {
        if (trDepth === 0 && CJK.test(buf)) {
          violations.push(buf)
        }
        i = j
        continue
      }
      i += 1
      continue
    }
    // 代码态：跟踪 tr 调用开闭
    if (ch === '(') {
      const linePrefix = text.slice(Math.max(lineStart, i - 24), i + 1)
      if (TR_CALL.test(linePrefix)) {
        trDepth += 1
      }
      i += 1
      continue
    }
    if (ch === ')') {
      if (trDepth > 0) {
        // tr 调用内的普通嵌套括号：字符串态已整段跳过字符串（含插值），但代码态的
        // 嵌套 "(...)" 会在此被提前减层——I18n.tr 的两个参数均为字符串字面量（本仓
        // 唯一用法），不含代码态嵌套括号；如需支持 tr(非字符串表达式, ...) 需改为
        // 从 "(" 起的配平扫描。
        trDepth -= 1
      }
      i += 1
      continue
    }
    if (ch === '\n') {
      lineStart = i + 1
    }
    i += 1
  }
  return violations
}

/**
 * 兼容旧行级接口：返回带 file/line 的违规清单（行号由字面量起点计算）。
 * 由于 scanText 不返回位置，这里按文件逐「逻辑行组」重扫：直接全文扫，命中时
 * 通过在原文中定位该字面量首次出现行号（足够诊断用途）。
 */
export function scanUnlocalizedChinese(appSourcesDir: string): Violation[] {
  const violations: Violation[] = []
  for (const name of readdirSync(appSourcesDir).sort()) {
    if (!name.endsWith('.swift') || EXEMPT_FILES.includes(name)) {
      continue
    }
    const text = readFileSync(join(appSourcesDir, name), 'utf8')
    const hits = scanText(text)
    for (const lit of hits) {
      const at = text.indexOf(lit)
      const line = at < 0 ? 0 : text.slice(0, at).split('\n').length
      violations.push({ file: name, line, literal: lit })
    }
  }
  return violations
}
