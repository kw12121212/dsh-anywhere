// windows-installer — 原生 Windows 发布切换（windows-release-switch）：
// dotnet publish 自包含产物 -> 生成 Inno Setup .iss（版本读 package.json，按用户安装、
// 开始菜单快捷方式、独立命名卸载项、Electron 卸载检测提示、/VERYSILENT 静默参数）
// -> iscc 编译 dsh-anywhere_<版本>_windows_amd64_installer.exe 并生成 .sha256。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readPackageVersion } from './package-version.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

export const APP_DISPLAY_NAME = 'DSH Anywhere'
export const INSTALL_DIR_NAME = 'DSH Anywhere'
export const UNINSTALL_DISPLAY_NAME = 'DSH Anywhere (Native)'

export interface RunnerResult {
  status: number | null
  stdout: string
  stderr: string
}

export type Runner = (command: string, args: string[], opts?: { cwd?: string }) => RunnerResult

export const spawnRunner: Runner = (command, args, opts) => {
  const r = spawnSync(command, args, {
    cwd: opts?.cwd ?? repoRoot,
    encoding: 'utf8' as const
  })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' }
}

export function installerArtifactNames(version: string): { installer: string; sha256: string } {
  const installer = `dsh-anywhere_${version}_windows_amd64_installer.exe`
  return { installer, sha256: `${installer}.sha256` }
}

export interface IssOptions {
  version: string
  appDisplayName?: string
  installDirName?: string
  uninstallDisplayName?: string
  outputDir: string
  stagingDir: string
}

/** 生成 Inno Setup .iss 脚本文本（按用户安装、快捷方式、卸载项、Electron 检测与静默参数）。 */
export function renderIss(options: IssOptions): string {
  const displayName = options.appDisplayName ?? APP_DISPLAY_NAME
  const installDir = options.installDirName ?? INSTALL_DIR_NAME
  const uninstallName = options.uninstallDisplayName ?? UNINSTALL_DISPLAY_NAME
  const { version } = options

  return `; 由 scripts/windows-installer.mts 生成（windows-release-switch）——不要手改。
[Setup]
AppId={{6B1D5B7E-2C4A-4F3E-9D60-00D54A17E001}
AppName=${displayName}
AppVersion=${version}
AppPublisher=Keepwriting
AppCopyright=(c) 2026 Keepwriting
DefaultDirName={localappdata}\\Programs\\${installDir}
DefaultGroupName=${displayName}
PrivilegesRequired=lowest
DisableProgramGroupPage=yes
OutputDir=${options.outputDir}
OutputBaseFilename=dsh-anywhere_${version}_windows_amd64_installer
UninstallDisplayName=${uninstallName}
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile=${join(options.stagingDir, 'icon.ico')}

[Files]
Source: "${options.stagingDir}\\app\\*"; DestDir: "{app}"; Flags: recursesubdirs ignoreversion

[Icons]
Name: "{group}\\${displayName}"; Filename: "{app}\\DshAnywhere.exe"
Name: "{group}\\卸载 ${displayName}"; Filename: "{uninstallexe}"

[Run]
Filename: "{app}\\DshAnywhere.exe"; Description: "启动 ${displayName}"; Flags: nowait postinstall skipifsilent

[Code]
function InitializeSetup(): Boolean;
begin
  // 检测 Electron 版卸载注册表项（按用户与按机器两处），非静默安装时提示先卸载旧版
  if (not WizardSilent) and (
     RegKeyExists(HKEY_CURRENT_USER, 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{77E5C1D3-1F6A-4C1F-91C2-E01E5E4C0D6A}') or
     RegKeyExists(HKEY_LOCAL_MACHINE, 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\{77E5C1D3-1F6A-4C1F-91C2-E01E5E4C0D6A}') or
     RegKeyExists(HKEY_CURRENT_USER, 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\work.keepwriting.dsh-anywhere') or
     RegKeyExists(HKEY_LOCAL_MACHINE, 'Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\work.keepwriting.dsh-anywhere')) then
  begin
    MsgBox('检测到旧版 Electron 版 DSH Anywhere。' + #13#10 +
      '请先在「设置 - 应用」中卸载旧版，再安装原生版，以免两个版本冲突。', mbConfirmation, MB_OK);
  end;
  Result := True;
end;
`
}

function fail(message: string): never {
  console.error(`windows-installer: ${message}`)
  process.exit(1)
}

function runOrThrow(runner: Runner, command: string, args: string[], cwd?: string): string {
  const result = runner(command, args, cwd ? { cwd } : undefined)
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim()
    fail(`${command} ${args.join(' ')} 执行失败（exit ${String(result.status)}）${detail ? `: ${detail}` : ''}`)
  }
  return result.stdout
}

export interface BuildInstallerOptions {
  runner?: Runner
  repoRoot?: string
  outDir?: string
}

export interface BuildInstallerResult {
  version: string
  installerPath: string
  sha256Path: string
}

export function resolveIsccExecutable(preferBareCommand = false): string {
  const fromEnv = process.env['DSH_ISCC_PATH']?.trim()
  if (fromEnv) return fromEnv
  if (preferBareCommand) return 'iscc'
  const candidates = [
    process.env['LOCALAPPDATA'] ? join(process.env['LOCALAPPDATA'], 'Programs', 'Inno Setup 6', 'ISCC.exe') : '',
    'C:\\Program Files (x86)\\Inno Setup 6\\ISCC.exe',
    'C:\\Program Files\\Inno Setup 6\\ISCC.exe'
  ].filter(Boolean)
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  return 'iscc'
}

export function sha256File(filePath: string): string {
  const hash = createHash('sha256')
  hash.update(readFileSync(filePath))
  return hash.digest('hex')
}

export function buildInstaller(options: BuildInstallerOptions = {}): BuildInstallerResult {
  const runner = options.runner ?? spawnRunner
  const root = options.repoRoot ?? repoRoot
  const outDir = options.outDir ?? resolve(root, 'dist', 'windows-installer')
  const stagingDir = resolve(outDir, 'staging')

  const version = readPackageVersion(resolve(root, 'package.json'))
  const iconPath = resolve(root, 'build', 'icon.ico')
  if (!existsSync(iconPath)) fail(`缺少图标源文件：${iconPath}`)

  rmSync(stagingDir, { recursive: true, force: true })
  mkdirSync(stagingDir, { recursive: true })
  copyFileSync(iconPath, join(stagingDir, 'icon.ico'))

  // dotnet publish 自包含产物（复用 windows/App 工程，与预览 job 同源）
  const publishDir = join(stagingDir, 'app')
  runOrThrow(
    runner,
    'dotnet',
    [
      'publish',
      resolve(root, 'windows', 'App', 'Dsh.App.csproj'),
      '-c',
      'Release',
      '-r',
      'win-x64',
      '--self-contained',
      'true',
      '-p:Platform=x64',
      '-o',
      publishDir
    ],
    root
  )
  if (!existsSync(join(publishDir, 'DshAnywhere.exe'))) fail('dotnet publish 未产出 DshAnywhere.exe')

  const issPath = join(stagingDir, 'installer.iss')
  // Inno Setup 6 读取含中文文本的 .iss 需要 UTF-8 BOM 才能按 UTF-8 解析，否则回退 ANSI 乱码。
  writeFileSync(issPath, '\uFEFF' + renderIss({ version, outputDir: outDir, stagingDir }), 'utf8')

  // iscc 编译（本机需安装 Inno Setup 6；CI 由工作流安装并通过 DSH_ISCC_PATH 注入）
  const iscc = resolveIsccExecutable(options.runner !== undefined)
  runOrThrow(runner, iscc, [issPath], root)

  const { installer } = installerArtifactNames(version)
  const installerPath = join(outDir, installer)
  if (!existsSync(installerPath)) fail(`未生成安装程序：${installerPath}`)

  const sha256Path = `${installerPath}.sha256`
  writeFileSync(sha256Path, `${sha256File(installerPath)}  ${installer}\n`, 'utf8')

  return { version, installerPath, sha256Path }
}

function main(): void {
  const result = buildInstaller()
  console.log(`windows-installer：已构建 ${result.installerPath}（${result.version}）并生成 ${result.sha256Path}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
