// android/tstunnel Go 模块（自写薄包装，包 tailscale.com/tsnet，App 进程内
// userspace tailnet 客户端）经 gomobile 构建出 android/app/libs/tstunnel.aar，
// 供 :app 模块链接。
//
// 为什么不进完整回归命令（tech/android-client 的 android-build-outside-gate）：
// 依赖 Go 工具链 + Android SDK/NDK（真实外部环境），进门禁会让门禁结果取决于
// 开发机当下的状态。它是构建入口不是取证脚本：不做行为断言，只校验环境。
//
// AAR 不入库（.gitignore 覆盖 android/app/libs/）：gomobile/gobind 与
// tailscale.com 的版本钉在 android/tstunnel/go.mod 的 tool 指令与 require 里。
//
// 用法：node scripts/build-android-tstunnel.mts [--force] [NDK 版本，缺省自动探测最新]
//   --force：删除旧 AAR 与 stamp 后重建，不看缓存。正式发版（android-release.mts）必须带。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const goDir = resolve(repoRoot, 'android', 'tstunnel')
const appLibs = resolve(repoRoot, 'android', 'app', 'libs')
const aar = join(appLibs, 'tstunnel.aar')
const stamp = join(appLibs, 'aar.stamp')

// 固定 Go 版本：Go 1.27 的 encoding/json 解析不了 Tailscale 1.94.1 的 SSH 规则，隧道会拿不到网络
// 配置而卡到超时。go.mod 的 toolchain 指令不会让本机更高版本降级，所以用 GOTOOLCHAIN 强制。
const goVersion = 'go1.26.12'
const goEnv = { GOTOOLCHAIN: goVersion }

function fail(message: string): never {
  console.error(`build-android-tstunnel: ${message}`)
  process.exit(1)
}

function run(command: string, args: string[], env: NodeJS.ProcessEnv = {}, cwd?: string): void {
  // gomobile/go 是真实可执行文件：不经 shell，带空格的 -ldflags 才不会被拆散。
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    cwd: cwd ?? repoRoot,
    env: { ...process.env, ...env, ...goEnv },
  })
  if (result.status !== 0) {
    fail(`${command} ${args.join(' ')} 失败（退出码 ${result.status}）`)
  }
}

// ── 参数 ──
const args = process.argv.slice(2)
const force = args.includes('--force')
const positional = args.filter((a) => a !== '--force')
if (positional.length > 1 || positional.some((a) => a.startsWith('-'))) {
  fail(`参数不认识：${args.join(' ')}（用法：[--force] [NDK 版本]）`)
}

// ── 环境校验 ──
const goCheck = spawnSync('go', ['version'], {
  shell: process.platform === 'win32',
  cwd: goDir,
  env: { ...process.env, ...goEnv },
  encoding: 'utf8',
})
if (goCheck.status !== 0) {
  fail(`Go 工具链 ${goVersion} 不可用（未装 go，或离线且本机没有该版本）：${(goCheck.stderr || goCheck.error?.message || '').trim()}`)
}
const actualGo = goCheck.stdout.trim().split(/\s+/)[2]
if (actualGo !== goVersion) fail(`Go 版本必须是 ${goVersion}，实际是 ${goCheck.stdout.trim()}`)
const androidHome = process.env.ANDROID_HOME ?? join(process.env.LOCALAPPDATA ?? '', 'Android', 'Sdk')
if (!existsSync(join(androidHome, 'platforms'))) {
  fail(`ANDROID_HOME=${androidHome} 下没有 platforms/，先装 Android SDK`)
}
const ndkDir = join(androidHome, 'ndk')
if (!existsSync(ndkDir)) fail(`ANDROID_HOME=${androidHome} 下没有 ndk/，先用 sdkmanager 安装 NDK`)
const ndkVersion = positional[0] ?? readdirSync(ndkDir).sort().at(-1)
const ndkHome = join(androidHome, 'ndk', ndkVersion ?? '')
if (!existsSync(ndkHome)) {
  fail(`NDK 不存在：${ndkHome}（sdkmanager --install "ndk;${ndkVersion}"）`)
}
// 以 NDK 自带的版本号为准，不信目录名：目录可以改名或原地换内容。
const ndkProps = join(ndkHome, 'source.properties')
const ndkRevision = existsSync(ndkProps) ? /^Pkg\.Revision\s*=\s*(\S+)/m.exec(readFileSync(ndkProps, 'utf8'))?.[1] : undefined
if (!ndkRevision) fail(`读不到 NDK 版本：${ndkProps}`)
console.log(`==> ANDROID_HOME=${androidHome} NDK=${ndkRevision} ${goVersion}`)

// ── stamp 缓存：源未变且 AAR 存在时整脚本早退（gomobile bind 5-8 分钟）──
// stamp 内容为「Go 版本 NDK 版本 源哈希」：换了工具链、NDK 或旧格式的 stamp 都不命中，避免复用旧 AAR。
function buildStamp(): string {
  const files = readdirSync(goDir)
    .filter((f) => f === 'go.mod' || f === 'go.sum' || f.endsWith('.go'))
    .sort()
  const h = createHash('sha256')
  for (const f of files) h.update(readFileSync(join(goDir, f)))
  return `${goVersion} ndk${ndkRevision} ${h.digest('hex')}`
}
if (force) {
  console.log('==> --force：删除旧 AAR 与 stamp，强制重建')
  rmSync(aar, { force: true })
  rmSync(stamp, { force: true })
} else if (existsSync(aar) && existsSync(stamp) && readFileSync(stamp, 'utf8') === buildStamp()) {
  console.log(`==> tstunnel 源未变且 AAR 存在（stamp 命中），跳过重建：${aar}`)
  process.exit(0)
}

// ── 安装 go.mod tool 指令钉住的 gomobile/gobind 到模块本地 ──
const gobin = join(goDir, '.gobin')
mkdirSync(gobin, { recursive: true })
run('go', ['install', 'golang.org/x/mobile/cmd/gomobile', 'golang.org/x/mobile/cmd/gobind'], { GOBIN: gobin }, goDir)
const pathSep = process.platform === 'win32' ? ';' : ':'
const gobinPath = `${gobin}${pathSep}${process.env.PATH ?? ''}`

// ── gomobile bind（与 tailscale-android 上游同参：api 26 + 16KB page-size 对齐）──
mkdirSync(appLibs, { recursive: true })
run(
  process.platform === 'win32' ? join(gobin, 'gomobile.exe') : join(gobin, 'gomobile'),
  [
    'bind', '-target', 'android', '-androidapi', '26',
    '-ldflags', '-linkmode=external -extldflags=-Wl,-z,max-page-size=16384',
    '-o', aar, '.',
  ],
  { ANDROID_HOME: androidHome, ANDROID_NDK_HOME: ndkHome, PATH: gobinPath },
  goDir,
)
if (!existsSync(aar) || !statSync(aar).isFile()) fail(`AAR 未生成：${aar}`)
console.log(`==> 完成：${aar}（${(statSync(aar).size / 1024 / 1024).toFixed(1)} MB）`)
writeFileSync(stamp, buildStamp())
