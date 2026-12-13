import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DISPLAY_NAME } from '../src/main/app-info'
import {
  APP_COMPANY,
  APP_COPYRIGHT,
  APP_DISPLAY_NAME,
  APP_EXECUTABLE_NAME,
  APP_ID,
  MIN_WINDOWS_VERSION,
  WINDOWS_RUNTIME_ID,
  buildWindowsApp,
  parseArgs,
  resolveWindowsTar,
  sha256File,
  type CommandRunner
} from './windows-package.mts'

const tempDirs: string[] = []

function makeTempDir(prefix = 'dsh-win-pkg-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function setupFakeRepo(options: { version?: string; withIcon?: boolean; withProject?: boolean } = {}): {
  repoRoot: string
  outDir: string
} {
  const root = makeTempDir()
  const repoRoot = join(root, 'repo')
  const outDir = join(root, 'out')

  mkdirSync(join(repoRoot, 'build'), { recursive: true })
  mkdirSync(join(repoRoot, 'windows', 'App'), { recursive: true })

  if (options.version !== undefined) {
    writeFileSync(join(repoRoot, 'package.json'), JSON.stringify({ name: 'dsh-anywhere', version: options.version }), 'utf8')
  }
  if (options.withIcon !== false) {
    writeFileSync(join(repoRoot, 'build', 'icon.ico'), Buffer.from('ico-dummy-bytes'))
  }
  if (options.withProject !== false) {
    writeFileSync(join(repoRoot, 'windows', 'App', 'Dsh.App.csproj'), '<Project />', 'utf8')
  }

  return { repoRoot, outDir }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
})

describe('windows-package', () => {
  it('应用身份与目标平台常量保持原生经典版 DSH Anywhere', () => {
    expect(APP_DISPLAY_NAME).toBe('DSH Anywhere')
    expect(APP_ID).toBe('work.keepwriting.dsh-anywhere')
    expect(APP_COMPANY).toBe('Keepwriting')
    expect(APP_COPYRIGHT).toBe('© 2026 Keepwriting')
    expect(APP_EXECUTABLE_NAME).toBe('DshAnywhere.exe')
    expect(WINDOWS_RUNTIME_ID).toBe('win-x64')
    expect(MIN_WINDOWS_VERSION).toBe('10.0.17763.0')
  })

  it('parseArgs 支持默认输出路径、--out 并拒绝非法参数', () => {
    const fallback = resolve('/tmp/default-win-out')
    expect(parseArgs([], fallback)).toEqual({ outDir: fallback })
    expect(parseArgs(['--out', '/tmp/custom-win-out'], fallback)).toEqual({ outDir: resolve('/tmp/custom-win-out') })
    expect(() => parseArgs(['--unknown', '1'], fallback)).toThrow(/无法识别/)
    expect(() => parseArgs(['--out'], fallback)).toThrow(/无法识别/)
  })

  it('非 Windows 平台拒绝执行', () => {
    const { repoRoot, outDir } = setupFakeRepo({ version: '1.10.0' })
    expect(() =>
      buildWindowsApp({
        repoRoot,
        outDir,
        platform: 'linux',
        runner: () => ({ status: 0, stdout: '', stderr: '' })
      })
    ).toThrow(/win32/)
  })

  it('package.json 版本缺失或非 x.y.z 时报错退出', () => {
    const missing = setupFakeRepo()
    expect(() => buildWindowsApp({ repoRoot: missing.repoRoot, outDir: missing.outDir, platform: 'win32' })).toThrow()

    const invalid = setupFakeRepo({ version: 'dev' })
    expect(() => buildWindowsApp({ repoRoot: invalid.repoRoot, outDir: invalid.outDir, platform: 'win32' })).toThrow(/x\.y\.z/)
  })

  it('缺少 build/icon.ico 或 Dsh.App.csproj 时报错退出', () => {
    const noIcon = setupFakeRepo({ version: '1.10.0', withIcon: false })
    expect(() => buildWindowsApp({ repoRoot: noIcon.repoRoot, outDir: noIcon.outDir, platform: 'win32' })).toThrow(/icon\.ico/)

    const noProj = setupFakeRepo({ version: '1.10.0', withProject: false })
    expect(() => buildWindowsApp({ repoRoot: noProj.repoRoot, outDir: noProj.outDir, platform: 'win32' })).toThrow(/Dsh\.App\.csproj/)
  })

  it('dotnet publish 失败、未产出 exe 或未产出 zip 时报错退出', () => {
    const { repoRoot, outDir } = setupFakeRepo({ version: '1.10.0' })
    expect(() =>
      buildWindowsApp({
        repoRoot,
        outDir,
        platform: 'win32',
        runner: () => ({ status: 1, stdout: '', stderr: 'msbuild failed' })
      })
    ).toThrow(/msbuild failed/)

    expect(() =>
      buildWindowsApp({
        repoRoot,
        outDir,
        platform: 'win32',
        runner: () => ({ status: 0, stdout: '', stderr: '' })
      })
    ).toThrow(/未找到发布产物可执行文件/)

    expect(() =>
      buildWindowsApp({
        repoRoot,
        outDir,
        platform: 'win32',
        runner: (cmd, args) => {
          if (cmd === 'dotnet') {
            const outIdx = args.indexOf('-o')
            writeFileSync(join(args[outIdx + 1], APP_EXECUTABLE_NAME), Buffer.from('MZ-placeholder'))
          }
          return { status: 0, stdout: '', stderr: '' }
        }
      })
    ).toThrow(/未生成归档文件/)
  })

  it('成功执行 dotnet publish、打包 zip 并写入两空格格式 .sha256', () => {
    const { repoRoot, outDir } = setupFakeRepo({ version: '1.10.0' })
    const calls: Array<{ command: string; args: string[] }> = []
    const zipBytes = Buffer.from('PK-win-native-zip-payload')

    const runner: CommandRunner = (command, args) => {
      calls.push({ command, args })
      if (command === 'dotnet') {
        const outIdx = args.indexOf('-o')
        const publishDir = args[outIdx + 1]
        writeFileSync(join(publishDir, APP_EXECUTABLE_NAME), Buffer.from('MZ-fake-exe'))
      }
      if (command.toLowerCase().endsWith('tar.exe')) {
        const fIdx = args.indexOf('-f')
        writeFileSync(args[fIdx + 1], zipBytes)
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    const result = buildWindowsApp({ repoRoot, outDir, platform: 'win32', runner })

    expect(result.version).toBe('1.10.0')
    expect(result.publishDir).toBe(join(outDir, 'app'))
    expect(result.executablePath).toBe(join(outDir, 'app', 'DshAnywhere.exe'))
    expect(result.zipPath).toBe(join(outDir, 'dsh-anywhere_1.10.0_windows_native_x64.zip'))
    expect(result.sha256Path).toBe(`${result.zipPath}.sha256`)

    expect(calls.map((c) => c.command)).toEqual(['dotnet', resolveWindowsTar()])
    expect(calls[0].args).toContain('publish')
    expect(calls[0].args).toContain('win-x64')
    expect(calls[0].args).toContain('--self-contained')
    expect(calls[0].args).toContain('-p:Platform=x64')
    expect(calls[1].args).toEqual(['-a', '-c', '-f', result.zipPath, '-C', result.publishDir, '.'])

    const expectedHash = createHash('sha256').update(zipBytes).digest('hex')
    expect(sha256File(result.zipPath)).toBe(expectedHash)
    expect(existsSync(result.sha256Path)).toBe(true)
    expect(readFileSync(result.sha256Path, 'utf8')).toBe(`${expectedHash}  dsh-anywhere_1.10.0_windows_native_x64.zip\n`)
  })
})
