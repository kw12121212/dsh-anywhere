// 未本地化中文扫描脚本的测试（electron-office-readonly-shell t8）：命中即报告、注释与测试文件豁免、
// 双语表缺 en 段算违例、已登记的固定哨兵文本放行。用临时目录做夹具，不碰真实源码。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cjkLines, hasEnglishCounterpart, scan } from './pixel-i18n-scan.mts'

const dirs: string[] = []
function fixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'i18n-scan-'))
  dirs.push(root)
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(join(root, rel, '..'), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  return root
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('cjkLines > 只看非注释行', () => {
  it('注释里的中文不算可见文案', () => {
    const src = ['// 这是注释', '/* 块注释 里的中文 */', 'const a = 1', 'const label = "提交"', 'const b = /* 行内 */ 2'].join('\n')
    expect(cjkLines(src).map((l) => l.line)).toEqual([4])
  })
})

describe('hasEnglishCounterpart > 双语表必须有 en 段', () => {
  it('zh 与 en 都在才算有对应', () => {
    expect(hasEnglishCounterpart('export const T = { zh: { a: "中" }, en: { a: "en" } }')).toBe(true)
    expect(hasEnglishCounterpart('export const T = { zh: { a: "中" } }')).toBe(false)
  })
})

describe('scan > 像素源码目录', () => {
  it('源码里写死中文即报告；测试文件豁免', () => {
    const root = fixture({
      'src/renderer/pixel/a.ts': 'export const bad = "未翻译"\n',
      'src/renderer/pixel/a.test.ts': 'expect(x).toBe("测试断言里的中文不算")\n',
      'src/renderer/pixel/i18n.ts': 'export const T = { zh: { a: "中" }, en: { a: "en" } }\n',
      'src/main/pixel-readonly.ts': 'export const ok = "fine"\n',
      'src/preload/pixel.ts': "return { ok: false, reason: 'not-allowed', error: '该调用不在允许范围内' }\n"
    })
    const { findings } = scan(root)
    expect(findings.map((f) => `${f.file}:${f.line}`)).toEqual(['src/renderer/pixel/a.ts:1'])
  })

  it('双语表缺 en 段算违例', () => {
    const root = fixture({ 'src/renderer/pixel/status.ts': 'export const S = { zh: { a: "中" } }\n' })
    const { findings } = scan(root)
    expect(findings[0]?.text).toContain('缺少 en 段')
  })
})
