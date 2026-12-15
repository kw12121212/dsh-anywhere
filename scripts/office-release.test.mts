// office-release 单测：以假 Runner 与临时目录锁定前置失败、SHA256SUMS 交叉核对、五件复制与 latest.json 合并。
// 只用临时目录，绝不读写真实自托管更新数据（~/.local/share/dsh-diagserve/updates）。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { officeArtifactNames } from '../src/main/office-dist.ts'
import { parseSha256Sums, spawnRunner, syncOfficeRelease, type Runner } from './office-release.mts'
import { readPackageVersion } from './package-version.mts'

// 脚本从 package.json 读版本，测试夹具必须用同一来源。
const VERSION = readPackageVersion(join(import.meta.dirname, '..', 'package.json'))
const NAMES = officeArtifactNames(VERSION)
const ASSETS = [NAMES.windows, NAMES.macosDmg, NAMES.macosZip, NAMES.linuxAppImage, NAMES.linuxDeb]

const tempDirs: string[] = []
function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

function sha256Of(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

/** 成功路径的假 Runner：git 干净、HEAD 在 tag、Release 存在、gh release download 把五件与 SHA256SUMS 写进 downloadDir。 */
function goodRunner(files: Record<string, Buffer>, sums: string, calls: string[] = []): Runner {
  return (command, args, opts) => {
    calls.push(`${command} ${args.join(' ')}`)
    if (command === 'git' && args[0] === 'status') return { status: 0, stdout: '', stderr: '' }
    if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'abc123\n', stderr: '' }
    if (command === 'gh' && args[0] === 'release' && args[1] === 'view') return { status: 0, stdout: JSON.stringify({ tagName: `v${VERSION}` }), stderr: '' }
    if (command === 'gh' && args[0] === 'release' && args[1] === 'download') {
      const dest = opts?.cwd
      const dirArg = args[args.indexOf('-D') + 1]
      const target = dirArg ?? dest
      if (target === undefined) return { status: 1, stdout: '', stderr: 'no -D' }
      for (const [name, body] of Object.entries(files)) writeFileSync(join(target, name), body)
      writeFileSync(join(target, 'SHA256SUMS'), sums)
      return { status: 0, stdout: '', stderr: '' }
    }
    return { status: 0, stdout: '', stderr: '' }
  }
}

interface Fixture {
  updatesDir: string
  downloadDir: string
  files: Record<string, Buffer>
  sums: string
}

/** 真实形态的 SHA256SUMS：按 release.yml 的 (cd dist && shasum -a 256 ./* > SHA256SUMS) 产出，行形如「<hex>  ./<文件名>」。 */
function makeFixture(overrides: Record<string, Buffer> = {}): Fixture {
  const updatesDir = tempDir('office-release-updates-')
  const downloadDir = tempDir('office-release-download-')
  const files: Record<string, Buffer> = {
    [NAMES.windows]: Buffer.from('windows-setup'),
    [NAMES.macosDmg]: Buffer.from('macos-dmg'),
    [NAMES.macosZip]: Buffer.from('macos-zip'),
    [NAMES.linuxAppImage]: Buffer.from('linux-appimage'),
    [NAMES.linuxDeb]: Buffer.from('linux-deb'),
    ...overrides
  }
  // 与真实 shasum 输出一致：两个空格 + ./ + 文件名
  const sums = ASSETS.map((name) => `${sha256Of(files[name])}  ./${name}`).join('\n') + '\n'
  return { updatesDir, downloadDir, files, sums }
}

function run(fixture: Fixture, runnerOverrides?: Partial<Parameters<typeof syncOfficeRelease>[0]>, calls: string[] = []): ReturnType<typeof syncOfficeRelease> {
  return syncOfficeRelease({
    skipPreconditions: false,
    runner: goodRunner(fixture.files, fixture.sums, calls),
    updatesDir: fixture.updatesDir,
    downloadDir: fixture.downloadDir,
    ...runnerOverrides
  })
}

function existingManifest(): Record<string, unknown> {
  return {
    version_name: '1.18.0',
    version_code: 11800,
    sha256: 'a'.repeat(64),
    size: 11,
    windows: { version: '1.18.0', installer: 'dsh-anywhere_1.18.0_windows_amd64_installer.exe', sha256: 'b'.repeat(64), size: 22 },
    macos: { version: '1.18.0', zip: 'dsh-anywhere_1.18.0_macos_universal.zip', sha256: 'c'.repeat(64), size: 33 }
  }
}

describe('office-release', () => {
  it('office-release 前置失败：工作区不干净', () => {
    const f = makeFixture()
    const dirty: Runner = (command, args) =>
      command === 'git' && args[0] === 'status' ? { status: 0, stdout: ' M x', stderr: '' } : goodRunner(f.files, f.sums)(command, args)
    expect(() => syncOfficeRelease({ runner: dirty, updatesDir: f.updatesDir, downloadDir: f.downloadDir })).toThrow(/工作区不干净/)
    expect(existsSync(join(f.updatesDir, 'latest.json'))).toBe(false)
  })

  it('office-release 前置失败：HEAD 不在 v<version> tag 提交上', () => {
    const f = makeFixture()
    let n = 0
    const offTag: Runner = (command, args) => {
      if (command === 'git' && args[0] === 'rev-parse') {
        n++
        return { status: 0, stdout: n === 1 ? 'tagsha\n' : 'other\n', stderr: '' }
      }
      return goodRunner(f.files, f.sums)(command, args)
    }
    expect(() => syncOfficeRelease({ runner: offTag, updatesDir: f.updatesDir, downloadDir: f.downloadDir })).toThrow(new RegExp(`HEAD 不在 v${VERSION.replace(/\\./g, '\\.')} tag`))
  })

  it('office-release 前置失败：GitHub Release 不存在', () => {
    const f = makeFixture()
    const noRelease: Runner = (command, args) =>
      command === 'gh' && args[1] === 'view' ? { status: 1, stdout: '', stderr: 'not found' } : goodRunner(f.files, f.sums)(command, args)
    expect(() => syncOfficeRelease({ runner: noRelease, updatesDir: f.updatesDir, downloadDir: f.downloadDir })).toThrow(new RegExp(`GitHub Release v${VERSION.replace(/\\./g, '\\.')} 不存在`))
  })

  it('office-release 前置失败：DSH_UPDATES_DIR 未设置或目录不存在', () => {
    const f = makeFixture()
    expect(() =>
      syncOfficeRelease({ runner: goodRunner(f.files, f.sums), env: {}, updatesDir: undefined, downloadDir: f.downloadDir })
    ).toThrow(/DSH_UPDATES_DIR 未设置/)
    expect(() =>
      syncOfficeRelease({ runner: goodRunner(f.files, f.sums), env: { DSH_UPDATES_DIR: join(tmpdir(), 'office-release-nowhere') }, updatesDir: undefined, downloadDir: f.downloadDir })
    ).toThrow(/DSH_UPDATES_DIR 目录不存在/)
  })

  it('office-release 前置失败：gh release download 失败', () => {
    const f = makeFixture()
    const dlFails: Runner = (command, args) =>
      command === 'gh' && args[1] === 'download' ? { status: 1, stdout: '', stderr: 'boom' } : goodRunner(f.files, f.sums)(command, args)
    expect(() => syncOfficeRelease({ runner: dlFails, updatesDir: f.updatesDir, downloadDir: f.downloadDir })).toThrow(/下载 Release 资产失败/)
  })

  it('office-release 下载目录缺文件即失败', () => {
    const f = makeFixture()
    const missing: Record<string, Buffer> = { ...f.files }
    delete missing[NAMES.macosZip]
    expect(() => syncOfficeRelease({ skipPreconditions: true, runner: spawnRunner, updatesDir: f.updatesDir, downloadDir: f.downloadDir })).toThrow(/下载目录缺少/)
    // 直接准备缺文件的下载目录（skipPreconditions 不跑 gh）
    for (const [name, body] of Object.entries(missing)) writeFileSync(join(f.downloadDir, name), body)
    writeFileSync(join(f.downloadDir, 'SHA256SUMS'), f.sums)
    expect(() => syncOfficeRelease({ skipPreconditions: true, runner: spawnRunner, updatesDir: f.updatesDir, downloadDir: f.downloadDir })).toThrow(new RegExp(`下载目录缺少 ${NAMES.macosZip.replace(/\./g, '\\.')}`))
  })

  it('office-release SHA256SUMS 缺行即失败', () => {
    const f = makeFixture()
    const sums = ASSETS.filter((n) => n !== NAMES.linuxDeb).map((name) => `${sha256Of(f.files[name])}  ./${name}`).join('\n') + '\n'
    for (const [name, body] of Object.entries(f.files)) writeFileSync(join(f.downloadDir, name), body)
    writeFileSync(join(f.downloadDir, 'SHA256SUMS'), sums)
    expect(() => syncOfficeRelease({ skipPreconditions: true, runner: spawnRunner, updatesDir: f.updatesDir, downloadDir: f.downloadDir })).toThrow(/SHA256SUMS 缺少/)
    expect(existsSync(join(f.updatesDir, NAMES.linuxDeb))).toBe(false)
  })

  it('office-release 实算 sha256 与 SHA256SUMS 不符即失败且不落盘', () => {
    const f = makeFixture()
    const tampered = Buffer.from('tampered-windows-setup')
    const files = { ...f.files, [NAMES.windows]: tampered }
    // SHA256SUMS 仍声明原始哈希
    for (const [name, body] of Object.entries(files)) writeFileSync(join(f.downloadDir, name), body)
    writeFileSync(join(f.downloadDir, 'SHA256SUMS'), f.sums)
    expect(() => syncOfficeRelease({ skipPreconditions: true, runner: spawnRunner, updatesDir: f.updatesDir, downloadDir: f.downloadDir })).toThrow(/实算 sha256/)
    expect(existsSync(join(f.updatesDir, NAMES.windows))).toBe(false)
    expect(existsSync(join(f.updatesDir, 'latest.json'))).toBe(false)
  })

  it('office-release 成功路径：五件复制到更新目录，latest.json 三条目含 version、file、sha256、size', () => {
    const f = makeFixture()
    const calls: string[] = []
    const result = run(f, {}, calls)
    for (const name of ASSETS) {
      expect(readFileSync(join(f.updatesDir, name)).equals(f.files[name])).toBe(true)
    }
    const manifest = JSON.parse(readFileSync(join(f.updatesDir, 'latest.json'), 'utf8')) as Record<string, Record<string, unknown>>
    expect(manifest['office-windows']).toEqual({ version: VERSION, file: NAMES.windows, sha256: sha256Of(f.files[NAMES.windows]), size: f.files[NAMES.windows].length })
    expect(manifest['office-macos']).toEqual({ version: VERSION, file: NAMES.macosZip, sha256: sha256Of(f.files[NAMES.macosZip]), size: f.files[NAMES.macosZip].length })
    expect(manifest['office-linux']).toEqual({ version: VERSION, file: NAMES.linuxAppImage, sha256: sha256Of(f.files[NAMES.linuxAppImage]), size: f.files[NAMES.linuxAppImage].length })
    expect(result['office-linux'].version).toBe(VERSION)
    // 命令序列：git status → git rev-parse tag → git rev-parse HEAD → gh release view → gh release download
    expect(calls.filter((c) => !c.startsWith('gh release download'))).toEqual([
      'git status --porcelain',
      `git rev-parse v${VERSION}^{commit}`,
      'git rev-parse HEAD',
      `gh release view v${VERSION} --json tagName`
    ])
    const download = calls.find((c) => c.startsWith('gh release download'))
    expect(download).toContain(`-p ${NAMES.windows}`)
    expect(download).toContain('-p SHA256SUMS')
  })

  it('office-release 合并保留：Android 顶层字段与 windows、macos 子对象逐字相等', () => {
    const f = makeFixture()
    const before = existingManifest()
    writeFileSync(join(f.updatesDir, 'latest.json'), `${JSON.stringify(before, null, 2)}\n`)
    run(f)
    const after = JSON.parse(readFileSync(join(f.updatesDir, 'latest.json'), 'utf8')) as Record<string, unknown>
    for (const key of Object.keys(before)) {
      expect(after[key]).toEqual(before[key])
    }
    expect(Object.keys(after).filter((k) => k.startsWith('office-')).sort()).toEqual(['office-linux', 'office-macos', 'office-windows'])
  })

  it('office-release latest.json 已存在但不是合法 JSON 即失败且原文件字节不变', () => {
    const f = makeFixture()
    const broken = '{ this is not json'
    writeFileSync(join(f.updatesDir, 'latest.json'), broken)
    expect(() => run(f)).toThrow(/不是合法 JSON/)
    expect(readFileSync(join(f.updatesDir, 'latest.json'), 'utf8')).toBe(broken)
  })

  it('office-release 原子写入：latest.json 落盘后无 .tmp 残片', () => {
    const f = makeFixture()
    run(f)
    expect(readdirSync(f.updatesDir).filter((n) => n.endsWith('.tmp'))).toEqual([])
    expect(existsSync(join(f.updatesDir, 'latest.json'))).toBe(true)
  })

  it('office-release parseSha256Sums：三种行形态（./ 前缀、*./ 二进制模式、无前缀）', () => {
    const h1 = 'a'.repeat(64)
    const h2 = 'b'.repeat(64)
    const h3 = 'c'.repeat(64)
    const content = [`${h1}  ./dsh-office_${VERSION}_linux_amd64.deb`, `${h2} *./dsh-office_${VERSION}_windows_amd64_setup.exe`, `${h3}  dsh-office_${VERSION}_macos_universal.zip`].join('\n')
    const map = parseSha256Sums(content)
    expect(map.size).toBe(3)
    expect(map.get(`dsh-office_${VERSION}_linux_amd64.deb`)).toBe(h1)
    expect(map.get(`dsh-office_${VERSION}_windows_amd64_setup.exe`)).toBe(h2)
    expect(map.get(`dsh-office_${VERSION}_macos_universal.zip`)).toBe(h3)
  })

  it('office-release parseSha256Sums：哈希归一为小写、非法行忽略、空串返回空 Map', () => {
    const upper = 'A'.repeat(64)
    const map = parseSha256Sums(`${upper}  ./x.bin\nnot-a-hash  ./y.bin\n\n${'d'.repeat(64)}  ./z.bin`)
    expect(map.get('x.bin')).toBe(upper.toLowerCase())
    expect(map.has('y.bin')).toBe(false)
    expect(map.get('z.bin')).toBe('d'.repeat(64))
    expect(parseSha256Sums('').size).toBe(0)
  })

  it('office-release 成功路径的 SHA256SUMS 与真实 shasum -a 256 ./* 输出逐字节一致', () => {
    // 复刻 release.yml：(cd dist && shasum -a 256 ./* > SHA256SUMS)，行形如「<hex>  ./<文件名>」
    const f = makeFixture()
    const dist = tempDir('office-release-dist-')
    for (const [name, body] of Object.entries(f.files)) writeFileSync(join(dist, name), body)
    // 经 shell 让 ./* 按 release.yml 的真实写法展开
    const sums = spawnSync('shasum', ['-a', '256', './*'], { cwd: dist, encoding: 'utf8', shell: true })
    expect(sums.status).toBe(0)
    expect(sums.stdout).toContain('  ./')
    for (const name of ASSETS) {
      expect(sums.stdout).toContain(`  ./${name}`)
    }
    // 把真实输出喂给导出的解析函数
    const map = parseSha256Sums(sums.stdout)
    for (const name of ASSETS) {
      expect(map.get(name)).toBe(sha256Of(f.files[name]))
    }
  })
})
