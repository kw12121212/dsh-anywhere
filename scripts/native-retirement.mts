#!/usr/bin/env node
// 守卫：原生 Windows / macOS 桌面端（desktop-native-retire）退役后，仓库里不得再出现对其工程、脚本、
// 工作流 job、发版步骤与工具链命令的引用；旧原生安装包的资产名只允许出现在按类白名单里。
// 用法：node scripts/native-retirement.mts   逐行打印残留引用，末行 NATIVE_REFERENCES=<n>，n 大于 0 以 1 退出。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

export type ReferenceClass = 'engineering' | 'legacy-asset'

export interface NativePattern {
  cls: ReferenceClass
  what: string
  re: RegExp
}

/** path 为仓库相对路径；以 / 结尾表示目录前缀。 */
export interface AllowRule {
  path: string
  classes: ReferenceClass[]
}

/** engineering：任何文件都不得再引用；legacy-asset：旧原生安装包资产名，只在白名单里放行。 */
export const NATIVE_PATTERNS: NativePattern[] = [
  { cls: 'engineering', what: '原生工程目录', re: /(?<![A-Za-z0-9_-])(windows|macos)\// },
  { cls: 'engineering', what: '原生脚本', re: /\bscripts\/(windows-installer|windows-package|windows-release|macos-package|macos-release|macos-l10n-check)\.mts\b/ },
  { cls: 'engineering', what: '原生工作流 job 或 artifact 名', re: /\bpackage-(windows-installer|macos-native)\b|\bdsh-anywhere-(windows-installer|macos-native)\b/ },
  { cls: 'engineering', what: '原生发版步骤', re: /\bsync-(windows|macos)\b/ },
  { cls: 'engineering', what: '原生工具链', re: /\bswift (test|build)\b|\bdotnet (test|build|publish)\b|['"](swift|dotnet)['"]|setup-(dotnet|swift)/ },
  { cls: 'engineering', what: '原生 npm 入口', re: /\bdist:win-installer\b|\bdist:mac(?![:a-z-])/ },
  { cls: 'engineering', what: '原生产物目录', re: /\b(macos-native|windows-installer)\// },
  { cls: 'legacy-asset', what: '旧原生安装包资产名', re: /\bdsh-anywhere_/ },
]

/**
 * 白名单：守卫测试自身的夹具按设计含有全部八类引用，「断言缺席」的测试必须点名被禁之物
 * （workflows.test.mts 两类、release.test.mts 仅遗留资产名），都按精确路径放行；android/ 是里程碑级零改动硬门禁
 * （其更新检查测试拿原生资产名当反例夹具、spike 结论文档是历史记录），两类都放行；
 * 其余文件只放行遗留资产名；engineering 类在守卫测试自身、workflows.test.mts 与 android/ 之外没有任何放行。
 */
export const DEFAULT_ALLOWLIST: AllowRule[] = [
  { path: 'scripts/native-retirement.test.mts', classes: ['engineering', 'legacy-asset'] },
  { path: 'scripts/workflows.test.mts', classes: ['engineering', 'legacy-asset'] },
  { path: 'scripts/release.test.mts', classes: ['legacy-asset'] },
  { path: 'android/', classes: ['engineering', 'legacy-asset'] },
  { path: 'tools/diagserve/updates.go', classes: ['legacy-asset'] },
  { path: 'tools/diagserve/updates_test.go', classes: ['legacy-asset'] },
  { path: 'tools/diagfix/RUNBOOK.md', classes: ['legacy-asset'] },
  { path: 'scripts/android-release.test.mts', classes: ['legacy-asset'] },
  { path: 'scripts/office-release.test.mts', classes: ['legacy-asset'] },
  { path: 'src/main/office-dist.test.ts', classes: ['legacy-asset'] },
  { path: 'src/main/office-update.test.ts', classes: ['legacy-asset'] },
]

/** 守卫不覆盖的范围：strict 制品由 delta 退役与归档后门禁负责。 */
export function isOutOfScope(path: string): boolean {
  return path.startsWith('.strict-spec-driven/')
}

function ruleMatches(rule: AllowRule, path: string): boolean {
  return rule.path.endsWith('/') ? path.startsWith(rule.path) : path === rule.path
}

function allowedClasses(path: string, allowlist: AllowRule[]): Set<ReferenceClass> {
  const out = new Set<ReferenceClass>()
  for (const rule of allowlist) if (ruleMatches(rule, path)) for (const c of rule.classes) out.add(c)
  return out
}

function clip(s: string, n: number): string {
  const t = s.trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}

/** 返回残留引用清单。files 为相对 root 的路径；未被放行的命中逐行上报。 */
export function findNativeReferences(root: string, files: string[], allowlist: AllowRule[] = DEFAULT_ALLOWLIST): string[] {
  const problems: string[] = []
  for (const rel of files) {
    if (isOutOfScope(rel)) continue
    let text: string
    try {
      text = readFileSync(resolve(root, rel), 'utf8')
    } catch {
      continue
    }
    if (text.includes('\u0000')) continue
    const ok = allowedClasses(rel, allowlist)
    const lines = text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      for (const p of NATIVE_PATTERNS) {
        if (p.re.test(lines[i]) && !ok.has(p.cls)) {
          problems.push(`${rel}:${i + 1}: [${p.cls === 'engineering' ? '工程' : '遗留资产'}] ${p.what}：${clip(lines[i], 120)}`)
          break
        }
      }
    }
  }
  return problems
}

/** git 跟踪文件清单（相对 root）。注意只含已跟踪文件：新文件要先提交才会被守卫看到。 */
export function trackedFiles(root: string): string[] {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return out.split('\u0000').filter((f) => f.length > 0)
}

const argv1 = process.argv[1]
const isMain = argv1 !== undefined && import.meta.url === pathToFileURL(resolve(argv1)).href
if (isMain) {
  const problems = findNativeReferences(process.cwd(), trackedFiles(process.cwd()))
  for (const line of problems) console.log(line)
  console.log(`NATIVE_REFERENCES=${problems.length}`)
  process.exit(problems.length > 0 ? 1 : 0)
}
