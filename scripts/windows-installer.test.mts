import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  APP_DISPLAY_NAME,
  INSTALL_DIR_NAME,
  UNINSTALL_DISPLAY_NAME,
  buildInstaller,
  installerArtifactNames,
  renderIss,
  sha256File,
  type Runner
} from './windows-installer.mts'

const tempDirs: string[] = []

function makeTempDir(prefix = 'dsh-win-inst-'): string {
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

describe('windows-installer', () => {
  it('产物命名沿用 packaging 约定（dsh-anywhere_<版本>_windows_amd64_installer.exe + .sha256）', () => {
    const names = installerArtifactNames('1.10.0')
    expect(names.installer).toBe('dsh-anywhere_1.10.0_windows_amd64_installer.exe')
    expect(names.sha256).toBe('dsh-anywhere_1.10.0_windows_amd64_installer.exe.sha256')
  })

  it('renderIss 注入版本、按用户安装、快捷方式、卸载项、Electron 检测与静默兼容', () => {
    const outDir = makeTempDir()
    const iss = renderIss({ version: '1.10.0', outputDir: outDir, stagingDir: join(outDir, 'staging') })
    expect(iss).toContain('AppVersion=1.10.0')
    expect(iss).toContain('PrivilegesRequired=lowest')
    expect(iss).toContain('{localappdata}\\Programs\\' + INSTALL_DIR_NAME)
    expect(iss).toContain(`Name: "{group}\\${APP_DISPLAY_NAME}"`)
    expect(iss).toContain(`UninstallDisplayName=${UNINSTALL_DISPLAY_NAME}`)
    expect(iss).toContain('OutputBaseFilename=dsh-anywhere_1.10.0_windows_amd64_installer')
    // Electron 卸载检测提示（含 GUID 与 appId 两条注册表键，静默安装时跳过弹窗）
    expect(iss).toContain('not WizardSilent')
    expect(iss).toContain('Uninstall\\{77E5C1D3-1F6A-4C1F-91C2-E01E5E4C0D6A}')
    expect(iss).toContain('Uninstall\\work.keepwriting.dsh-anywhere')
    expect(iss).toContain('卸载旧版')
    // 静默安装由 Inno Setup 内建 /VERYSILENT 支持；postinstall 带 skipifsilent 保证静默不弹运行
    expect(iss).toContain('skipifsilent')
  })

  it('buildInstaller 串联 publish -> iscc -> sha256（假 Runner 锁定序列与落盘）', () => {
    const root = makeTempDir()
    const outDir = join(root, 'dist', 'windows-installer')
    writeFileSync(join(root, 'package.json'), JSON.stringify({ version: '1.10.0' }), 'utf8')
    // 预置 build/icon.ico（脚本要求存在）
    mkdirSync(join(root, 'build'), { recursive: true })
    writeFileSync(join(root, 'build', 'icon.ico'), Buffer.from('ico-dummy'))

    const calls: Array<{ command: string; args: string[] }> = []
    const runner: Runner = (command, args) => {
      calls.push({ command, args })
      if (command === 'dotnet') {
        const outIdx = args.indexOf('-o')
        const publishDir = args[outIdx + 1]!
        // 模拟 publish 创建目录并落盘可执行文件
        mkdirSync(publishDir, { recursive: true })
        writeFileSync(join(publishDir, 'DshAnywhere.exe'), Buffer.from('MZ-fake'))
      }
      if (command === 'iscc') {
        // 模拟 iscc 产出安装程序（从 .iss 里读 OutputBaseFilename）
        const issText = readFileSync(args[0]!, 'utf8')
        const base = issText.match(/OutputBaseFilename=(.+)/)?.[1]?.trim()
        expect(base).toBe('dsh-anywhere_1.10.0_windows_amd64_installer')
        writeFileSync(join(outDir, `${base}.exe`), Buffer.from('installer-payload'))
      }
      return { status: 0, stdout: '', stderr: '' }
    }

    const result = buildInstaller({ runner, repoRoot: root, outDir })

    expect(result.installerPath.endsWith('dsh-anywhere_1.10.0_windows_amd64_installer.exe')).toBe(true)
    expect(calls[0]!.command).toBe('dotnet')
    expect(calls[0]!.args).toContain('publish')
    expect(calls.filter((c) => c.command === 'dotnet')).toHaveLength(1)
    expect(calls.some((c) => c.command === 'iscc')).toBe(true)

    const shaLine = readFileSync(result.sha256Path, 'utf8')
    expect(shaLine).toBe(`${sha256File(result.installerPath)}  dsh-anywhere_1.10.0_windows_amd64_installer.exe\n`)
  })
})
