// 未本地化中文扫描（tech/pixel-office-exceptions 的 a11y-i18n-accepted-per-change：
// Electron 像素版自 electron-office-readonly-shell 起建立扫描并随完整回归运行）。
//
// 扫描范围：像素渲染页目录与主进程、preload 的像素模块。命中 CJK 统一表意文字即报告；
// 唯一允许出现中文的是中英双语文案表（i18n.ts 与 status.ts）——那里的中文必须与 en 段同在。
//
// 用法：node scripts/pixel-i18n-scan.mts            扫描，命中即非零退出（没有 --write）
//       node scripts/pixel-i18n-scan.mts -h|--help  打印用法（无副作用）

import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

const ROOTS = ['src/renderer/pixel', 'src/main/pixel-readonly.ts', 'src/main/pixel-channels.ts', 'src/main/pixel-ipc.ts', 'src/preload/pixel.ts']
/** 双语文案表：中文只能出现在这些文件里，且必须有 en 段。 */
const BILINGUAL = new Set(['src/renderer/pixel/i18n.ts', 'src/renderer/pixel/status.ts'])
/**
 * 允许的固定哨兵文本：electron-office-connect 评审通过的既有基线，不因本扫描改动已评审代码。
 * 这些串不随语言切换——它们是安全边界的固定应答（未登记端点、非本地发送方），不是界面文案。
 */
const ALLOWED_LITERAL_LINES: Record<string, string[]> = {
  'src/preload/pixel.ts': ["error: '该调用不在允许范围内'"],
  'src/main/pixel-ipc.ts': ["const REJECTED = '拒绝来自非本地页面或参数无效的请求'"]
}
const CJK = /[\u4e00-\u9fff]/

const USAGE = `用法：node scripts/pixel-i18n-scan.mts
  扫描像素办公室源码里的未本地化中文；命中即非零退出。没有 --write。`

export interface ScanFinding {
  file: string
  line: number
  text: string
}

/** 取文件里所有含 CJK 的非注释行（注释不是可见文案）。 */
export function cjkLines(source: string): { line: number; text: string }[] {
  const out: { line: number; text: string }[] = []
  const lines = source.split('\n')
  let inBlockComment = false
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i]
    if (inBlockComment) {
      const end = line.indexOf('*/')
      if (end === -1) continue
      line = line.slice(end + 2)
      inBlockComment = false
    }
    for (;;) {
      const block = line.indexOf('/*')
      const slash = line.indexOf('//')
      if (block !== -1 && (slash === -1 || block < slash)) {
        const end = line.indexOf('*/', block + 2)
        if (end === -1) {
          inBlockComment = true
          line = line.slice(0, block)
          break
        }
        line = line.slice(0, block) + line.slice(end + 2)
        continue
      }
      if (slash !== -1) line = line.slice(0, slash)
      break
    }
    if (CJK.test(line)) out.push({ line: i + 1, text: line.trim() })
  }
  return out
}

/** 双语表：文件内必须同时有 zh 与 en 两个语言段。 */
export function hasEnglishCounterpart(source: string): boolean {
  return /\ben:\s*\{/.test(source) && /\bzh:\s*\{/.test(source)
}

export function scan(root: string): { findings: ScanFinding[]; scanned: number } {
  const findings: ScanFinding[] = []
  let scanned = 0
  const check = (rel: string): void => {
    const source = readFileSync(join(root, rel), 'utf8')
    scanned++
    if (BILINGUAL.has(rel)) {
      if (!hasEnglishCounterpart(source)) findings.push({ file: rel, line: 1, text: '双语文案表缺少 en 段' })
      return
    }
    if (/\.test\.tsx?$/.test(rel)) return // 测试夹具与断言不是可见文案
    const allowed = ALLOWED_LITERAL_LINES[rel] ?? []
    for (const hit of cjkLines(source)) {
      if (allowed.some((a) => hit.text.includes(a))) continue // 已登记的固定哨兵文本
      findings.push({ file: rel, line: hit.line, text: hit.text })
    }
  }
  for (const rel of ROOTS) {
    const full = join(root, rel)
    if (!statSync(full, { throwIfNoEntry: false })?.isDirectory()) {
      if (statSync(full, { throwIfNoEntry: false }) !== undefined) check(rel)
      continue
    }
    // 目录只扫一层（像素页是平铺的）
    for (const name of readdirSync(full).sort()) {
      if (name.endsWith('.ts') || name.endsWith('.tsx')) check(`${rel}/${name}`)
    }
  }
  return { findings, scanned }
}

export function main(argv: string[]): number {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log(USAGE)
    return 0
  }
  const { findings, scanned } = scan(join(import.meta.dirname, '..'))
  if (findings.length === 0) {
    console.log(`未本地化中文扫描通过（扫描 ${scanned} 个文件）`)
    return 0
  }
  console.error(`未本地化中文：${findings.length} 处（扫描 ${scanned} 个文件）`)
  for (const f of findings) console.error(`  ${f.file}:${f.line}  ${f.text.slice(0, 80)}`)
  return 1
}

if (process.argv[1] === new URL(import.meta.url).pathname) {
  process.exit(main(process.argv.slice(2)))
}
