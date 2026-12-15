#!/usr/bin/env node
// 守卫：扫描省略扩展名的相对 import 在大小写不敏感文件系统（Windows/macOS）上的解析歧义。
// 用法：node scripts/import-case-collisions.mts <目录>...   有歧义即逐行打印并以 1 退出。
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { basename, dirname, extname, join, relative, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const SRC_EXT: string[] = ['.ts', '.tsx', '.mts', '.js', '.jsx', '.mjs', '.cjs']
// TypeScript 与 Vite 的扩展名优先级里 .ts 都排在 .tsx 之前，这正是 Shell.tsx 撞上 shell.ts 的原因。
const RESOLVE_ORDER: string[] = ['', '.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.json']
const SPEC_RE =
  /\bfrom\s*['"]([^'"\n]+)['"]|\bimport\s*\(\s*['"]([^'"\n]+)['"]\s*\)|\bimport\s+['"]([^'"\n]+)['"]|\brequire\s*\(\s*['"]([^'"\n]+)['"]\s*\)/g

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

function walk(dir: string, out: string[]): string[] {
  for (const e of readdirSync(dir)) {
    if (e === 'node_modules' || e.startsWith('.')) continue
    const p = join(dir, e)
    if (statSync(p).isDirectory()) walk(p, out)
    else out.push(p)
  }
  return out
}

/** 区分大小写文件系统（Linux）上的解析结果。 */
function exactTarget(base: string): string | null {
  if (isFile(base)) return base
  for (const ext of RESOLVE_ORDER) if (isFile(base + ext)) return base + ext
  for (const ext of RESOLVE_ORDER) if (isFile(join(base, 'index' + ext))) return join(base, 'index' + ext)
  return null
}

/** 模拟大小写不敏感文件系统：按小写名匹配目录项，返回磁盘上的真实大小写路径。 */
function ciTarget(base: string): string | null {
  let entries: string[]
  try {
    entries = readdirSync(dirname(base))
  } catch {
    return null
  }
  const name = basename(base)
  for (const ext of RESOLVE_ORDER) {
    const want = (name + ext).toLowerCase()
    const hit = entries.find((e) => e.toLowerCase() === want)
    if (hit !== undefined && isFile(join(dirname(base), hit))) return join(dirname(base), hit)
  }
  const dirHit = entries.find((e) => {
    try {
      return statSync(join(dirname(base), e)).isDirectory() && e.toLowerCase() === name.toLowerCase()
    } catch {
      return false
    }
  })
  if (dirHit === undefined) return null
  let sub: string[]
  try {
    sub = readdirSync(join(dirname(base), dirHit))
  } catch {
    return null
  }
  for (const ext of RESOLVE_ORDER) {
    const want = ('index' + ext).toLowerCase()
    const hit = sub.find((e) => e.toLowerCase() === want)
    if (hit !== undefined) return join(dirname(base), dirHit, hit)
  }
  return null
}

/** 返回歧义清单（相对 cwd 的可读文案）。两类：整路径仅大小写不同的文件；省略扩展名的 import 在两种文件系统上解析到不同文件。 */
export function findImportCaseCollisions(roots: string[]): string[] {
  const problems: string[] = []
  const seen = new Map<string, string>()
  for (const root of roots) {
    for (const f of walk(resolve(root), [])) {
      const k = f.toLowerCase()
      const first = seen.get(k)
      if (first !== undefined && first !== f) problems.push(`${relative(process.cwd(), first)} 与 ${relative(process.cwd(), f)} 的路径仅大小写不同`)
      else seen.set(k, f)
      if (!SRC_EXT.includes(extname(f))) continue
      const text = readFileSync(f, 'utf8')
      for (const m of text.matchAll(SPEC_RE)) {
        const spec = m[1] ?? m[2] ?? m[3] ?? m[4] ?? ''
        if (!(spec.startsWith('./') || spec.startsWith('../'))) continue
        const base = resolve(dirname(f), spec)
        const a = exactTarget(base)
        const b = ciTarget(base)
        if (a !== null && b !== null && a !== b) {
          problems.push(`${relative(process.cwd(), f)}: '${spec}' 在 Linux 解析到 ${relative(process.cwd(), a)}，在大小写不敏感文件系统解析到 ${relative(process.cwd(), b)}`)
        }
      }
    }
  }
  return problems
}

const argv1 = process.argv[1]
const isMain = argv1 !== undefined && import.meta.url === pathToFileURL(resolve(argv1)).href
if (isMain) {
  const roots = process.argv.slice(2)
  const problems = roots.length > 0 ? findImportCaseCollisions(roots) : []
  for (const line of problems) console.log(line)
  console.log(`IMPORT_CASE_COLLISIONS=${problems.length}`)
  process.exit(problems.length > 0 ? 1 : 0)
}
