// 四端 DS-Bot / DSH 已测基线一致性断言（diagfix-cooldown-version-check）。
// diagfix 的 readRepoBaselines 从这四端源码解析基线；任一处漂移都会让 09:30 日报的
// 版本匹配检查降级为「无法判定」。本测试在回归门里直接比对四端常量：不一致即红，
// 让漂移在合并前就暴露，而不是等到次日的诊断日报。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

function repoFile(...segments: string[]): string {
  return readFileSync(join(repoRoot, ...segments), 'utf8').replaceAll('\r\n', '\n')
}

/** 从源码文本里按「常量名 = 字面量」取值；取不到返回 null（由用例报出端名）。 */
function constant(source: string, name: string): string | null {
  // 覆盖 Kotlin `val X = "…"` / TS `export const X = '…'` / Swift `static let x = "…"` / C# `const string X = "…"`
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const re = new RegExp(`(?:val|let|const)\\s+(?:string\\s+)?${escaped}\\s*=\\s*["']([^"']+)["']`, 'm')
  const m = re.exec(source)
  return m === null ? null : m[1]
}

interface Baseline {
  platform: string
  file: string
  dsBot: string | null
  dsh: string | null
}

function readBaselines(): Baseline[] {
  return [
    {
      platform: 'android',
      file: 'android/core/src/main/kotlin/work/keepwriting/core/DsbotVersions.kt',
      dsBot: constant(repoFile('android/core/src/main/kotlin/work/keepwriting/core/DsbotVersions.kt'), 'BASELINE_DS_BOT'),
      dsh: constant(repoFile('android/core/src/main/kotlin/work/keepwriting/core/DsbotVersions.kt'), 'BASELINE_DSH'),
    },
    {
      platform: 'electron',
      file: 'src/main/dsbot/hello.ts',
      dsBot: constant(repoFile('src/main/dsbot/hello.ts'), 'BASELINE_DS_BOT'),
      dsh: constant(repoFile('src/main/dsbot/hello.ts'), 'BASELINE_DSH'),
    },
    {
      platform: 'macos',
      file: 'macos/Core/Sources/DshCore/DsbotVersions.swift',
      dsBot: constant(repoFile('macos/Core/Sources/DshCore/DsbotVersions.swift'), 'baselineDsBot'),
      dsh: constant(repoFile('macos/Core/Sources/DshCore/DsbotVersions.swift'), 'baselineDsh'),
    },
    {
      platform: 'windows',
      file: 'windows/Core/Dsh.Core/DsbotHello.cs',
      dsBot: constant(repoFile('windows/Core/Dsh.Core/DsbotHello.cs'), 'BaselineDsBot'),
      dsh: constant(repoFile('windows/Core/Dsh.Core/DsbotHello.cs'), 'BaselineDsh'),
    },
  ]
}

describe('四端 DS-Bot / DSH 已测基线一致性', () => {
  const baselines = readBaselines()

  it('四端基线文件都能解析出两个常量', () => {
    for (const b of baselines) {
      expect(b.dsBot, `${b.platform} 的 DS-Bot 基线常量应能从 ${b.file} 解析`).not.toBeNull()
      expect(b.dsh, `${b.platform} 的 DSH 基线常量应能从 ${b.file} 解析`).not.toBeNull()
    }
  })

  it('四端 DS-Bot 基线完全一致', () => {
    // 只比取值：每端都必须等于 android 端的值（与 diagfix readRepoBaselines 同一基准端）
    for (const b of baselines) {
      expect(b.dsBot, `${b.platform} 的 DS-Bot 基线与 android 不一致`).toBe(baselines[0].dsBot)
    }
  })

  it('四端 DSH 基线完全一致', () => {
    for (const b of baselines) {
      expect(b.dsh, `${b.platform} 的 DSH 基线与 android 不一致`).toBe(baselines[0].dsh)
    }
  })

  it('基线取值是合法语义化版本（与 diagfix 的比较器同一口径）', () => {
    // 与 tools/diagfix/versioncheck.go 的 semverParts 对齐：三段数值 + 可选预发布段 + 可选构建元数据
    const semver = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/
    for (const b of baselines) {
      expect(b.dsBot, `${b.platform} BASELINE_DS_BOT`).toMatch(semver)
      expect(b.dsh, `${b.platform} BASELINE_DSH`).toMatch(semver)
    }
  })
})
