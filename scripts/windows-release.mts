// windows-release — 本地发布同步脚本（windows-self-update，milestone windows-native-release 第 2 个变更）。
//
// 步骤序列（任一前置不满足即失败退出且不落盘，与 android-release / macos-release 前置约定一致）：
//   1. 前置校验：工作区干净、HEAD 正好位于 v<package.json version> tag 提交、
//      对应 GitHub Release 已存在（由 Release 工作流创建）、DSH_UPDATES_DIR 已设置且目录存在；
//   2. 下载：gh release download 拉取 Windows 安装程序与 .sha256 到临时目录；
//   3. 核验：解析 .sha256 sidecar 并实算安装程序 sha256，不符即失败退出；
//   4. 同步：先复制安装程序与 .sha256 到 DSH_UPDATES_DIR；
//   5. 清单：读 DSH_UPDATES_DIR/latest.json（不存在则初始化空对象），保留 Android 顶层字段与
//      macos 子对象，替换 windows 子对象（version/installer/sha256/size），临时文件加改名原子落盘；
//   6. 不做 GitHub 上传（Release 资产已由 Release 工作流上传）。
//
// 密钥纪律：不回显任何凭据。外部命令全部经可注入 Runner（默认 spawnSync），Vitest 以假 Runner 锁定序列。
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { readPackageVersion } from './package-version.mts'
import { installerArtifactNames } from './windows-installer.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

export interface RunnerResult {
  status: number | null
  stdout: string
  stderr: string
  error?: string
}

export interface RunnerOptions {
  cwd?: string
  env?: NodeJS.ProcessEnv
}

export type Runner = (command: string, args: string[], opts?: RunnerOptions) => RunnerResult

export const spawnRunner: Runner = (command, args, opts) => {
  const r = spawnSync(command, args, {
    cwd: opts?.cwd ?? repoRoot,
    encoding: 'utf8' as const,
    ...(opts?.env ? { env: { ...process.env, ...opts.env } } : {})
  })
  return {
    status: r.status,
    stdout: r.stdout ?? '',
    stderr: r.stderr ?? '',
    ...(r.error ? { error: r.error.message } : {})
  }
}

function fail(message: string): never {
  throw new Error(`windows-release: ${message}`)
}

/** 解析 .sha256 sidecar（"<hash>  <name>" 或 sha256sum 兼容格式）取哈希。 */
export function parseSha256(content: string): string | null {
  const hash = content.trim().split(/\s+/)[0] ?? ''
  return /^[0-9a-fA-F]{64}$/.test(hash) ? hash.toLowerCase() : null
}

export interface SyncOptions {
  runner?: Runner
  env?: NodeJS.ProcessEnv
  /** 测试注入：跳过需要真实 git/gh 的前置（仅单测用）。 */
  skipPreconditions?: boolean
  /** 测试注入：updatesDir 直供。 */
  updatesDir?: string
  /** 测试注入：临时下载目录直供。 */
  downloadDir?: string
}

export interface WindowsManifestEntry {
  version: string
  installer: string
  sha256: string
  size: number
}

/** 主流程：前置校验 → 下载 Release 资产 → 核验哈希 → 同步目录 → 合并 latest.json。返回写入的 windows 条目。 */
export function syncWindowsRelease(options: SyncOptions = {}): WindowsManifestEntry {
  const runner = options.runner ?? spawnRunner
  const env = options.env ?? process.env
  const version = readPackageVersion(join(repoRoot, 'package.json'))

  if (!options.skipPreconditions) {
    // 1. 工作区干净
    const status = runner('git', ['status', '--porcelain'])
    if (status.status !== 0 || status.stdout.trim() !== '') {
      fail('工作区不干净：请在干净的 tag 提交上运行本脚本')
    }
    // 2. HEAD 位于 v<version> tag 提交
    const tagRef = runner('git', ['rev-parse', `v${version}^{commit}`])
    const head = runner('git', ['rev-parse', 'HEAD'])
    if (tagRef.status !== 0 || head.status !== 0 || tagRef.stdout.trim() !== head.stdout.trim()) {
      fail(`HEAD 不在 v${version} tag 提交上（版本唯一来源 package.json）`)
    }
    // 3. GitHub Release 已存在
    const release = runner('gh', ['release', 'view', `v${version}`, '--json', 'tagName'])
    if (release.status !== 0) {
      fail(`GitHub Release v${version} 不存在：先由 Release 工作流创建`)
    }
  }

  // 4. DSH_UPDATES_DIR 强制检查
  const updatesDir = options.updatesDir ?? env.DSH_UPDATES_DIR
  if (!updatesDir) {
    fail('DSH_UPDATES_DIR 未设置：自托管更新源为强制同步目标（同 android-release / macos-release 约定）')
  }
  if (!existsSync(updatesDir)) {
    fail(`DSH_UPDATES_DIR 目录不存在：${updatesDir}`)
  }

  const { installer, sha256 } = installerArtifactNames(version)
  const downloadDir = options.downloadDir ?? mkdtempSync(join(tmpdir(), 'windows-release-'))
  if (!options.skipPreconditions) {
    const dl = runner('gh', [
      'release',
      'download',
      `v${version}`,
      '-p',
      installer,
      '-p',
      sha256,
      '-D',
      downloadDir,
      '--clobber'
    ])
    if (dl.status !== 0) {
      fail(`下载 Release 资产失败：${installer} / ${sha256}（Release 工作流是否已产出？）`)
    }
  }

  const installerPath = join(downloadDir, installer)
  const shaPath = join(downloadDir, sha256)
  if (!existsSync(installerPath) || !existsSync(shaPath)) {
    fail(`下载目录缺少 ${installer} 或 ${sha256}`)
  }

  const hash = parseSha256(readFileSync(shaPath, 'utf8'))
  if (hash === null) {
    fail(`${sha256} 内容格式不符（应为 "<64位hex>  <文件名>"）`)
  }
  // 复核安装程序实算 sha256 与 sidecar 一致，避免把损坏包写进自托管源
  const actual = createHash('sha256').update(readFileSync(installerPath)).digest('hex')
  if (actual !== hash) {
    fail(`安装程序实算 sha256（${actual.slice(0, 12)}…）与 ${sha256} 声明不符：下载可能损坏，请重跑`)
  }
  const size = statSync(installerPath).size

  // 先落盘产物，再原子更新 latest.json
  copyFileSync(installerPath, join(updatesDir, installer))
  copyFileSync(shaPath, join(updatesDir, sha256))

  const latestPath = join(updatesDir, 'latest.json')
  let manifest: Record<string, unknown> = {}
  if (existsSync(latestPath)) {
    try {
      manifest = JSON.parse(readFileSync(latestPath, 'utf8')) as Record<string, unknown>
    } catch {
      fail('latest.json 已存在但不是合法 JSON；请手工修复后重跑')
    }
  }
  const entry: WindowsManifestEntry = { version, installer, sha256: hash, size }
  manifest.windows = entry
  const tmpLatest = `${latestPath}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(tmpLatest, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  renameSync(tmpLatest, latestPath)

  if (!options.downloadDir) {
    rmSync(downloadDir, { recursive: true, force: true })
  }
  return entry
}

function main(): void {
  const result = syncWindowsRelease()
  console.log(
    `windows-release：已同步 ${result.installer}（sha256 ${result.sha256.slice(0, 12)}…，${result.size} 字节）并更新 latest.json 的 windows 条目（版本 ${result.version}）`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exit(1)
  }
}
