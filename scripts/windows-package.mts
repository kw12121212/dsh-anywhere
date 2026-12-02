// Windows 原生（WinUI 3 非打包自包含 x64）应用发布与归档脚本。
// 版本号单一来源（技术标准 packaging/package-version-single-source）：经 scripts/package-version.mts
// 从仓库根 package.json 读取 version，windows/Directory.Build.props 在构建期同步注入程序集与文件版本；
// CI 由 .github/workflows/package.yml 的 package-windows-native job 调用（发布切换前 tag 构建跳过）。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readPackageVersion } from './package-version.mts'

const defaultRepoRoot = fileURLToPath(new URL('..', import.meta.url))

export const APP_DISPLAY_NAME = 'DSH Anywhere'
export const APP_ID = 'work.keepwriting.dsh-anywhere'
export const APP_COMPANY = 'Keepwriting'
export const APP_COPYRIGHT = '© 2026 Keepwriting'
export const APP_EXECUTABLE_NAME = 'DshAnywhere.exe'
export const WINDOWS_RUNTIME_ID = 'win-x64'
export const MIN_WINDOWS_VERSION = '10.0.17763.0'

export interface CommandResult {
  status: number | null
  stdout: string
  stderr: string
}

export type CommandRunner = (command: string, args: string[], cwd: string) => CommandResult

export interface BuildWindowsAppOptions {
  repoRoot?: string
  outDir?: string
  platform?: NodeJS.Platform
  runner?: CommandRunner
}

export interface BuildWindowsAppResult {
  version: string
  publishDir: string
  executablePath: string
  zipPath: string
  sha256Path: string
}

export function parseArgs(
  argv: string[],
  defaultOutDir = resolve(defaultRepoRoot, 'dist', 'windows-native')
): { outDir: string } {
  let outDir = defaultOutDir
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]
    const value = argv[i + 1]
    if (flag === '--out' && value) {
      outDir = resolve(value)
    } else {
      throw new Error(`用法：node scripts/windows-package.mts [--out <dir>]（无法识别：${flag} ${value ?? ''}）`)
    }
  }
  return { outDir }
}

export function sha256File(filePath: string): string {
  const hash = createHash('sha256')
  hash.update(readFileSync(filePath))
  return hash.digest('hex')
}

function defaultRunner(command: string, args: string[], cwd: string): CommandResult {
  const result = spawnSync(command, args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
  return {
    status: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? ''
  }
}

function runOrThrow(runner: CommandRunner, command: string, args: string[], cwd: string): string {
  const result = runner(command, args, cwd)
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout).trim()
    throw new Error(`${command} ${args.join(' ')} 执行失败（exit ${String(result.status)}）${detail ? `: ${detail}` : ''}`)
  }
  return result.stdout
}

export function resolveWindowsTar(env: NodeJS.ProcessEnv = process.env): string {
  const systemRoot = env.SystemRoot ?? env.WINDIR ?? 'C:\\Windows'
  return join(systemRoot, 'System32', 'tar.exe')
}

export function buildWindowsApp(options: BuildWindowsAppOptions = {}): BuildWindowsAppResult {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32') {
    throw new Error(`windows-package 只能在 Windows (win32) 上运行，当前平台为 ${platform}`)
  }

  const repoRoot = options.repoRoot ?? defaultRepoRoot
  const outDir = options.outDir ?? resolve(repoRoot, 'dist', 'windows-native')
  const runner = options.runner ?? defaultRunner

  const version = readPackageVersion(resolve(repoRoot, 'package.json'))
  const iconPath = resolve(repoRoot, 'build', 'icon.ico')
  if (!existsSync(iconPath)) {
    throw new Error(`缺少应用图标源文件：${iconPath}`)
  }

  const appProjectPath = resolve(repoRoot, 'windows', 'App', 'Dsh.App.csproj')
  if (!existsSync(appProjectPath)) {
    throw new Error(`缺少 Windows 原生应用工程文件：${appProjectPath}`)
  }

  const publishDir = join(outDir, 'app')
  rmSync(publishDir, { recursive: true, force: true })
  mkdirSync(publishDir, { recursive: true })

  const publishArgs = [
    'publish',
    appProjectPath,
    '-c',
    'Release',
    '-r',
    WINDOWS_RUNTIME_ID,
    '--self-contained',
    'true',
    '-p:Platform=x64',
    '-o',
    publishDir
  ]
  runOrThrow(runner, 'dotnet', publishArgs, repoRoot)

  const executablePath = join(publishDir, APP_EXECUTABLE_NAME)
  if (!existsSync(executablePath)) {
    throw new Error(`未找到发布产物可执行文件：${executablePath}`)
  }

  const zipPath = join(outDir, `dsh-anywhere_${version}_windows_native_x64.zip`)
  rmSync(zipPath, { force: true })
  // Git Bash / CI windows-latest (shell: bash) 中 PATH 里的 GNU tar 会把 C:\ 误判为远程主机；
  // 必须调用 Windows 内置 System32\tar.exe（bsdtar）按扩展名自动生成 zip。
  runOrThrow(runner, resolveWindowsTar(), ['-a', '-c', '-f', zipPath, '-C', publishDir, '.'], repoRoot)
  if (!existsSync(zipPath)) {
    throw new Error(`未生成归档文件：${zipPath}`)
  }

  const digest = sha256File(zipPath)
  const sha256Path = `${zipPath}.sha256`
  writeFileSync(sha256Path, `${digest}  ${basename(zipPath)}\n`, 'utf8')

  return { version, publishDir, executablePath, zipPath, sha256Path }
}

function main(): void {
  const { outDir } = parseArgs(process.argv.slice(2))
  const result = buildWindowsApp({ outDir })
  console.log(`windows-package：已发布 ${result.executablePath}（${result.version}）并打包 ${result.zipPath}（含 .sha256）`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
