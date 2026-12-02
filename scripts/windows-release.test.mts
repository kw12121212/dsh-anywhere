// windows-release 同步脚本测试（windows-self-update）：假 Runner 与注入目录锁定前置失败路径、
// 下载命令序列、sha256 实算复核与 latest.json 合并（Android 顶层字段与 macos 子对象均保留）。
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { readPackageVersion } from './package-version.mts'
import { installerArtifactNames } from './windows-installer.mts'
import { parseSha256, syncWindowsRelease, type Runner } from './windows-release.mts'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CURRENT_VERSION = readPackageVersion(resolve(REPO_ROOT, 'package.json'))
const { installer: INSTALLER_NAME, sha256: SHA_NAME } = installerArtifactNames(CURRENT_VERSION)
const INSTALLER_BODY = Buffer.from('MZ-fake-installer-binary')
const SHA = createHash('sha256').update(INSTALLER_BODY).digest('hex')
const SHA_LINE = `${SHA}  ${INSTALLER_NAME}\n`

const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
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

function writeAssets(dir: string): void {
  writeFileSync(join(dir, INSTALLER_NAME), INSTALLER_BODY)
  writeFileSync(join(dir, SHA_NAME), SHA_LINE)
}

describe('windows-release', () => {
  it('sha256 解析约定', () => {
    expect(parseSha256(SHA_LINE)).toBe(SHA)
    expect(parseSha256('not-a-hash')).toBeNull()
    expect(parseSha256('')).toBeNull()
  })

  it('全流程经假 Runner 锁定前置校验 -> gh download -> 同步 -> 保留 Android 与 macos 合并 latest.json', () => {
    const updatesDir = makeTempDir('wr-up-')
    const downloadDir = makeTempDir('wr-dl-')
    writeFileSync(
      join(updatesDir, 'latest.json'),
      JSON.stringify(
        {
          version_name: '1.9.0',
          version_code: 10900,
          sha256: 'b'.repeat(64),
          size: 456,
          macos: {
            version: '1.10.0',
            zip: 'dsh-anywhere_1.10.0_macos_universal.zip',
            sha256: 'c'.repeat(64),
            size: 789
          }
        },
        null,
        2
      )
    )

    const calls: Array<{ command: string; args: string[] }> = []
    const runner: Runner = (command, args) => {
      calls.push({ command, args })
      if (command === 'git' && args[0] === 'status') return { status: 0, stdout: '', stderr: '' }
      if (command === 'git' && args[0] === 'rev-parse') return { status: 0, stdout: 'deadbeef\n', stderr: '' }
      if (command === 'gh' && args[0] === 'release' && args[1] === 'view') {
        return { status: 0, stdout: `{"tagName":"v${CURRENT_VERSION}"}`, stderr: '' }
      }
      if (command === 'gh' && args[0] === 'release' && args[1] === 'download') {
        const idx = args.indexOf('-D')
        const target = args[idx + 1]!
        writeAssets(target)
        return { status: 0, stdout: '', stderr: '' }
      }
      return { status: 1, stdout: '', stderr: 'unexpected' }
    }

    const result = syncWindowsRelease({ runner, updatesDir, downloadDir })
    expect(result).toEqual({
      version: CURRENT_VERSION,
      installer: INSTALLER_NAME,
      sha256: SHA,
      size: INSTALLER_BODY.length
    })
    expect(calls.map((c) => `${c.command} ${c.args[0]}`)).toEqual([
      'git status',
      'git rev-parse',
      'git rev-parse',
      'gh release',
      'gh release'
    ])

    // 资产落盘
    expect(readFileSync(join(updatesDir, INSTALLER_NAME))).toEqual(INSTALLER_BODY)
    expect(readFileSync(join(updatesDir, SHA_NAME), 'utf8')).toBe(SHA_LINE)

    // latest.json 同时保留 Android 顶层字段、macos 子对象，并写入 windows 子对象
    const manifest = JSON.parse(readFileSync(join(updatesDir, 'latest.json'), 'utf8'))
    expect(manifest.version_name).toBe('1.9.0')
    expect(manifest.version_code).toBe(10900)
    expect(manifest.macos.zip).toBe('dsh-anywhere_1.10.0_macos_universal.zip')
    expect(manifest.windows).toEqual(result)
  })

  it('工作区不干净或 HEAD 不在 tag 上时立即拒绝', () => {
    const updatesDir = makeTempDir('wr-up-')
    const dirtyRunner: Runner = (command, args) => {
      if (command === 'git' && args[0] === 'status') return { status: 0, stdout: ' M package.json\n', stderr: '' }
      return { status: 0, stdout: '', stderr: '' }
    }
    expect(() => syncWindowsRelease({ runner: dirtyRunner, updatesDir })).toThrow(/工作区不干净/)

    const wrongHeadRunner: Runner = (command, args) => {
      if (command === 'git' && args[0] === 'status') return { status: 0, stdout: '', stderr: '' }
      if (command === 'git' && args[1] === 'HEAD') return { status: 0, stdout: 'aaaa\n', stderr: '' }
      return { status: 0, stdout: 'bbbb\n', stderr: '' }
    }
    expect(() => syncWindowsRelease({ runner: wrongHeadRunner, updatesDir })).toThrow(/HEAD 不在/)
  })

  it('DSH_UPDATES_DIR 缺失或目录不存在即拒绝', () => {
    const downloadDir = makeTempDir('wr-dl-')
    writeAssets(downloadDir)
    expect(() => syncWindowsRelease({ skipPreconditions: true, downloadDir, env: {} })).toThrow(/DSH_UPDATES_DIR 未设置/)
    expect(() =>
      syncWindowsRelease({ skipPreconditions: true, downloadDir, updatesDir: join(downloadDir, 'missing') })
    ).toThrow(/目录不存在/)
  })

  it('sidecar 哈希与实算不符、格式错误或 latest.json 非法均拒绝', () => {
    const updatesDir = makeTempDir('wr-up-')
    const downloadDir = makeTempDir('wr-dl-')

    writeFileSync(join(downloadDir, INSTALLER_NAME), Buffer.from('corrupted'))
    writeFileSync(join(downloadDir, SHA_NAME), SHA_LINE)
    expect(() => syncWindowsRelease({ skipPreconditions: true, updatesDir, downloadDir })).toThrow(/实算 sha256/)

    writeAssets(downloadDir)
    writeFileSync(join(downloadDir, SHA_NAME), 'bad-sha\n')
    expect(() => syncWindowsRelease({ skipPreconditions: true, updatesDir, downloadDir })).toThrow(/格式不符/)

    writeAssets(downloadDir)
    writeFileSync(join(updatesDir, 'latest.json'), '{not-json')
    expect(() => syncWindowsRelease({ skipPreconditions: true, updatesDir, downloadDir })).toThrow(/合法 JSON/)
  })
})
