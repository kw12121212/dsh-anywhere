import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readLegacyHarnessUrl } from './legacy-import'

const dirs: string[] = []
function makeDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'dsh-legacy-'))
  dirs.push(d)
  return d
}

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()!
    rmSync(d, { recursive: true, force: true })
  }
})

describe('legacy-import（旧 dsh-anywhere 配置只读导入）', () => {
  it('提取合法 harnessUrl，不修改旧目录且不返回 cookie/会话/窗口状态', () => {
    const legacy = makeDir()
    const cfgPath = join(legacy, 'config.json')
    const original = JSON.stringify({
      harnessURL: 'https://dsh.example.com/',
      cookies: 'secret=1',
      windowState: { width: 1200 }
    })
    writeFileSync(cfgPath, original, 'utf8')

    const res = readLegacyHarnessUrl([join(legacy, 'missing'), legacy])
    expect(res).toEqual({ harnessUrl: 'https://dsh.example.com/', sourcePath: cfgPath })
    expect(readFileSync(cfgPath, 'utf8')).toBe(original)
  })

  it('忽略损坏 JSON 与非法 URL', () => {
    const d1 = makeDir()
    writeFileSync(join(d1, 'config.json'), '{bad json', 'utf8')
    const d2 = makeDir()
    writeFileSync(join(d2, 'config.json'), JSON.stringify({ harnessURL: 'javascript:alert(1)' }), 'utf8')
    expect(readLegacyHarnessUrl([d1, d2])).toBeNull()
  })
})
