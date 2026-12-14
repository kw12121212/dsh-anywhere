// office-release — Electron 三平台安装包的本地发布同步脚本（electron-cross-platform-packaging）。
//
// 步骤序列（任一前置不满足即失败退出且不落盘，与 android-release / windows-release / macos-release 前置约定一致）：
//   1. 前置校验：工作区干净、HEAD 正好位于 v<package.json version> tag 提交、
//      对应 GitHub Release 已存在（由 Release 工作流创建）、DSH_UPDATES_DIR 已设置且目录存在；
//   2. 下载：gh release download 拉取 Electron 五件与 SHA256SUMS 到临时目录；
//   3. 核验：逐个实算 sha256 并与 SHA256SUMS 对应行比对（缺文件、缺行或不一致都失败）；
//   4. 同步：先复制五件到 DSH_UPDATES_DIR；
//   5. 清单：读 DSH_UPDATES_DIR/latest.json（不存在则初始化空对象），逐字保留 Android 顶层字段与
//      windows / macos 子对象，用 src/main/office-dist.ts 的 mergeOfficeManifest 合并
//      office-windows / office-macos / office-linux 三条目（version / file / sha256 / size），
//      临时文件加改名原子落盘；
//   6. 不清旧版本文件、不做 GitHub 上传（Release 资产已由 Release 工作流上传）、不输出任何凭据。
//
// 产物命名只取 officeArtifactNames（单一来源），不另写第二份命名表。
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
import { mergeOfficeManifest, officeArtifactNames } from '../src/main/office-dist.ts'
import type { OfficeArtifactEntry } from '../src/main/office-dist.ts'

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
  throw new Error(`office-release: ${message}`)
}

/**
 * 解析 release.yml 生成的 SHA256SUMS，返回「文件名 → 小写哈希」的 Map。
 * 真实行形如「<64位hex>  ./<文件名>」（二进制模式为「<64位hex> *./<文件名>」）；
 * 文件名剥离可选的前导星号与 ./ 前缀，同时兼容无前缀的「<hex>  <文件名>」。
 */
export function parseSha256Sums(content: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const rawLine of content.split('\n')) {
    const line = rawLine.trim()
    if (line === '') continue
    const match = /^([0-9a-fA-F]{64})\s+\*?(.*)$/.exec(line)
    if (match === null) continue
    const hash = match[1].toLowerCase()
    const name = match[2].replace(/^\.\//, '').trim()
    if (name === '') continue
    map.set(name, hash)
  }
  return map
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

/** Office 三条目：OfficeArtifactEntry 之外多一个 size（清单条目要求 version/file/sha256/size）。 */
export type OfficeManifestEntryWithSize = OfficeArtifactEntry & { size: number }

export interface OfficeSyncResult {
  'office-windows': OfficeManifestEntryWithSize
  'office-macos': OfficeManifestEntryWithSize
  'office-linux': OfficeManifestEntryWithSize
}

/** Electron 五件文件名（顺序固定：Windows setup.exe、macOS dmg/zip、Linux AppImage/deb）。 */
export function officeReleaseAssets(version: string): string[] {
  const names = officeArtifactNames(version)
  return [names.windows, names.macosDmg, names.macosZip, names.linuxAppImage, names.linuxDeb]
}

/** 主流程：前置校验 → 下载 Release 资产 → 核验 SHA256SUMS → 同步目录 → 合并 latest.json。返回写入的三条目。 */
export function syncOfficeRelease(options: SyncOptions = {}): OfficeSyncResult {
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
    fail('DSH_UPDATES_DIR 未设置：自托管更新源为强制同步目标（同 android-release / windows-release / macos-release 约定）')
  }
  if (!existsSync(updatesDir)) {
    fail(`DSH_UPDATES_DIR 目录不存在：${updatesDir}`)
  }

  const assets = officeReleaseAssets(version)
  const downloadDir = options.downloadDir ?? mkdtempSync(join(tmpdir(), 'office-release-'))
  if (!options.skipPreconditions) {
    const dl = runner('gh', [
      'release',
      'download',
      `v${version}`,
      ...assets.flatMap((name) => ['-p', name]),
      '-p',
      'SHA256SUMS',
      '-D',
      downloadDir,
      '--clobber'
    ])
    if (dl.status !== 0) {
      fail(`下载 Release 资产失败：${assets.join('、')} / SHA256SUMS（Release 工作流是否已产出？）`)
    }
  }

  // 下载目录缺文件
  for (const name of [...assets, 'SHA256SUMS']) {
    if (!existsSync(join(downloadDir, name))) {
      fail(`下载目录缺少 ${name}`)
    }
  }

  // 核验：实算 sha256 与 SHA256SUMS 对应行比对
  const sums = parseSha256Sums(readFileSync(join(downloadDir, 'SHA256SUMS'), 'utf8'))
  const verified: Array<[string, string, number]> = []
  for (const name of assets) {
    const declared = sums.get(name)
    if (declared === undefined) {
      fail(`SHA256SUMS 缺少 ${name} 的对应行`)
    }
    const path = join(downloadDir, name)
    const actual = createHash('sha256').update(readFileSync(path)).digest('hex')
    if (actual !== declared) {
      fail(`${name} 实算 sha256（${actual.slice(0, 12)}…）与 SHA256SUMS 声明（${declared.slice(0, 12)}…）不符：下载可能损坏，请重跑`)
    }
    verified.push([name, actual, statSync(path).size])
  }

  // 先落盘产物，再原子更新 latest.json
  for (const [name] of verified) {
    copyFileSync(join(downloadDir, name), join(updatesDir, name))
  }

  const latestPath = join(updatesDir, 'latest.json')
  let manifest: Record<string, unknown> = {}
  if (existsSync(latestPath)) {
    try {
      manifest = JSON.parse(readFileSync(latestPath, 'utf8')) as Record<string, unknown>
    } catch {
      fail('latest.json 已存在但不是合法 JSON；请手工修复后重跑')
    }
  }
  const names = officeArtifactNames(version)
  const byName = new Map(verified.map(([name, sha256, size]) => [name, { version, file: name, sha256, size }]))
  const entryOf = (file: string): OfficeManifestEntryWithSize => {
    const entry = byName.get(file)
    if (entry === undefined) {
      fail(`内部错误：${file} 未在已核验清单中`)
    }
    return entry
  }
  // OfficeArtifactEntry 未声明 size：先赋给交叉类型的局部变量再传入，不用 as any、不改 src/。
  const officeWindows: OfficeManifestEntryWithSize = entryOf(names.windows)
  const officeMacos: OfficeManifestEntryWithSize = entryOf(names.macosZip)
  const officeLinux: OfficeManifestEntryWithSize = entryOf(names.linuxAppImage)
  const merged = mergeOfficeManifest(manifest, {
    'office-windows': officeWindows,
    'office-macos': officeMacos,
    'office-linux': officeLinux
  })
  const tmpLatest = `${latestPath}.${randomBytes(6).toString('hex')}.tmp`
  writeFileSync(tmpLatest, `${JSON.stringify(merged, null, 2)}\n`, 'utf8')
  renameSync(tmpLatest, latestPath)

  if (!options.downloadDir) {
    rmSync(downloadDir, { recursive: true, force: true })
  }
  return { 'office-windows': officeWindows, 'office-macos': officeMacos, 'office-linux': officeLinux }
}

function main(): void {
  const result = syncOfficeRelease()
  console.log(
    `office-release：已同步 ${officeReleaseAssets(result['office-linux'].version).join('、')} 并更新 latest.json 的 office-windows / office-macos / office-linux 三条目（版本 ${result['office-linux'].version}）`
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
