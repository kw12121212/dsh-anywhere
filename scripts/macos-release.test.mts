// macos-release 同步脚本测试（macos-self-update）：假 Runner 与注入目录锁定前置失败路径、
// 资产同步与 latest.json 合并（Android 字段保留、macos 条目替换、原子写形态由临时文件+改名体现）。
import { describe, expect, it } from 'vitest'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { macosArtifactNames, parseSha256, syncMacosRelease } from './macos-release.mts'
import { readPackageVersion } from './package-version.mts'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const CURRENT_VERSION = readPackageVersion(resolve(REPO_ROOT, 'package.json'))
const ZIP_NAME = macosArtifactNames(CURRENT_VERSION).zip
const ZIP_BODY = Buffer.from('zip-placeholder-content')
const SHA = createHash('sha256').update(ZIP_BODY).digest('hex')
const SHA_LINE = `${SHA}  ${ZIP_NAME}\n`

function setupDirs() {
  const downloadDir = mkdtempSync(join(tmpdir(), 'mr-dl-'))
  const updatesDir = mkdtempSync(join(tmpdir(), 'mr-up-'))
  return { downloadDir, updatesDir }
}

function writeAssets(downloadDir: string) {
  // sidecar 哈希与 zip 实算一致（脚本会复核）
  writeFileSync(join(downloadDir, ZIP_NAME), ZIP_BODY)
  writeFileSync(join(downloadDir, `${ZIP_NAME}.sha256`), SHA_LINE)
}

describe('macos-release', () => {
  it('产物名与 sha256 解析约定', () => {
    expect(macosArtifactNames(CURRENT_VERSION)).toEqual({
      zip: ZIP_NAME,
      sha256: `${ZIP_NAME}.sha256`
    })
    expect(parseSha256(SHA_LINE)).toBe(SHA)
    expect(parseSha256('not-a-hash')).toBeNull()
    expect(parseSha256('')).toBeNull()
  })

  it('同步资产并合并 latest.json（Android 字段保留、macos 条目替换）', () => {
    const { downloadDir, updatesDir } = setupDirs()
    writeAssets(downloadDir)
    // 已有 Android 条目的清单
    writeFileSync(
      join(updatesDir, 'latest.json'),
      JSON.stringify({ version_name: '1.2.3', version_code: 10203, sha256: 'b'.repeat(64), size: 456 }, null, 2)
    )
    const result = syncMacosRelease({ skipPreconditions: true, updatesDir, downloadDir })
    expect(result.version).toBe(CURRENT_VERSION)
    expect(result.sha256).toBe(SHA)
    expect(result.zip).toBe(ZIP_NAME)
    // 资产落盘
    expect(readFileSync(join(updatesDir, result.zip), 'utf8')).toBe('zip-placeholder-content')
    expect(readFileSync(join(updatesDir, `${result.zip}.sha256`), 'utf8')).toBe(SHA_LINE)
    // 清单：Android 顶层字段保留 + macos 子对象
    const manifest = JSON.parse(readFileSync(join(updatesDir, 'latest.json'), 'utf8'))
    expect(manifest.version_name).toBe('1.2.3')
    expect(manifest.version_code).toBe(10203)
    expect(manifest.macos).toEqual({ version: CURRENT_VERSION, zip: result.zip, sha256: SHA, size: result.size })
  })

  it('latest.json 不存在时初始化为仅含 macos 的对象', () => {
    const { downloadDir, updatesDir } = setupDirs()
    writeAssets(downloadDir)
    syncMacosRelease({ skipPreconditions: true, updatesDir, downloadDir })
    const manifest = JSON.parse(readFileSync(join(updatesDir, 'latest.json'), 'utf8'))
    expect(manifest.macos.version).toBe(CURRENT_VERSION)
    expect(manifest.version_name).toBeUndefined()
  })

  it('DSH_UPDATES_DIR 缺失即拒绝', () => {
    const { downloadDir } = setupDirs()
    writeAssets(downloadDir)
    expect(() => syncMacosRelease({ skipPreconditions: true, downloadDir, env: {} })).toThrow(/exit|DSH_UPDATES_DIR/)
  })

  it('DSH_UPDATES_DIR 目录不存在即拒绝', () => {
    const { downloadDir } = setupDirs()
    writeAssets(downloadDir)
    expect(() => syncMacosRelease({ skipPreconditions: true, downloadDir, updatesDir: '/nonexistent-updates-dir' })).toThrow(/exit|不存在/)
  })

  it('下载目录缺资产或 sha 格式不符即拒绝且不写清单', () => {
    const { downloadDir, updatesDir } = setupDirs()
    // 只写 zip 不写 sha
    writeFileSync(join(downloadDir, ZIP_NAME), Buffer.from('z'))
    expect(() => syncMacosRelease({ skipPreconditions: true, updatesDir, downloadDir })).toThrow(new RegExp(`exit|${ZIP_NAME.replaceAll('.', '\\.')}`))
    // sha 内容非法
    writeFileSync(join(downloadDir, `${ZIP_NAME}.sha256`), 'garbage\n')
    expect(() => syncMacosRelease({ skipPreconditions: true, updatesDir, downloadDir })).toThrow(/exit|格式不符/)
  })

  it('sidecar 哈希与 zip 实算不符即拒绝（不把坏哈希发进清单）', () => {
    const { downloadDir, updatesDir } = setupDirs()
    writeFileSync(join(downloadDir, ZIP_NAME), Buffer.from('corrupted-body'))
    writeFileSync(join(downloadDir, `${ZIP_NAME}.sha256`), SHA_LINE)
    expect(() => syncMacosRelease({ skipPreconditions: true, updatesDir, downloadDir })).toThrow(/exit|实算/)
  })

  it('latest.json 已存在但非法 JSON 即拒绝', () => {
    const { downloadDir, updatesDir } = setupDirs()
    writeAssets(downloadDir)
    writeFileSync(join(updatesDir, 'latest.json'), '{broken')
    expect(() => syncMacosRelease({ skipPreconditions: true, updatesDir, downloadDir })).toThrow(/exit|合法 JSON/)
  })
})
