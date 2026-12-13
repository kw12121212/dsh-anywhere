import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * 合法豁免名单：仅放测试与校验夹具专用模块，禁止与待接线名单混写。
 */
export const EXEMPT_TEST_HELPERS: readonly string[] = [
  'src/main/scene/testkit.ts',
  'src/main/scene/tokens.ts'
]

/**
 * 待接线名单：尚未轮到的 14 个孤儿模块。
 * 后续每条 change 归档时必须删掉自己接通的文件；已可达仍在名单内必报红。
 */
export const PENDING_WIRING: readonly string[] = [
  'src/renderer/pixel/ApprovalDock.tsx',
  'src/renderer/pixel/approvals.ts',
  'src/main/pixel-offline.ts',
  'src/renderer/pixel/sound.ts',
  'src/renderer/pixel/manage-bots.ts',
  'src/renderer/pixel/manage-agents.ts',
  'src/renderer/pixel/manage-memory.ts',
  'src/renderer/pixel/manage-browser.ts',
  'src/renderer/pixel/settings-models.ts',
  'src/renderer/pixel/settings-integrations.ts',
  'src/renderer/pixel/settings-prefs.ts',
  'src/main/legacy-import.ts',
  'src/main/office-update.ts',
  'src/main/office-dist.ts'
]

function toPosix(p: string): string {
  return p.replace(/\\/g, '/')
}

/**
 * 从 electron.vite.config.ts 的 rollupOptions.input 与 HTML 的 <script src> 动态推导全部生产入口。
 */
export function deriveEntryPoints(rootDir: string): string[] {
  const cfgPath = join(rootDir, 'electron.vite.config.ts')
  const cfg = readFileSync(cfgPath, 'utf8')
  const entries = new Set<string>()
  const inputRe = /resolve\(\s*__dirname\s*,\s*['"]([^'"]+)['"]\s*\)/g
  let m: RegExpExecArray | null
  while ((m = inputRe.exec(cfg)) !== null) {
    const rel = m[1]
    if (!rel.startsWith('src/')) {
      continue
    }
    if (rel.endsWith('.html')) {
      const htmlAbs = join(rootDir, rel)
      const html = readFileSync(htmlAbs, 'utf8')
      const scriptRe = /<script[^>]+src=['"]([^'"]+)['"]/g
      let sm: RegExpExecArray | null
      while ((sm = scriptRe.exec(html)) !== null) {
        const scriptSrc = sm[1]
        if (scriptSrc.startsWith('http://') || scriptSrc.startsWith('https://')) {
          continue
        }
        const resolvedAbs = resolve(dirname(htmlAbs), scriptSrc.replace(/^\//, ''))
        entries.add(toPosix(relative(rootDir, resolvedAbs)))
      }
    } else if (rel.endsWith('.ts') || rel.endsWith('.tsx')) {
      entries.add(toPosix(rel))
    }
  }
  return [...entries].sort()
}

function walkSourceFiles(dir: string, rootDir: string, out: string[]): void {
  if (!existsSync(dir)) {
    return
  }
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name)
    const st = statSync(abs)
    if (st.isDirectory()) {
      walkSourceFiles(abs, rootDir, out)
      continue
    }
    if (!name.endsWith('.ts') && !name.endsWith('.tsx')) {
      continue
    }
    if (name.endsWith('.test.ts') || name.endsWith('.test.tsx') || name.endsWith('.d.ts')) {
      continue
    }
    out.push(toPosix(relative(rootDir, abs)))
  }
}

function extractRelativeSpecifiers(code: string): string[] {
  const specs: string[] = []
  const patterns = [
    /(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\s+from\s+)?['"](\.[^'"]+)['"]/g,
    /import\(\s*['"](\.[^'"]+)['"]\s*\)/g
  ]
  for (const re of patterns) {
    let m: RegExpExecArray | null
    while ((m = re.exec(code)) !== null) {
      specs.push(m[1])
    }
  }
  return specs
}

function resolveModuleFile(fromAbs: string, spec: string): string | null {
  const base = resolve(dirname(fromAbs), spec)
  const stripped = base.replace(/\.(?:js|mjs|cjs)$/, '')
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${stripped}.ts`,
    `${stripped}.tsx`,
    join(base, 'index.ts'),
    join(base, 'index.tsx')
  ]
  for (const c of candidates) {
    if (existsSync(c) && statSync(c).isFile() && (extname(c) === '.ts' || extname(c) === '.tsx')) {
      return c
    }
  }
  return null
}

export interface ReachabilityOptions {
  rootDir: string
  entries?: readonly string[]
  exempt?: readonly string[]
  pending?: readonly string[]
}

export interface ReachabilityReport {
  ok: boolean
  entries: string[]
  totalFiles: number
  reachableCount: number
  unlistedOrphans: string[]
  stalePending: string[]
  missingListed: string[]
}

export function scanReachability(opts: ReachabilityOptions): ReachabilityReport {
  const rootDir = resolve(opts.rootDir)
  const entries = [...(opts.entries ?? deriveEntryPoints(rootDir))].sort()
  const exemptSet = new Set(opts.exempt ?? EXEMPT_TEST_HELPERS)
  const pendingSet = new Set(opts.pending ?? PENDING_WIRING)

  const allFiles: string[] = []
  walkSourceFiles(join(rootDir, 'src'), rootDir, allFiles)
  allFiles.sort()
  const allSet = new Set(allFiles)

  const reachable = new Set<string>()
  const queue: string[] = []
  for (const e of entries) {
    if (existsSync(join(rootDir, e))) {
      reachable.add(e)
      queue.push(e)
    }
  }

  while (queue.length > 0) {
    const cur = queue.shift()!
    const abs = join(rootDir, cur)
    const code = readFileSync(abs, 'utf8')
    for (const spec of extractRelativeSpecifiers(code)) {
      const targetAbs = resolveModuleFile(abs, spec)
      if (!targetAbs) {
        continue
      }
      const rel = toPosix(relative(rootDir, targetAbs))
      if (!rel.startsWith('src/') || rel.endsWith('.d.ts')) {
        continue
      }
      if (!reachable.has(rel)) {
        reachable.add(rel)
        queue.push(rel)
      }
    }
  }

  const unlistedOrphans: string[] = []
  for (const f of allFiles) {
    if (!reachable.has(f) && !exemptSet.has(f) && !pendingSet.has(f)) {
      unlistedOrphans.push(f)
    }
  }

  const stalePending: string[] = []
  for (const f of [...pendingSet].sort()) {
    if (reachable.has(f)) {
      stalePending.push(f)
    }
  }

  const missingListed: string[] = []
  for (const f of [...new Set([...exemptSet, ...pendingSet])].sort()) {
    if (!allSet.has(f)) {
      missingListed.push(f)
    }
  }

  const ok = unlistedOrphans.length === 0 && stalePending.length === 0 && missingListed.length === 0
  return {
    ok,
    entries,
    totalFiles: allFiles.length,
    reachableCount: reachable.size,
    unlistedOrphans,
    stalePending,
    missingListed
  }
}

export function formatReport(report: ReachabilityReport): string {
  if (report.ok) {
    return `入口可达性扫描通过（入口 ${report.entries.length} 个，可达 ${report.reachableCount}/${report.totalFiles}）`
  }
  const lines: string[] = ['入口可达性扫描失败：']
  if (report.unlistedOrphans.length > 0) {
    lines.push(`  未登记孤儿模块（${report.unlistedOrphans.length} 个）：`)
    for (const f of report.unlistedOrphans) {
      lines.push(`    - ${f}`)
    }
  }
  if (report.stalePending.length > 0) {
    lines.push(`  已可达但仍留在待接线名单（${report.stalePending.length} 个，必须清理）：`)
    for (const f of report.stalePending) {
      lines.push(`    - ${f}`)
    }
  }
  if (report.missingListed.length > 0) {
    lines.push(`  名单中不存在的文件（${report.missingListed.length} 个）：`)
    for (const f of report.missingListed) {
      lines.push(`    - ${f}`)
    }
  }
  return lines.join('\n')
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const rootDir = resolve(dirname(fileURLToPath(import.meta.url)), '..')
  const report = scanReachability({ rootDir })
  if (report.ok) {
    console.log(formatReport(report))
    process.exit(0)
  } else {
    console.error(formatReport(report))
    process.exit(1)
  }
}
