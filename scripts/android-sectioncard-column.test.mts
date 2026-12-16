// 安卓共享分组卡片结构断言（fix-android-sectioncard-overlap）：
// Material3 Surface 的 content 容器是 Box（多子项会叠放在同一原点），而 SectionCard 被
// SchedulePages / SecretsPage / ImPages / ModelProviderPages / ConnectorPages 等页面直接
// 用于纵向排列多个子项（如日程页同一分组的多个任务），这些子项若都直接放进 Surface 就会
// 全部叠压。SectionCard 必须用 Column 承载 content，让多个直接子项纵向堆叠。
// Android :app 没有 Compose 单测环境，本测试按项目既有 scripts/*.test.mts 做法锁定端侧结构契约。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const settingsUi = join(repoRoot, 'android/app/src/main/kotlin/work/keepwriting/dshanywhere/ui/components/SettingsUi.kt')
const read = (path: string): string => readFileSync(path, 'utf8').replaceAll('\r\n', '\n')

/** 从 `fun SectionCard(` 起按花括号配对切出函数体（含外层函数声明）。 */
function sectionCardSource(src: string): string {
  const start = src.indexOf('fun SectionCard(')
  expect(start, 'missing fun SectionCard(').toBeGreaterThanOrEqual(0)
  let depth = 0
  let started = false
  for (let i = start; i < src.length; i++) {
    const ch = src[i]
    if (ch === '{') {
      depth += 1
      started = true
    } else if (ch === '}') {
      depth -= 1
      if (started && depth === 0) return src.slice(start, i + 1)
    }
  }
  throw new Error('unterminated SectionCard body')
}

describe('SectionCard 多子项纵向堆叠（fix-android-sectioncard-overlap）', () => {
  it('SectionCard 的 Surface content 由 Column 承载并调用 content()，避免 Box 把多个子项叠在同一位置', () => {
    const src = read(settingsUi)
    const body = sectionCardSource(src)
    expect(body, 'SectionCard 必须保留 Surface 容器').toContain('Surface(')
    const col = body.search(/Column\s*\(/)
    expect(col, 'SectionCard 的 content 必须由 Column 承载，多个直接子项才能纵向堆叠').toBeGreaterThanOrEqual(0)
    // 按括号配对找到 Column(...) 的右括号（参数里允许 Modifier.fillMaxWidth() 这类嵌套括号），
    // 再断言其后紧跟的 lambda 块直接承载 content()。
    let depth = 0
    let close = -1
    for (let i = body.indexOf('(', col); i < body.length; i++) {
      if (body[i] === '(') depth += 1
      else if (body[i] === ')') {
        depth -= 1
        if (depth === 0) {
          close = i
          break
        }
      }
    }
    expect(close, 'unterminated Column(...)').toBeGreaterThan(0)
    expect(body.slice(close + 1), 'Column 的 lambda 必须直接承载 content()').toMatch(/^\s*\{\s*content\(\)\s*\}/)
  })

  it('SectionCard 不得把 content() 直接放在 Surface 的 content lambda 里（Box 会叠放子项）', () => {
    const src = read(settingsUi)
    const body = sectionCardSource(src)
    const surfaceAt = body.indexOf('Surface(')
    const contentAt = body.indexOf('content()')
    const columnAt = body.search(/Column\s*\(/)
    expect(surfaceAt, 'missing Surface(').toBeGreaterThanOrEqual(0)
    expect(contentAt, 'missing content()').toBeGreaterThanOrEqual(0)
    expect(columnAt, 'missing Column in SectionCard').toBeGreaterThanOrEqual(0)
    expect(columnAt, 'Column 必须包在 content() 外（先 Column 再 content）').toBeLessThan(contentAt)
  })
})
