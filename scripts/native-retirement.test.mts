// 守卫测试：全仓零残留（退役完成前为红，由收尾删除任务转绿）；夹具用例证明八类模式都能被抓到、白名单按类放行而不是按文件放行。
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_ALLOWLIST, NATIVE_PATTERNS, findNativeReferences, trackedFiles } from './native-retirement.mts'

const dirs: string[] = []
afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop()
    if (d) rmSync(d, { recursive: true, force: true })
  }
})

/** 每行恰好先命中一个模式：八行对应八类。 */
const FIXTURE_LINES: string[] = [
  'macos/Core 是纯 Foundation 包',
  'node scripts/windows-installer.mts',
  'job: package-macos-native',
  '--step sync-windows',
  'swift test',
  'npm run dist:win-installer',
  'upload dist/windows-installer/',
  'dsh-anywhere_1.18.0_windows_amd64_installer.exe',
]

function whatOf(line: string): string {
  const m = /\] (.+?)：/.exec(line)
  return m === null ? line : m[1]
}

function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), 'native-retire-'))
  dirs.push(root)
  writeFileSync(join(root, 'notes.md'), FIXTURE_LINES.join('\n') + '\n')
  writeFileSync(join(root, 'legacy.txt'), 'dsh-anywhere_1.18.0_macos_universal.zip\n')
  mkdirSync(join(root, 'android', 'core'), { recursive: true })
  writeFileSync(join(root, 'android', 'core', 'UpdateCheckTest.kt'), 'assertNull(pickApk(listOf("dsh-anywhere_1.0.1_windows_amd64_installer.exe")))\n')
  mkdirSync(join(root, '.strict-spec-driven', 'tech'), { recursive: true })
  writeFileSync(join(root, '.strict-spec-driven', 'tech', 'x.yaml'), 'command: swift test\n')
  writeFileSync(join(root, 'blob.bin'), 'a\u0000b windows/App\n')
  return root
}

describe('原生桌面退役守卫', () => {
  it('全仓已跟踪文件里没有对原生 Windows / macOS 工程的引用，旧资产名只在白名单里', () => {
    expect(findNativeReferences(process.cwd(), trackedFiles(process.cwd()))).toEqual([])
  })

  it('夹具：八类模式逐个能被抓到，带文件与行号', () => {
    const root = fixture()
    const hits = findNativeReferences(root, ['notes.md'])
    expect(hits).toHaveLength(FIXTURE_LINES.length)
    expect(new Set(hits.map(whatOf))).toEqual(new Set(NATIVE_PATTERNS.map((p) => p.what)))
    expect(hits[0]).toContain('notes.md:1: [工程] 原生工程目录：')
  })

  it('夹具：遗留资产名默认上报，白名单按类放行而不是按文件放行', () => {
    const root = fixture()
    expect(findNativeReferences(root, ['legacy.txt'])).toHaveLength(1)
    expect(whatOf(findNativeReferences(root, ['legacy.txt'])[0])).toBe('旧原生安装包资产名')
    expect(findNativeReferences(root, ['legacy.txt'], [{ path: 'legacy.txt', classes: ['legacy-asset'] }])).toEqual([])
    // 只放行遗留资产名的规则，不能让同一文件里的工程类引用蒙混过关：八行里只有旧资产名一行被放行，其余七行照常上报
    const kept = findNativeReferences(root, ['notes.md'], [{ path: 'notes.md', classes: ['legacy-asset'] }])
    expect(kept).toHaveLength(FIXTURE_LINES.length - 1)
    expect(kept.every((h) => h.includes('[工程]'))).toBe(true)
    expect(kept.some((h) => h.includes('[遗留资产]'))).toBe(false)
  })

  it('夹具：目录前缀规则、strict 制品与二进制文件不纳入扫描', () => {
    const root = fixture()
    const files = ['android/core/UpdateCheckTest.kt', '.strict-spec-driven/tech/x.yaml', 'blob.bin']
    // 空白名单：android 夹具里的旧资产名上报 1 处；strict 制品与二进制文件本就不扫
    expect(findNativeReferences(root, files, [])).toHaveLength(1)
    // 默认白名单按目录前缀放行 android/ 的两类引用
    expect(findNativeReferences(root, files)).toEqual([])
    expect(findNativeReferences(root, ['notes.md'], DEFAULT_ALLOWLIST)).toHaveLength(FIXTURE_LINES.length)
  })
})
