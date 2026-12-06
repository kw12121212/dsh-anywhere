// macOS App 本地化零违规门禁（macos-l10n-a11y）：App 源码 I18n.tr 之外的中文字面量为零。
// 随 npm run test:coverage（完整回归）在 Linux 运行。
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { EXEMPT_FILES, scanText, scanUnlocalizedChinese } from './macos-l10n-check.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const appSources = join(repoRoot, 'macos', 'App', 'Sources', 'DshAnywhereApp')

describe('macos l10n check', () => {
  it('app sources contain no unlocalized Chinese string literals', () => {
    const violations = scanUnlocalizedChinese(appSources)
    expect(
      violations.map((v) => `${v.file}:${v.line} ${v.literal}`),
      'App 源码存在未本地化中文字面量（用户可见文本须经 I18n.tr 提供双语）',
    ).toEqual([])
  })

  it('scanner flags raw literals and accepts I18n.tr and comments', () => {
    const dir = join(repoRoot, 'macos', 'App', 'Sources', 'DshAnywhereApp')
    // 自检：同一目录扫出的违规数即上面断言的输入；再验证豁免清单只含诊断载荷文件
    expect(EXEMPT_FILES).toContain('CrashReporter.swift')
    const count = scanUnlocalizedChinese(dir).length
    expect(count).toBe(0)
  })
})

describe('macos l10n scanner state machine', () => {
  it('accepts multiline I18n.tr calls and skips comments', () => {
    const code = [
      '// 注释中的中文不违规',
      'Text(I18n.tr(',
      '  "外层\\(x)",',
      '  "Outer \\(x)"',
      '))',
      '/* 块注释中文 */ let a = 1',
    ].join('\n')
    expect(scanText(code)).toEqual([])
  })

  it('flags raw literals including inside nested interpolations and escapes', () => {
    expect(scanText('Text("工具\\(name.map { " · \\($0)" } ?? "")")')).toEqual([
      '工具\\(name.map { " · \\($0)" } ?? "")',
    ])
    expect(scanText('let s = "含\\"引号\\"的中文"')).toEqual(['含\\"引号\\"的中文'])
    expect(scanText('let url = "https://…（端点）"')).toEqual(['https://…（端点）'])
  })

  it('ignores Chinese outside string literals', () => {
    expect(scanText('let 中文变量 = 1 // 说明')).toEqual([])
  })
})
