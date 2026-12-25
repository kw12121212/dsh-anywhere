// android-release — 本地发布脚本（android-release 变更，milestone intake 问题
// distribution 已确认：APK 在本地构建签名后上传到同一版本的 GitHub Release）。
//
// 步骤序列（任一前置不满足即失败退出且不上传）：
//   1. 前置校验：工作区干净、HEAD 正好位于 v<package.json version> tag 提交、
//      对应 GitHub Release 已存在（由现有 Release 工作流创建）、keystore 可用、
//      DSH_UPDATES_DIR 已设置且目录存在（自托管同步强制）、家里两张根证书与固定指纹清单相符；
//   2. 构建：node scripts/build-android-tstunnel.mts --force（不用缓存，干净重建）+ assembleRelease；
//   3. 产物：复制为 DSH-Anywhere-<version>.apk 并生成同名 .sha256
//      （版本唯一来源 package.json；APK 的 sha256 是独立文件，不进桌面 SHA256SUMS）；
//   4. 核验：从最终 APK 取出内置根证书按固定指纹清单逐张比对；apksigner verify --print-certs
//      与 keystore 侧的证书 SHA-256 都须等于固定的发布签名指纹；
//   5. 自托管同步（先于 GitHub 上传，本地写盘幂等可重跑）：APK、.sha256 与
//      latest.json（version_code 按 MAJOR*10000+MINOR*100+PATCH 派生）写入 diagserve 的
//      updates 目录，latest.json 以临时文件加改名原子落盘，旧版本文件保留；
//   6. 上传：gh release upload v<version> <apk> <sha256>；同名资产默认拒绝，
//      显式 --overwrite 才 --clobber。
//
// 密钥纪律：不回显 keystore.properties 内容，错误信息不含任何口令。
// 外部命令全部经可注入 Runner（默认 spawnSync），Vitest 以假 Runner 锁定序列。
import { spawnSync } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { copyFileSync, existsSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homeRootsProblems, loadFingerprints } from './home-roots.mts'
import type { HomeRootFingerprints } from './home-roots.mts'
import { readPackageVersion } from './package-version.mts'
import { packageRootProblems, runnerExec } from './verify-package-roots.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

export interface RunnerResult {
  status: number | null
  stdout: string
  stderr: string
  /** spawnSync 自身失败（如 win32 上对无扩展名脚本 ENOENT）时的 error.message，供 fail 文案附加以免掩盖真实原因。 */
  error?: string
}

export interface RunnerOptions {
  cwd?: string
  /** 追加合并进进程环境的变量（如 -storepass:env 的密码），不落在命令行。 */
  env?: NodeJS.ProcessEnv
  /** win32 上执行 .bat / 脚本包装器必须经 shell（node 的 shell 即 cmd /d /s /c 并处理引用）。 */
  shell?: boolean
}

export type Runner = (command: string, args: string[], opts?: RunnerOptions) => RunnerResult

export const spawnRunner: Runner = (command, args, opts) => {
  const base = { cwd: opts?.cwd ?? repoRoot, encoding: 'utf8' as const }
  const env = opts?.env ? { ...process.env, ...opts.env } : undefined
  // DEP0190：node 对 shell+args 只做拼接不做转义——shell 分支在此合成单个显式引用的命令串执行。
  const r =
    opts?.shell === true
      ? spawnSync(shellCommandLine(command, args), env ? { ...base, shell: true, env } : { ...base, shell: true })
      : spawnSync(command, args, env ? { ...base, env } : base)
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: r.error.message } : {}) }
}

function fail(message: string): never {
  console.error(`android-release: ${message}`)
  process.exit(1)
}

export function keystorePropsPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.DSH_KEYSTORE_PROPS ?? join(env.USERPROFILE ?? env.HOME ?? '.', '.config', 'dsh-anywhere', 'keys', 'keystore.properties')
}

export function apkArtifactName(version: string): string {
  return `DSH-Anywhere-${version}.apk`
}

/** version_code 派生（MAJOR*10000+MINOR*100+PATCH，与 App 侧 VersionSpec 同一公式）。 */
export function versionCodeOf(version: string): number {
  const [major, minor, patch] = version.split('.').map(Number)
  return major * 10000 + minor * 100 + patch
}

/**
 * 自托管更新源同步（android-release-selfhost-mandatory）：向 diagserve 的 updates 目录
 * 写 APK、.sha256 与 latest.json。顺序：APK 与 .sha256 先落盘，latest.json 最后以
 * 临时文件加改名原子写入（App 拉到半截清单的窗口最小化）。旧版本文件不清理。
 * latest.json 读原清单后只替换 Android 四个顶层字段，windows 与 macos 子对象原样保留
 * （1.13.1 曾因整写清单冲掉 macOS 条目）；原清单不存在从空对象开始，存在但不是合法
 * JSON 对象时抛错且不写任何文件。
 */
export function publishSelfhost(updatesDir: string, apk: string, apkName: string, sha256: string, version: string): void {
  const target = join(updatesDir, 'latest.json')
  let manifest: Record<string, unknown> = {}
  if (existsSync(target)) {
    let parsed: unknown
    try {
      parsed = JSON.parse(readFileSync(target, 'utf8'))
    } catch {
      parsed = undefined
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`latest.json 不是合法 JSON 对象，拒绝覆盖：${target}（人工修复后重跑）`)
    }
    manifest = parsed as Record<string, unknown>
  }
  manifest.version_name = version
  manifest.version_code = versionCodeOf(version)
  manifest.sha256 = sha256
  manifest.size = statSync(apk).size
  copyFileSync(apk, join(updatesDir, apkName))
  writeFileSync(join(updatesDir, `${apkName}.sha256`), `${sha256}  ${apkName}\n`)
  const tmp = join(updatesDir, `latest.json.${randomBytes(4).toString('hex')}.tmp`)
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`)
  renameSync(tmp, target)
}

/** 前置校验（纯判定，外部命令经 Runner，文件存在性可注入）。全部通过返回 null。 */
export function preflight(
  runner: Runner,
  version: string,
  env: NodeJS.ProcessEnv = process.env,
  fileExists: (path: string) => boolean = existsSync,
  pinned: () => HomeRootFingerprints = loadFingerprints,
): string | null {
  // 1. 工作区干净。
  const status = runner('git', ['status', '--porcelain'])
  if (status.status !== 0) return `git status 失败：${status.stderr.trim().slice(0, 120)}`
  if (status.stdout.trim() !== '') return '工作区不干净：先提交或暂存全部改动再发布'

  // 2. HEAD 正好位于 v<version> tag 提交。
  const head = runner('git', ['rev-parse', 'HEAD'])
  const tagged = runner('git', ['rev-parse', `v${version}^{commit}`])
  if (tagged.status !== 0) return `tag v${version} 不存在（升版后先打 tag）`
  if (head.stdout.trim() !== tagged.stdout.trim()) {
    return `HEAD 不在 tag v${version} 指向的提交上（发布必须在 tag 提交执行）`
  }

  // 3. 对应 GitHub Release 已存在。
  const release = runner('gh', ['release', 'view', `v${version}`])
  if (release.status !== 0) {
    return `GitHub Release v${version} 不存在或 gh 未登录（先等 Release 工作流完成；gh auth status 排查）`
  }

  // 4. keystore 可用。
  if (!fileExists(keystorePropsPath(env))) {
    return `签名 keystore 配置缺失：先运行 node scripts/android-keystore.mts 或设置 DSH_KEYSTORE_PROPS`
  }

  // 5. 自托管更新源目录可用（一律强制：自托管是 Android 更新的唯一通道，仓库私有、
  //    手机无法匿名访问 GitHub API；缺配即静默跳过曾在 1.8.3 造成半发布）。
  const updatesDir = env.DSH_UPDATES_DIR
  if (!updatesDir) {
    return `DSH_UPDATES_DIR 未设置：自托管更新源（diagserve 的 updates 目录）为强制发布目标，` +
      `Windows 侧示例 \\\\wsl.localhost\\<distro>\\home\\<user>\\.local\\share\\dsh-diagserve\\updates`
  }
  if (!fileExists(updatesDir)) {
    return `DSH_UPDATES_DIR 目录不存在：${updatesDir}（检查 WSL/diagserve 目录是否存在与路径拼写）`
  }

  // 6. 家里根证书齐全且与固定指纹清单相符：缺了照样能构建，但装上后绑定不了家里电脑。
  const roots = homeRootsProblems(env, { pinned })
  if (roots.length > 0) return `家里根证书不合规：${roots.join('；')}`
  return null
}

/** 同名资产是否已存在于 Release（避免误覆盖）。 */
export function assetExists(runner: Runner, tag: string, name: string): boolean {
  const view = runner('gh', ['release', 'view', tag, '--json', 'assets'])
  if (view.status !== 0) return false
  try {
    const assets = JSON.parse(view.stdout) as { assets?: Array<{ name?: string }> }
    return (assets.assets ?? []).some((a) => a.name === name)
  } catch {
    return false
  }
}

// 发布签名证书的 SHA-256。换证书会让已装的 App 无法覆盖升级，所以固定在这里；真要更换时与测试一起改。
const RELEASE_CERT_SHA256 = '49b073193b91b1a9ca551c31079e5dabbf2885997f7a285ee284d19eebb04cb8'

/** APK 与 keystore 两侧各恰好一张证书，且 SHA-256 都等于固定的发布签名证书；缺失、多个或认不出格式都算不符。 */
export function certificatesMatch(apksignerOut: string, keytoolOut: string): boolean {
  // 先数出所有指纹行，再逐行严格解析：其他形态的签名者（如按系统版本区分的）也计入个数。
  const only = (out: string, line: RegExp, format: RegExp): string | null => {
    const lines = out.split(/\r?\n/).filter((l) => line.test(l))
    return lines.length === 1 ? (format.exec(lines[0]!.trim())?.[1]?.replaceAll(':', '').toLowerCase() ?? null) : null
  }
  const apk = only(apksignerOut, /certificate SHA-256 digest:/i, /^Signer #\d+ certificate SHA-256 digest: ([0-9a-f]{64})$/i)
  const keystore = only(keytoolOut, /SHA256:/i, /^SHA256: ((?:[0-9a-f]{2}:){31}[0-9a-f]{2})$/i)
  return apk === RELEASE_CERT_SHA256 && keystore === RELEASE_CERT_SHA256
}

/** gradle 调用按平台选入口：win32 的 CreateProcess 不能执行无扩展名 POSIX 脚本，走 gradlew.bat 且经 shell。 */
export function gradleInvocation(): { command: string; args: string[]; shell: boolean } {
  const win32 = process.platform === 'win32'
  return { command: win32 ? 'android\\gradlew.bat' : 'android/gradlew', args: ['-p', 'android', 'assembleRelease'], shell: win32 }
}

/** build-tools 最新版内的 apksigner 入口：win32 侧只有 apksigner.bat。 */
export function apksignerPath(androidHome: string): string {
  const base = join(androidHome, 'build-tools', readdirSync(join(androidHome, 'build-tools')).sort(compareVersionDirs).at(-1) ?? '', 'apksigner')
  return process.platform === 'win32' ? `${base}.bat` : base
}

/** 点分版本目录的数值比较：字典序会把 9.0.0 排在 34.0.0 之后，必须逐段按数字比。 */
export function compareVersionDirs(a: string, b: string): number {
  const pa = a.split('.').map((x) => Number.parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => Number.parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0)
    if (d !== 0) return d
  }
  return 0
}

/** cmd 引用：含空白的实参加双引号（内嵌引号加倍）。cmd 元字符不在此覆盖，实参现实形态为路径与固定 flag。 */
export function quoteForCmd(arg: string): string {
  return /[\s"]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg
}

/** shell 分支的单命令串：command 与 args 逐个引用后拼接（规避 DEP0190 的 shell+args 仅拼接语义）。 */
export function shellCommandLine(command: string, args: string[]): string {
  return [command, ...args].map(quoteForCmd).join(' ')
}

/** keytool 证书指纹查询：-v 才输出 SHA-256 指纹；密码经 -storepass:env 注入环境，不进命令行。 */
export function keytoolInvocation(storeFile: string, keyAlias: string, storePassword: string): { command: 'keytool'; args: string[]; env: Record<string, string> } {
  return {
    command: 'keytool',
    args: ['-list', '-v', '-keystore', storeFile, '-alias', keyAlias, '-storepass:env', 'DSH_KEYSTORE_STOREPASS'],
    env: { DSH_KEYSTORE_STOREPASS: storePassword },
  }
}

/** 失败文案附加真实原因：spawn error 优先，其次截断的 stderr。 */
function describeFailure(r: RunnerResult): string {
  if (r.error) return `：${r.error}`
  const s = r.stderr.trim()
  return s ? `：${s.slice(0, 120)}` : ''
}

export interface MainOptions {
  /** 固定指纹清单与 APK 输出目录，供测试替换。 */
  pinned?: () => HomeRootFingerprints
  outDir?: string
}

export function main(
  argv: string[] = process.argv.slice(2),
  runner: Runner = spawnRunner,
  env: NodeJS.ProcessEnv = process.env,
  fileExists: (path: string) => boolean = existsSync,
  options: MainOptions = {},
): void {
  const pinned = options.pinned ?? loadFingerprints
  const overwrite = argv.includes('--overwrite')
  const version = readPackageVersion(join(repoRoot, 'package.json'))
  console.log(`==> android-release v${version}${overwrite ? '（--overwrite 覆盖同名资产）' : ''}`)

  const problem = preflight(runner, version, env, fileExists, pinned)
  if (problem) fail(problem)

  const apkName = apkArtifactName(version)
  const tag = `v${version}`
  if (!overwrite && assetExists(runner, tag, apkName)) {
    fail(`Release ${tag} 已有同名资产 ${apkName}：确认后用 --overwrite 覆盖`)
  }

  // 构建：AAR 强制干净重建（不复用缓存，避免打进与当前工具链不一致的旧 AAR）+ assembleRelease。
  const aar = runner('node', ['scripts/build-android-tstunnel.mts', '--force'])
  if (aar.status !== 0) fail('AAR 构建失败（scripts/build-android-tstunnel.mts）')
  const gradleCmd = gradleInvocation()
  const gradle = runner(gradleCmd.command, gradleCmd.args, gradleCmd.shell ? { shell: true } : undefined)
  if (gradle.status !== 0) fail(`assembleRelease 失败${describeFailure(gradle)}`)

  // 产物命名 + sha256。
  const outDir = options.outDir ?? join(repoRoot, 'android', 'app', 'build', 'outputs', 'apk', 'release')
  const built = join(outDir, 'app-release.apk')
  if (!fileExists(built)) fail(`未找到构建产物：${built}`)
  const apk = join(outDir, apkName)
  copyFileSync(built, apk)
  const sha256 = createHash('sha256').update(readFileSync(apk)).digest('hex')
  const shaFile = `${apk}.sha256`
  // 格式与 sha256sum 兼容：<hash>  <filename>（两个空格）。
  writeFileSync(shaFile, `${sha256}  ${apkName}\n`)

  // 根证书核验：看的是最终 APK，不是构建输入（缓存或打包配置都可能让两者不同）。
  const roots = packageRootProblems(apk, pinned(), { exec: runnerExec(runner) })
  if (roots.length > 0) fail(`最终 APK 的家里根证书不合规，拒绝发布：${roots.join('；')}`)

  // 签名核验：apksigner 与 keystore 侧都是固定的发布签名证书（Android SDK build-tools）。
  const androidHome = env.ANDROID_HOME ?? join(env.LOCALAPPDATA ?? '', 'Android', 'Sdk')
  const verify = runner(apksignerPath(androidHome), ['verify', '--print-certs', apk], process.platform === 'win32' ? { shell: true } : undefined)
  if (verify.status !== 0) fail(`apksigner verify 失败${describeFailure(verify)}`)
  const props = readFileSync(keystorePropsPath(env), 'utf8')
  const storeFile = /^storeFile=(.+)$/m.exec(props)?.[1]?.trim() ?? fail('keystore.properties 缺少 storeFile')
  const keyAlias = /^keyAlias=(.+)$/m.exec(props)?.[1]?.trim() ?? 'dsh'
  const storePassword = /^storePassword=(.+)$/m.exec(props)?.[1]?.trim()
  if (!storePassword) fail('keystore.properties 缺少 storePassword')
  const kt = keytoolInvocation(storeFile, keyAlias, storePassword)
  const keytool = runner(kt.command, kt.args, { env: kt.env })
  if (keytool.status !== 0) fail(`keytool 读取 keystore 失败${describeFailure(keytool)}`)
  if (!certificatesMatch(verify.stdout, keytool.stdout)) {
    fail('APK 签名证书与本地 keystore 不一致：拒绝上传（android-uniform-signing）')
  }

  // 自托管同步（先于 GitHub 上传：本地写盘幂等可重跑，网络上传更易失败——失败重跑时
  // preflight 仍全过，两侧最终一致；自托管是手机更新的唯一通道，见 preflight 第 5 步）。
  const updatesDir = env.DSH_UPDATES_DIR ?? fail('DSH_UPDATES_DIR 未设置（preflight 已校验，此处兜底）')
  try {
    publishSelfhost(updatesDir, apk, apkName, sha256, version)
  } catch (e) {
    fail((e as Error).message)
  }
  console.log(`==> 自托管更新目录已更新：${updatesDir}（latest.json → ${version}）`)

  // 上传。
  const upload = runner('gh', ['release', 'upload', tag, apk, shaFile, ...(overwrite ? ['--clobber'] : [])])
  if (upload.status !== 0) fail(`gh release upload 失败：${upload.stderr.trim().slice(0, 160)}`)
  console.log(`==> 完成：${apkName} 与 .sha256 已上传到 Release ${tag}`)
}

// 仅作为 node 直运行的入口脚本时执行；被测试导入时不触发。
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main()
}
