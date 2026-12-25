// release — 固定发版入口（release-pipeline 变更；技术标准 packaging/release-single-entry）。
//
// 用法：npm run release -- <版本> [--dry-run] [--yes]；npm run release:check [-- --expect <版本>]。
// 步骤机按固定顺序执行十一步：preflight → bump → regression → merge → tag → push →
// await-release → sync-android → sync-office → verify-cross → report。
// 每步是独立函数、返回退出码；每条外部命令单独取 status，物理上不接管道（子进程输出
// 要么缓冲回本进程、要么直通终端、要么写日志文件）。任一步非零即停，打印「停在第 N 步」
// 与续跑指引；只要越过 preflight，finally 一律切回 dev。
//
// 幂等只看仓库与远端真实状态，不写任何本地状态文件：package.json 小于目标版本走全新发版，
// 等于目标版本走续跑（已升版不再升、tag 已存在且指向合并提交则复用、Release 已正式则跳等待、
// 已同步的平台（含 Electron 三平台的 office 条目）跳过同步），大于目标版本拒绝。
//
// --yes 是不可逆动作的手闸：未带 --yes 时预检后只打印将要执行的写操作摘要并非零退出，
// 不写 package.json、不切分支、不 merge、不打 tag、不推送、不同步。
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { apkArtifactName, keystorePropsPath, versionCodeOf } from './android-release.mts'
import type { RunnerOptions, RunnerResult } from './android-release.mts'
import { FINGERPRINTS_FILE, homeRootsProblems, parseFingerprints } from './home-roots.mts'
import { VERSION_PATTERN, versionFromManifest } from './package-version.mts'
import { officeArtifactNames } from '../src/main/office-dist.ts'

export const STEP_NAMES = [
  'preflight',
  'bump',
  'regression',
  'merge',
  'tag',
  'push',
  'await-release',
  'sync-android',
  'sync-office',
  'verify-cross',
  'report',
] as const
export type StepName = (typeof STEP_NAMES)[number]

export const AWAIT_INTERVAL_MS = 30_000
export const AWAIT_TIMEOUT_MS = 25 * 60_000
export const EXIT_FAIL = 1
export const EXIT_NEEDS_YES = 2

/** 发版长跑必须后台执行（nohup … > 日志 2>&1 &），前台跑会被 agent 会话结束带走；
 * 运行锁 ~/.cache/dsh-anywhere-release.lock 只用于并发检测与异常终止提示，
 * 绝不作为续跑依据——续跑只按仓库与远端真实状态判定。 */
export function releaseLockPath(env: NodeJS.ProcessEnv): string {
  return join(env.HOME ?? homedir(), '.cache', 'dsh-anywhere-release.lock')
}

interface ReleaseLockContent {
  pid: number
  started_at: string
  version: string
  log_file: string
}

/** 获取发版运行锁：并发（pid 活着）拒绝；陈旧锁（pid 已死）清除重写并提示疑似异常终止。 */
export function acquireReleaseLock(
  d: Pick<ReleaseDeps, 'env' | 'err' | 'now'>,
  version: string,
  logFile: string | undefined,
  pidAlive: (pid: number) => boolean,
): { ok: true; stale: boolean } | { ok: false; message: string } {
  const path = releaseLockPath(d.env)
  const content: ReleaseLockContent = {
    pid: process.pid,
    started_at: new Date(d.now()).toISOString(),
    version,
    log_file: logFile ?? '未指定（建议 nohup 重定向到 ~/release-<版本>.log）',
  }
  if (existsSync(path)) {
    let old: ReleaseLockContent | null = null
    try {
      old = JSON.parse(readFileSync(path, 'utf8')) as ReleaseLockContent
    } catch {
      old = null
    }
    if (old && Number.isFinite(old.pid) && old.pid !== process.pid && pidAlive(old.pid)) {
      return {
        ok: false,
        message: `另一发版实例运行中：pid=${old.pid} 版本=${old.version} 开始=${old.started_at} 日志=${old.log_file}。确认其已死再删 ${path} 重跑`,
      }
    }
    // pid 指向本进程：同进程前次调用遗留的锁，静默接管；其余一律视为陈旧锁
    const staleDesc = old
      ? old.pid === process.pid
        ? `本进程前次调用遗留（pid=${old.pid} 版本=${old.version}）`
        : `pid=${old.pid} 版本=${old.version} 开始=${old.started_at}`
      : '内容不可解析'
    if (old !== null && old.pid !== process.pid) {
      d.err(`上次发版运行疑似异常终止（${staleDesc}）；运行锁已清除。`)
      d.err(`可按续跑方式重来：npm run release -- <版本> --yes（续跑只按仓库与远端真实状态判定，与锁无关）`)
    }
    rmSync(path, { force: true })
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, JSON.stringify(content, null, 2), { mode: 0o600 })
    return { ok: true, stale: old !== null && old.pid !== process.pid }
  }
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, JSON.stringify(content, null, 2), { mode: 0o600 })
  return { ok: true, stale: false }
}

/** 释放运行锁（只删自己这把：内容里的 pid 是本进程才删，避免误删后来者的锁）。 */
export function releaseReleaseLock(env: NodeJS.ProcessEnv): void {
  const path = releaseLockPath(env)
  if (!existsSync(path)) return
  try {
    const old = JSON.parse(readFileSync(path, 'utf8')) as ReleaseLockContent
    if (old.pid !== process.pid) return
  } catch {
    // 内容不可解析时也清掉：持有者已无从考证
  }
  rmSync(path, { force: true })
}

export interface ReleaseRunnerOptions extends RunnerOptions {
  /** 'inherit'：子进程输出直通终端；{ logFile }：stdout 与 stderr 写入日志文件。两者都不经管道。 */
  stdio?: 'inherit' | { logFile: string }
}

/** 与 android-release 的 Runner 同签名（command, args, opts）→ RunnerResult，opts 多一个 stdio。 */
export type ReleaseRunner = (command: string, args: string[], opts?: ReleaseRunnerOptions) => RunnerResult

export interface ReleaseDeps {
  repo: string
  runner: ReleaseRunner
  env: NodeJS.ProcessEnv
  fileExists: (path: string) => boolean
  readFile: (path: string) => string
  sha256File: (path: string) => string
  sleep: (ms: number) => void
  now: () => number
  out: (line: string) => void
  err: (line: string) => void
  /** await-release 总超时毫秒数；缺省用 AWAIT_TIMEOUT_MS（25 分钟）。--await-timeout-minutes 覆盖。 */
  awaitTimeoutMs?: number
  /** 进程存活探测（运行锁并发判断）；缺省用 process.kill(pid, 0)。 */
  pidAlive?: (pid: number) => boolean
}

/**
 * Windows 上 npm 是 .cmd 垫片，Node 不带 shell 无法 spawn（ENOENT/EINVAL）。只对 npm 走 shell，
 * 并按既有约定合成单个命令串（不带参数组，避免 DEP0190 的拼接不转义）。命令本身不能加引号：
 * npm.cmd 靠 %~dp0 定位自身，给命令加引号会让它退化成按 cwd 解析模块而找不到 npm-cli。
 * cmd 无法逐字传递引号、百分号与感叹号（双引号内 %VAR% 仍会展开），含这些字符的参数直接拒绝，
 * 让发版停下，而不是拼出一条被 shell 改写的命令。
 */
export function resolveSpawn(
  command: string,
  args: string[],
  platform: string = process.platform
): { command: string; args: string[]; shell: boolean } {
  if (platform === 'win32' && command === 'npm') {
    const unsafe = args.find((value) => /["%!]/.test(value))
    if (unsafe !== undefined) {
      throw new Error(`Windows 上无法经 shell 安全传递 npm 参数：${unsafe}`)
    }
    const quote = (value: string): string => (/[\s&|<>^()]/.test(value) ? `"${value}"` : value)
    return { command: [command, ...args.map(quote)].join(' '), args: [], shell: true }
  }
  return { command, args, shell: false }
}

export function createSpawnRunner(repo: string): ReleaseRunner {
  return (command, args, opts) => {
    const cwd = opts?.cwd ?? repo
    const env = opts?.env ? { ...process.env, ...opts.env } : process.env
    const tail = (r: { error?: Error }): { error?: string } => (r.error ? { error: r.error.message } : {})
    const target = resolveSpawn(command, args)
    if (opts?.stdio === 'inherit') {
      const r = spawnSync(target.command, target.args, { cwd, env, stdio: 'inherit', shell: target.shell })
      return { status: r.status, stdout: '', stderr: '', ...tail(r) }
    }
    if (opts?.stdio !== undefined) {
      const fd = openSync(opts.stdio.logFile, 'w')
      try {
        const r = spawnSync(target.command, target.args, { cwd, env, stdio: ['ignore', fd, fd], shell: target.shell })
        return { status: r.status, stdout: '', stderr: '', ...tail(r) }
      } finally {
        closeSync(fd)
      }
    }
    const r = spawnSync(target.command, target.args, {
      cwd,
      env,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      shell: target.shell
    })
    return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...tail(r) }
  }
}

function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

export function defaultDeps(repo: string = process.cwd()): ReleaseDeps {
  return {
    repo,
    runner: createSpawnRunner(repo),
    env: process.env,
    fileExists: existsSync,
    readFile: (path) => readFileSync(path, 'utf8'),
    sha256File: (path) => createHash('sha256').update(readFileSync(path)).digest('hex'),
    sleep: sleepSync,
    now: Date.now,
    out: (line) => console.log(line),
    err: (line) => console.error(line),
    pidAlive: (pid) => {
      try {
        process.kill(pid, 0)
        return true
      } catch {
        return false
      }
    },
  }
}

// ── 参数 ────────────────────────────────────────────────────────────────

export type ParsedArgs =
  | { kind: 'help' }
  | { kind: 'check-version'; expect?: string }
  | { kind: 'release'; version: string; dryRun: boolean; yes: boolean; awaitTimeoutMinutes?: number; logFile?: string }
  | { kind: 'error'; message: string }

export const USAGE = `用法：
  npm run release -- <版本> [--dry-run] [--yes]    固定发版入口（node scripts/release.mts <版本> ...）
  npm run release:check [-- --expect <版本>]       版本一致性检查（node scripts/release.mts check-version --expect <版本>）

参数：
  <版本>          目标版本 x.y.z（package.json 小于它=全新发版；等于它=续跑；大于它=拒绝）
  --dry-run       只跑预检与 check-version 并打印步骤计划，零写操作（输出含 DRY-RUN）
  --yes           不可逆动作手闸：未带时预检后只打印写操作摘要并以退出码 2 结束，
                  不升版、不切分支、不 merge、不打 tag、不推送、不同步
  --await-timeout-minutes <n>   等 Release 工作流的总超时分钟数（默认 25，正整数）
  --log-file <path>             记入运行锁的日志路径（配合 nohup 后台长跑）
  check-version   核对版本出现点：A 层 package.json / package-lock.json / tag 提交 /
                  latest.json / 产物文件名，B 层派生点负向防硬编码；--expect 省略时取 package.json
  -h, --help      打印本说明后退出 0（零副作用）

步骤（固定顺序，任一步失败即停并打印续跑指引，结束时切回 dev）：
  ${STEP_NAMES.map((n, i) => `${i + 1}.${n}`).join(' ')}

长跑纪律（必须后台执行，前台跑会被 agent 会话结束带走）：
  nohup npm run release -- <版本> --yes --log-file ~/release-<版本>.log > ~/release-<版本>.log 2>&1 &
  失败即停：await-release 轮询到 run conclusion=failure/cancelled/timed_out 立即非零退出，
  打印失败 job 名与 id；总超时（默认 25 分钟）同样非零退出。
  运行锁 ~/.cache/dsh-anywhere-release.lock 只做并发检测与异常终止提示，绝不作为续跑依据：
  续跑只按仓库与远端真实状态判定——远端失败修复后直接 npm run release -- <版本> --yes 接上。

环境：DSH_UPDATES_DIR（diagserve 的 updates 自托管更新目录，必填）、JAVA_HOME（JDK 17+）、ANDROID_HOME、
  DSH_UPDATES_URL（运行中自托管更新服务的基址，verify-cross 探测用；默认 http://127.0.0.1:18791，
  设为 off 显式关闭探测并输出 SKIP）、
  keystore（~/.config/dsh-anywhere/keys/keystore.properties 或 DSH_KEYSTORE_PROPS）、
  家里根证书（~/.config/dsh-anywhere/home-roots.pem 或 DSH_HOME_ROOTS，须与 ${FINGERPRINTS_FILE} 逐张相符）、
  PATH 中的 git / node / gh（已登录）/ xvfb-run / 7z。`

export function parseArgs(argv: string[]): ParsedArgs {
  if (argv.includes('-h') || argv.includes('--help')) return { kind: 'help' }
  if (argv[0] === 'check-version') {
    const rest = argv.slice(1)
    if (rest.length === 0) return { kind: 'check-version' }
    if (rest.length === 2 && rest[0] === '--expect' && VERSION_PATTERN.test(rest[1])) {
      return { kind: 'check-version', expect: rest[1] }
    }
    return { kind: 'error', message: `check-version 参数不合法：${rest.join(' ')}（只接受 --expect x.y.z）` }
  }
  let dryRun = false
  let yes = false
  let awaitTimeoutMinutes: number | undefined
  let logFile: string | undefined
  const positional: string[] = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--dry-run') dryRun = true
    else if (a === '--yes') yes = true
    else if (a === '--await-timeout-minutes') {
      const v = argv[i + 1]
      const n = v === undefined ? NaN : Number(v)
      if (!Number.isInteger(n) || n <= 0) {
        return { kind: 'error', message: `--await-timeout-minutes 需要正整数分钟数：${v ?? '缺值'}` }
      }
      awaitTimeoutMinutes = n
      i++
    } else if (a === '--log-file') {
      logFile = argv[i + 1]
      if (logFile === undefined) return { kind: 'error', message: '--log-file 需要路径参数' }
      i++
    } else if (a.startsWith('-')) return { kind: 'error', message: `未知参数：${a}` }
    else positional.push(a)
  }
  if (positional.length !== 1) return { kind: 'error', message: '必须且只能给一个目标版本号' }
  if (!VERSION_PATTERN.test(positional[0])) {
    return { kind: 'error', message: `版本号必须是 x.y.z：${positional[0]}` }
  }
  return { kind: 'release', version: positional[0], dryRun, yes, awaitTimeoutMinutes, logFile }
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number)
  const pb = b.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i]
  }
  return 0
}

export function bumpMessage(version: string): string {
  return `chore(release): 升版 ${version}`
}

export function mergeMessage(version: string): string {
  return `merge: dev → main，发布 ${version}`
}

export function regressionLogPath(version: string): string {
  return `/tmp/dsh-${version}-regression.log`
}

/** 从 config.yaml 读取完整回归命令原文（不复制、不改写；口径同 workflows.test.mts）。 */
export function readRegressionCommand(d: ReleaseDeps): string {
  const raw = d.readFile(join(d.repo, '.strict-spec-driven', 'config.yaml')).replaceAll('\r\n', '\n')
  for (const line of raw.split('\n')) {
    if (line.startsWith('    command: ')) return line.slice('    command: '.length).trimEnd()
  }
  throw new Error('.strict-spec-driven/config.yaml 缺少 review_evidence.project_regression.command')
}

// ── git / gh 小工具（每条命令单独取 status）────────────────────────────────

function run(d: ReleaseDeps, command: string, args: string[], opts?: ReleaseRunnerOptions): RunnerResult {
  return d.runner(command, args, opts)
}

function out(d: ReleaseDeps, command: string, args: string[]): string | null {
  const r = run(d, command, args)
  return r.status === 0 ? r.stdout.trim() : null
}

function reason(r: RunnerResult): string {
  if (r.error) return r.error
  const s = r.stderr.trim()
  return s ? s.slice(0, 200) : `退出码 ${String(r.status)}`
}

function packageVersion(d: ReleaseDeps): string {
  return versionFromManifest(d.readFile(join(d.repo, 'package.json')))
}

function tagCommit(d: ReleaseDeps, version: string): string | null {
  return out(d, 'git', ['rev-parse', '-q', '--verify', `refs/tags/v${version}^{commit}`])
}

/** 远端 tag 指向的提交：附注 tag 取 ^{} 行，轻量 tag 取本行；不存在返回 ''，命令失败返回 null。 */
function remoteTagCommit(d: ReleaseDeps, version: string): string | null {
  const ref = `refs/tags/v${version}`
  const r = run(d, 'git', ['ls-remote', '--tags', 'origin', ref, `${ref}^{}`])
  if (r.status !== 0) return null
  const lines = r.stdout.trim().split('\n').filter((l) => l.trim() !== '')
  const peeled = lines.find((l) => l.endsWith(`${ref}^{}`))
  const plain = lines.find((l) => l.endsWith(ref))
  return (peeled ?? plain ?? '').split(/\s+/)[0] ?? ''
}

function onPath(d: ReleaseDeps, name: string): boolean {
  return (d.env.PATH ?? '').split(delimiter).some((dir) => dir !== '' && d.fileExists(join(dir, name)))
}

export function javaMajor(versionOutput: string): number | null {
  const m = /version "(\d+)(?:\.(\d+))?/.exec(versionOutput)
  if (!m) return null
  const first = Number(m[1])
  return first === 1 && m[2] !== undefined ? Number(m[2]) : first
}

export function androidSdkDir(env: NodeJS.ProcessEnv): string | undefined {
  return env.ANDROID_HOME ?? env.ANDROID_SDK_ROOT ?? (env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Android', 'Sdk') : undefined)
}

function readManifest(d: ReleaseDeps, updatesDir: string): Record<string, unknown> | null | 'invalid' {
  const path = join(updatesDir, 'latest.json')
  if (!d.fileExists(path)) return null
  try {
    const parsed: unknown = JSON.parse(d.readFile(path))
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return 'invalid'
    return parsed as Record<string, unknown>
  } catch {
    return 'invalid'
  }
}

function sub(manifest: Record<string, unknown>, key: string): Record<string, unknown> {
  const v = manifest[key]
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

// ── 1. preflight ────────────────────────────────────────────────────────

export type ReleaseMode = 'fresh' | 'resume'

export interface PreflightResult {
  mode: ReleaseMode | null
  problems: string[]
}

export function preflight(d: ReleaseDeps, version: string): PreflightResult {
  const problems: string[] = []
  let mode: ReleaseMode | null = null

  let current: string | null = null
  try {
    current = packageVersion(d)
  } catch (e) {
    problems.push(`package.json 版本不可读：${(e as Error).message}`)
  }
  if (current !== null) {
    const cmp = compareVersions(current, version)
    if (cmp > 0) problems.push(`package.json 当前 ${current} 已大于目标 ${version}：拒绝`)
    else mode = cmp < 0 ? 'fresh' : 'resume'
    d.out(`预检：package.json ${current} → 目标 ${version}（${mode === 'fresh' ? '全新发版' : mode === 'resume' ? '续跑' : '拒绝'}）`)
  }

  // 仓库状态。
  const fetch = run(d, 'git', ['fetch', 'origin'])
  if (fetch.status !== 0) problems.push(`git fetch origin 失败：${reason(fetch)}`)
  const branch = out(d, 'git', ['branch', '--show-current'])
  if (branch !== 'dev') problems.push(`当前分支必须是 dev（实际 ${branch ?? '未知'}）`)
  const status = run(d, 'git', ['status', '--porcelain'])
  if (status.status !== 0) problems.push(`git status 失败：${reason(status)}`)
  else if (status.stdout.trim() !== '') problems.push('工作区不干净：先提交或清理再发版')

  if (mode !== null) {
    const dev = out(d, 'git', ['rev-parse', 'dev'])
    const originDev = out(d, 'git', ['rev-parse', 'origin/dev'])
    const main = out(d, 'git', ['rev-parse', 'main'])
    const originMain = out(d, 'git', ['rev-parse', 'origin/main'])
    const localTag = tagCommit(d, version)
    const remoteTag = remoteTagCommit(d, version)
    if (remoteTag === null) problems.push('git ls-remote 查询远端 tag 失败')
    if (mode === 'fresh') {
      if (dev === null || dev !== originDev) problems.push('本地 dev 与 origin/dev 不一致：先同步 dev')
      if (main === null || main !== originMain) problems.push('本地 main 与 origin/main 不一致：先 git branch -f main origin/main 对齐')
      if (localTag !== null) problems.push(`本地 tag v${version} 已存在：全新发版不允许`)
      if (remoteTag) problems.push(`远端 tag v${version} 已存在：全新发版不允许`)
    } else {
      const counts = out(d, 'git', ['rev-list', '--left-right', '--count', 'origin/dev...dev'])
      const [behind, ahead] = (counts ?? '').split(/\s+/).map(Number)
      if (counts === null || behind !== 0 || !(ahead === 0 || ahead === 1)) {
        problems.push(`续跑要求 dev 领先 origin/dev 0 或 1 个升版提交且不落后（实际 behind=${String(behind)} ahead=${String(ahead)}）`)
      } else if (ahead === 1) {
        const subject = out(d, 'git', ['log', '-1', '--format=%s', 'dev'])
        const files = (out(d, 'git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'dev']) ?? '').split('\n').filter(Boolean).sort()
        if (subject !== bumpMessage(version) || files.join(',') !== 'package-lock.json,package.json') {
          problems.push(`dev 领先 origin/dev 的提交不是本版升版提交（期望「${bumpMessage(version)}」只改 package.json 与 package-lock.json）`)
        }
      }
      const mainOk = run(d, 'git', ['merge-base', '--is-ancestor', 'origin/main', 'main'])
      if (mainOk.status !== 0) problems.push('本地 main 不包含 origin/main：先对齐 main')
      if (remoteTag && localTag === null) problems.push(`远端 tag v${version} 存在但本地没有：先 git fetch origin tag v${version}`)
      if (localTag !== null) {
        const isMerge = run(d, 'git', ['rev-parse', '-q', '--verify', 'main^2'])
        const sameTree = run(d, 'git', ['diff', '--quiet', 'main', 'dev'])
        if (localTag !== main || isMerge.status !== 0 || sameTree.status !== 0) {
          problems.push(`tag v${version} 必须指向 main 的发版合并提交且该提交 tree 与 dev 一致（tag=${localTag.slice(0, 12)} main=${(main ?? '').slice(0, 12)}）`)
        }
        if (remoteTag && remoteTag !== localTag) problems.push(`远端 tag v${version} 与本地指向不同：拒绝`)
      }
    }
  }

  // 工具链：缺失项全部收集后一次列出。
  for (const tool of ['git', 'node', 'gh', 'xvfb-run', '7z']) {
    if (!onPath(d, tool)) problems.push(`缺少工具：${tool} 不在 PATH`)
  }
  if (onPath(d, 'gh')) {
    const auth = run(d, 'gh', ['auth', 'status'])
    if (auth.status !== 0) problems.push('gh 未登录：先 gh auth login')
  }
  const sdk = androidSdkDir(d.env)
  if (!sdk || !d.fileExists(sdk)) problems.push('Android SDK 不可用：设置 ANDROID_HOME（或 ANDROID_SDK_ROOT）指向存在的 Sdk 目录')
  // Gradle 遇到两个变量指向不同目录会直接失败，而 Android 构建在桌面发布之后：在这里就拦下。
  const { ANDROID_HOME: sdkHome, ANDROID_SDK_ROOT: sdkRoot } = d.env
  if (sdkHome && sdkRoot && resolve(sdkHome) !== resolve(sdkRoot)) {
    problems.push(`ANDROID_HOME（${sdkHome}）与 ANDROID_SDK_ROOT（${sdkRoot}）指向不同的 Android SDK：只保留 Linux 原生 SDK，unset 另一个`)
  }
  if (!d.fileExists(keystorePropsPath(d.env))) {
    problems.push('签名 keystore 配置缺失：先 node scripts/android-keystore.mts 或设置 DSH_KEYSTORE_PROPS')
  }
  // 正式包必须内置家里两张根证书（packaging/release-packages-embed-home-roots）：来源不合规就在任何写操作之前停下。
  const readOrEmpty = (path: string): string => (d.fileExists(path) ? d.readFile(path) : '')
  const roots = homeRootsProblems(d.env, {
    home: d.env.HOME,
    read: readOrEmpty,
    pinned: () => parseFingerprints(readOrEmpty(join(d.repo, FINGERPRINTS_FILE))),
  })
  problems.push(...roots.map((p) => `家里根证书：${p}`))
  const updatesDir = d.env.DSH_UPDATES_DIR
  if (!updatesDir) problems.push('DSH_UPDATES_DIR 未设置：diagserve 的 updates 自托管更新目录是强制同步目标')
  else if (!d.fileExists(updatesDir)) problems.push(`DSH_UPDATES_DIR 目录不存在：${updatesDir}`)
  else if (readManifest(d, updatesDir) === 'invalid') problems.push(`${join(updatesDir, 'latest.json')} 不是合法 JSON：人工修复后再发版`)
  const javaHome = d.env.JAVA_HOME
  if (!javaHome) problems.push('JAVA_HOME 未设置：需要 JDK 17+')
  else {
    const jv = run(d, join(javaHome, 'bin', 'java'), ['-version'])
    const major = jv.status === 0 ? javaMajor(`${jv.stderr}\n${jv.stdout}`) : null
    if (major === null || major < 17) problems.push(`JAVA_HOME 不是 JDK 17+（${javaHome}，检测到 ${String(major)}）`)
  }
  // verify-cross 要用 curl 探测运行中的自托管更新服务：curl 不可用、探测地址取值非法都在预检拦下。
  const curl = run(d, 'curl', ['--version'])
  if (curl.status !== 0) problems.push(`curl 不可用：verify-cross 需要用 curl 探测运行中的更新服务（${reason(curl)}）`)
  const updatesUrl = (d.env.DSH_UPDATES_URL ?? '').trim()
  if (updatesUrl !== '' && updatesUrl !== 'off' && !/^https?:\/\//.test(updatesUrl)) {
    problems.push(`DSH_UPDATES_URL 须以 http:// 或 https:// 开头，或设为 off 关闭探测（实际：${redactUrl(updatesUrl)}）`)
  }
  try {
    readRegressionCommand(d)
  } catch (e) {
    problems.push((e as Error).message)
  }

  return { mode, problems }
}

// ── check-version ───────────────────────────────────────────────────────

export interface CheckLine {
  status: 'OK' | 'FAIL' | 'SKIP'
  item: string
  detail?: string
}

function check(item: string, ok: boolean, detail: string): CheckLine {
  return ok ? { status: 'OK', item } : { status: 'FAIL', item, detail }
}

/** A 层：直接可读的版本出现点。strict=true（发版流程内）时 tag 与 DSH_UPDATES_DIR 不得 SKIP。 */
export function checkVersionA(d: ReleaseDeps, expect: string, strict: boolean): CheckLine[] {
  const lines: CheckLine[] = []
  try {
    const v = packageVersion(d)
    lines.push(check('package.json version', v === expect, `实际 ${v}`))
  } catch (e) {
    lines.push({ status: 'FAIL', item: 'package.json version', detail: (e as Error).message })
  }
  try {
    const lock = JSON.parse(d.readFile(join(d.repo, 'package-lock.json'))) as { version?: string; packages?: Record<string, { version?: string }> }
    lines.push(check('package-lock.json version', lock.version === expect, `实际 ${String(lock.version)}`))
    const root = lock.packages?.['']?.version
    lines.push(check('package-lock.json packages[""].version', root === expect, `实际 ${String(root)}`))
  } catch (e) {
    lines.push({ status: 'FAIL', item: 'package-lock.json', detail: (e as Error).message })
  }

  const tag = tagCommit(d, expect)
  if (tag === null) {
    lines.push(strict ? { status: 'FAIL', item: `tag v${expect}`, detail: '不存在' } : { status: 'SKIP', item: `tag v${expect} 的 package.json`, detail: 'tag 不存在' })
  } else {
    const shown = out(d, 'git', ['show', `v${expect}:package.json`])
    let tv = '不可读'
    try {
      if (shown !== null) tv = versionFromManifest(shown)
    } catch {
      tv = '非法'
    }
    lines.push(check(`tag v${expect} 的 package.json`, tv === expect, `实际 ${tv}`))
  }

  const updatesDir = d.env.DSH_UPDATES_DIR
  if (!updatesDir) {
    lines.push(strict ? { status: 'FAIL', item: 'latest.json', detail: 'DSH_UPDATES_DIR 未设置' } : { status: 'SKIP', item: 'latest.json 与产物文件名', detail: 'DSH_UPDATES_DIR 未设置' })
    return lines
  }
  const manifest = readManifest(d, updatesDir)
  if (manifest === null || manifest === 'invalid') {
    lines.push({ status: 'FAIL', item: 'latest.json', detail: manifest === null ? '不存在' : '不是合法 JSON' })
    return lines
  }
  lines.push(check('latest.json version_name', manifest.version_name === expect, `实际 ${String(manifest.version_name)}`))
  lines.push(check('latest.json version_code', manifest.version_code === versionCodeOf(expect), `实际 ${String(manifest.version_code)}，期望 ${versionCodeOf(expect)}`))
  const files: Array<[string, string, unknown]> = [
    ['Android APK', apkArtifactName(expect), apkArtifactName(expect)],
  ]
  for (const [label, name, listed] of files) {
    const exists = d.fileExists(join(updatesDir, name))
    lines.push(check(`产物文件名 ${label} ${name}`, listed === name && exists, `清单为 ${String(listed)}，文件${exists ? '存在' : '缺失'}`))
  }

  // office 三条目过渡期语义（三条目逐条各出一行，item 文案含条目键名）：strict=true 必须齐全、版本等于目标
  // 且文件在位；strict=false 且三个 office 键全部不存在（尚未发过 office 产物的历史清单）则 SKIP，
  // 只要任一 office 键存在就三条目全部严格校验，半残清单必须暴露为失败。
  const officeNames = officeArtifactNames(expect)
  const officeEntries: Array<[string, string]> = [
    ['office-windows', officeNames.windows],
    ['office-macos', officeNames.macosZip],
    ['office-linux', officeNames.linuxAppImage],
  ]
  const officeKeysPresent = officeEntries.filter(([key]) => manifest[key] !== undefined)
  if (!strict && officeKeysPresent.length === 0) {
    for (const [key, name] of officeEntries) {
      lines.push({ status: 'SKIP', item: `latest.json ${key}.version 与 产物文件名 ${key} ${name}`, detail: 'latest.json 无 office 键（尚未发过 office 产物）' })
    }
  } else {
    for (const [key, name] of officeEntries) {
      const entry = sub(manifest, key)
      const exists = d.fileExists(join(updatesDir, name))
      lines.push(check(`latest.json ${key}.version`, entry.version === expect, `实际 ${String(entry.version)}`))
      lines.push(check(`产物文件名 ${key} ${name}`, entry.file === name && exists, `清单为 ${String(entry.file)}，文件${exists ? '存在' : '缺失'}`))
    }
  }
  return lines
}

function literalVersion(s: string): boolean {
  return /\d+\.\d+\.\d+/.test(s)
}

/** 取 `<name> {` 起到配对右括号为止的块内容；找不到返回 null。 */
export function extractBlock(source: string, name: string): string | null {
  const m = new RegExp(`\\b${name}\\s*\\{`).exec(source)
  if (!m) return null
  let depth = 0
  for (let i = m.index + m[0].length - 1; i < source.length; i++) {
    if (source[i] === '{') depth++
    else if (source[i] === '}') {
      depth--
      if (depth === 0) return source.slice(m.index + m[0].length, i)
    }
  }
  return null
}

/** B 层：构建期派生点负向防硬编码断言（只校验派生点仍绑定 package.json 派生值，不重写派生逻辑）。 */
export function checkSources(read: (rel: string) => string): CheckLine[] {
  const lines: CheckLine[] = []

  const gradle = read('android/app/build.gradle.kts')
  const block = extractBlock(gradle, 'defaultConfig')
  const gradleOk =
    /val \(appVersionName, appVersionCode\) = versionFromPackageJson\(\)/.test(gradle) &&
    block !== null &&
    /versionName\s*=\s*appVersionName\b/.test(block) &&
    /versionCode\s*=\s*appVersionCode\b/.test(block) &&
    !/versionName\s*=\s*"/.test(block) &&
    !/versionCode\s*=\s*\d/.test(block) &&
    !literalVersion(block)
  lines.push(check('B build.gradle.kts defaultConfig 绑定 appVersionName/appVersionCode', gradleOk, 'defaultConfig 缺少派生绑定或出现字面量版本'))

  const builder = read('electron-builder.yml')
  const names = [...builder.matchAll(/^\s*artifactName:\s*(.+)$/gm)].map((m) => m[1])
  lines.push(check('B electron-builder.yml artifactName 用 ${version}', names.length > 0 && names.every((n) => n.includes('${version}') && !literalVersion(n)), `artifactName ${JSON.stringify(names)}`))
  lines.push(check('B electron-builder.yml 顶层无字面 version:', !/^version\s*:/m.test(builder), '出现顶层 version: 键'))

  return lines
}

function printLines(d: ReleaseDeps, lines: CheckLine[]): number {
  let failed = 0
  for (const l of lines) {
    if (l.status === 'FAIL') failed++
    const text = `${l.status.padEnd(4)} ${l.item}${l.detail && l.status !== 'OK' ? `：${l.detail}` : ''}`
    if (l.status === 'FAIL') d.err(text)
    else d.out(text)
  }
  return failed
}

export function runCheckVersion(d: ReleaseDeps, expect?: string, strict = false): number {
  let target = expect
  if (target === undefined) {
    try {
      target = packageVersion(d)
    } catch (e) {
      d.err(`check-version：${(e as Error).message}`)
      return EXIT_FAIL
    }
  }
  const lines = [...checkVersionA(d, target, strict), ...checkSources((rel) => d.readFile(join(d.repo, rel)))]
  const failed = printLines(d, lines)
  if (failed > 0) {
    d.err(`check-version FAIL：${failed} 项不一致（目标 ${target}）`)
    return EXIT_FAIL
  }
  d.out(`check-version OK：${target}`)
  return 0
}

// ── 2–12. 写步骤 ────────────────────────────────────────────────────────

export interface ReleaseState {
  version: string
  mode: ReleaseMode
  yes: boolean
  mergeSha?: string
  runId?: string
  pushed: string[]
}

export type StepFn = (d: ReleaseDeps, s: ReleaseState) => number

function failWith(d: ReleaseDeps, message: string): number {
  d.err(message)
  return EXIT_FAIL
}

export const bump: StepFn = (d, s) => {
  if (packageVersion(d) === s.version) {
    d.out(`跳过：package.json 已是 ${s.version}`)
    return 0
  }
  const nv = run(d, 'npm', ['version', s.version, '--no-git-tag-version'])
  if (nv.status !== 0) return failWith(d, `npm version 失败：${reason(nv)}`)
  const lock = JSON.parse(d.readFile(join(d.repo, 'package-lock.json'))) as { version?: string; packages?: Record<string, { version?: string }> }
  if (packageVersion(d) !== s.version || lock.version !== s.version || lock.packages?.['']?.version !== s.version) {
    return failWith(d, 'npm version 后 package.json 与 package-lock.json 未同步到目标版本')
  }
  const status = run(d, 'git', ['status', '--porcelain'])
  const changed = status.stdout.split('\n').filter((l) => l.trim() !== '').map((l) => l.slice(3)).sort()
  if (status.status !== 0 || changed.join(',') !== 'package-lock.json,package.json') {
    return failWith(d, `升版只允许改 package.json 与 package-lock.json（实际：${changed.join(', ')}）`)
  }
  const add = run(d, 'git', ['add', 'package.json', 'package-lock.json'])
  if (add.status !== 0) return failWith(d, `git add 失败：${reason(add)}`)
  const commit = run(d, 'git', ['commit', '-m', bumpMessage(s.version)])
  if (commit.status !== 0) return failWith(d, `升版提交失败：${reason(commit)}`)
  d.out(`升版提交：${out(d, 'git', ['rev-parse', '--short', 'HEAD']) ?? '?'} ${bumpMessage(s.version)}`)
  return 0
}

export const regression: StepFn = (d, s) => {
  if (tagCommit(d, s.version) !== null) {
    d.out(`跳过：tag v${s.version} 已存在（回归在打 tag 之前已通过）`)
    return 0
  }
  const command = readRegressionCommand(d)
  const log = regressionLogPath(s.version)
  d.out(`完整回归（xvfb-run -a 包住 config.yaml 命令原文），日志 ${log}`)
  const r = run(d, 'xvfb-run', ['-a', 'bash', '-c', command], { stdio: { logFile: log } })
  if (r.status !== 0) {
    return failWith(d, `完整回归失败（退出码 ${String(r.status)}${r.error ? `，${r.error}` : ''}），日志 ${log}；e2e 偶发 flaky 时按 lesson electron-e2e-window-open 重跑一次`)
  }
  d.out(`完整回归通过（退出码 0），日志 ${log}`)
  return 0
}

export const merge: StepFn = (d, s) => {
  const already = run(d, 'git', ['merge-base', '--is-ancestor', 'dev', 'main'])
  const co = run(d, 'git', ['checkout', 'main'])
  if (co.status !== 0) return failWith(d, `git checkout main 失败：${reason(co)}`)
  if (already.status === 0) {
    const same = run(d, 'git', ['diff', '--quiet', 'main', 'dev'])
    if (same.status !== 0) return failWith(d, 'main 已包含 dev 但 tree 与 dev 不一致：人工核查 main')
    s.mergeSha = out(d, 'git', ['rev-parse', 'HEAD']) ?? undefined
    d.out(`跳过：dev 已合入 main（${(s.mergeSha ?? '').slice(0, 12)}）`)
    return 0
  }
  const main = out(d, 'git', ['rev-parse', 'main'])
  const originMain = out(d, 'git', ['rev-parse', 'origin/main'])
  if (main === null || main !== originMain) return failWith(d, '本地 main 与 origin/main 不一致：先对齐再发版')
  const m = run(d, 'git', ['merge', '--no-ff', 'dev', '-m', mergeMessage(s.version)])
  if (m.status !== 0) return failWith(d, `git merge --no-ff dev 失败：${reason(m)}；用 git merge --abort 回滚后排查`)
  const same = run(d, 'git', ['diff', '--quiet', 'main', 'dev'])
  if (same.status !== 0) {
    return failWith(d, '合并后 main 的 tree 与 dev 不一致：本地合并尚未推送，人工核查（冲突中用 git merge --abort，已提交可 git reset --hard origin/main 撤销本地合并）')
  }
  s.mergeSha = out(d, 'git', ['rev-parse', 'HEAD']) ?? undefined
  d.out(`合并提交 ${(s.mergeSha ?? '').slice(0, 12)}，tree 与 dev 一致；HEAD 留在 main`)
  return 0
}

export const tag: StepFn = (d, s) => {
  const head = out(d, 'git', ['rev-parse', 'HEAD'])
  if (head === null) return failWith(d, 'git rev-parse HEAD 失败')
  const existing = tagCommit(d, s.version)
  if (existing !== null) {
    if (existing !== head) return failWith(d, `tag v${s.version} 已存在但指向 ${existing.slice(0, 12)}，不是合并提交 ${head.slice(0, 12)}`)
    d.out(`复用：tag v${s.version} 已指向合并提交`)
    return 0
  }
  const t = run(d, 'git', ['tag', `v${s.version}`])
  if (t.status !== 0) return failWith(d, `git tag 失败：${reason(t)}`)
  if (tagCommit(d, s.version) !== head) return failWith(d, `tag v${s.version} 未指向合并提交`)
  d.out(`tag v${s.version} → ${head.slice(0, 12)}`)
  return 0
}

export const push: StepFn = (d, s) => {
  if (!s.yes) return failWith(d, '推送需要 --yes')
  const refs = ['dev', 'main', `refs/tags/v${s.version}`]
  for (const ref of refs) {
    const p = run(d, 'git', ['push', 'origin', ref])
    if (p.status !== 0) {
      const rest = refs.slice(refs.indexOf(ref))
      return failWith(d, `git push origin ${ref} 失败：${reason(p)}；已推：${s.pushed.join('、') || '无'}；未推：${rest.join('、')}`)
    }
    s.pushed.push(ref)
    d.out(`已推 origin ${ref}`)
  }
  return 0
}

/** await/sync 前确保 HEAD 在 v<版本> 指向的合并提交（续跑从 dev 进来时显式切 main）。 */
function ensureOnTag(d: ReleaseDeps, s: ReleaseState): string | null {
  const target = tagCommit(d, s.version)
  if (target === null) return `tag v${s.version} 不存在`
  if (out(d, 'git', ['rev-parse', 'HEAD']) !== target) {
    const co = run(d, 'git', ['checkout', 'main'])
    if (co.status !== 0) return `git checkout main 失败：${reason(co)}`
  }
  if (out(d, 'git', ['rev-parse', 'HEAD']) !== target) return `HEAD 不在 tag v${s.version} 提交上`
  return null
}

function releasePublished(d: ReleaseDeps, version: string): boolean {
  const r = run(d, 'gh', ['release', 'view', `v${version}`, '--json', 'isDraft'])
  if (r.status !== 0) return false
  try {
    return (JSON.parse(r.stdout) as { isDraft?: boolean }).isDraft === false
  } catch {
    return false
  }
}

export const awaitRelease: StepFn = (d, s) => {
  const off = ensureOnTag(d, s)
  if (off) return failWith(d, off)
  if (releasePublished(d, s.version)) {
    d.out(`跳过等待：Release v${s.version} 已正式发布`)
    return 0
  }
  const sha = tagCommit(d, s.version) ?? ''
  const timeoutMs = d.awaitTimeoutMs ?? AWAIT_TIMEOUT_MS
  const resumeHintText = `续跑：npm run release -- ${s.version} --yes`
  const deadline = d.now() + timeoutMs
  for (;;) {
    const r = run(d, 'gh', ['run', 'list', '--workflow', 'release.yml', '--commit', sha, '--json', 'databaseId,status,conclusion', '--limit', '1'])
    let latest: { databaseId?: number; status?: string; conclusion?: string } | undefined
    if (r.status === 0) {
      try {
        latest = (JSON.parse(r.stdout) as Array<typeof latest>)[0]
      } catch {
        latest = undefined
      }
    }
    if (latest?.status === 'completed') {
      s.runId = String(latest.databaseId)
      if (latest.conclusion !== 'success') {
        // 失败 job 明细：给「哪个 job 挂了、它的 id」，让下一步 rerun 不用猜
        const jobs = run(d, 'gh', ['run', 'view', s.runId, '--json', 'jobs'])
        try {
          const list = ((JSON.parse(jobs.stdout) as { jobs?: Array<{ name?: string; databaseId?: number; conclusion?: string }> }).jobs ?? [])
            .filter((j) => j.conclusion !== 'success' && j.conclusion !== 'skipped' && j.conclusion !== null)
          for (const j of list) d.err(`失败 job：${j.name ?? '(无名)'}（id=${String(j.databaseId)}，conclusion=${String(j.conclusion)}）`)
        } catch {
          d.err(`未能读取失败 job 明细（gh run view ${s.runId} --json jobs），可用 gh run view ${s.runId} 查看`)
        }
        return failWith(
          d,
          `Release run ${s.runId} 结论 ${String(latest.conclusion)}：gh run view ${s.runId} --log-failed 排查。` +
            `重跑失败 job：gh run rerun ${s.runId} --failed；成功后${resumeHintText}`,
        )
      }
      if (!releasePublished(d, s.version)) return failWith(d, `Release run ${s.runId} 成功但 Release v${s.version} 不是正式发布状态`)
      d.out(`Release run ${s.runId} success，Release v${s.version} 已正式发布`)
      return 0
    }
    if (d.now() >= deadline) {
      return failWith(
        d,
        `等待 Release 工作流超时（${Math.round(timeoutMs / 60_000)} 分钟）：gh run list --workflow release.yml 排查；` +
          `若 run 仍在排队/进行可继续等待后${resumeHintText}`,
      )
    }
    d.out(`等待 Release 工作流：${latest ? `run ${String(latest.databaseId)} ${String(latest.status)}` : '尚未出现'}，${AWAIT_INTERVAL_MS / 1000} 秒后再查`)
    d.sleep(AWAIT_INTERVAL_MS)
  }
}

type Platform = 'android' | 'office'

function releaseAssets(d: ReleaseDeps, version: string): string[] | null {
  const r = run(d, 'gh', ['release', 'view', `v${version}`, '--json', 'assets'])
  if (r.status !== 0) return null
  try {
    return ((JSON.parse(r.stdout) as { assets?: Array<{ name?: string }> }).assets ?? []).map((a) => a.name ?? '')
  } catch {
    return null
  }
}

/** 平台已同步（续跑跳过）：清单条目已是目标版本且产物在位；Android 另需 Release 已有 APK 资产。 */
function alreadySynced(d: ReleaseDeps, s: ReleaseState, platform: Platform): boolean {
  const dir = d.env.DSH_UPDATES_DIR ?? ''
  const manifest = readManifest(d, dir)
  if (manifest === null || manifest === 'invalid') return false
  if (platform === 'android') {
    const apk = apkArtifactName(s.version)
    return manifest.version_name === s.version && d.fileExists(join(dir, apk)) && (releaseAssets(d, s.version) ?? []).includes(apk)
  }
  const names = officeArtifactNames(s.version)
  const allVersions = (['office-windows', 'office-macos', 'office-linux'] as const).every(
    (key) => sub(manifest, key).version === s.version
  )
  const allFiles = [names.windows, names.macosDmg, names.macosZip, names.linuxAppImage, names.linuxDeb].every((name) =>
    d.fileExists(join(dir, name))
  )
  return allVersions && allFiles
}

function syncStep(platform: Platform): StepFn {
  return (d, s) => {
    const off = ensureOnTag(d, s)
    if (off) return failWith(d, off)
    if (alreadySynced(d, s, platform)) {
      d.out(`跳过：${platform} 已同步到 ${s.version}`)
      return 0
    }
    const env: NodeJS.ProcessEnv = { DSH_UPDATES_DIR: d.env.DSH_UPDATES_DIR }
    const sdk = androidSdkDir(d.env)
    if (platform === 'android' && sdk) env.ANDROID_HOME = sdk
    const r = run(d, 'node', [`scripts/${platform}-release.mts`], { stdio: 'inherit', env })
    if (r.status !== 0) {
      return failWith(d, `${platform}-release 失败（退出码 ${String(r.status)}）：已推 main 与 tag，修复后重跑同一命令续跑同步`)
    }
    return 0
  }
}

export const syncAndroid = syncStep('android')
export const syncOffice = syncStep('office')

export function expectedAssets(version: string): string[] {
  const apk = apkArtifactName(version)
  const office = officeArtifactNames(version)
  return [
    `dsh-office_${version}_linux_amd64.AppImage`,
    `dsh-office_${version}_linux_amd64.deb`,
    office.windows,
    office.macosDmg,
    office.macosZip,
    apk,
    `${apk}.sha256`,
    'SHA256SUMS',
  ]
}

// ── verify-cross：探测运行中的自托管更新服务 ─────────────────────────────
// packaging/release-probes-running-update-service：只核对更新目录里的文件证明不了客户端能下载——
// v1.19.0 发版后本机 diagserve 仍是旧二进制、缺 dsh-office_ 白名单，文件齐全而安装包全部 404。

/** 探测的默认基址：diagserve serve 的默认 loopback 监听地址（DSH_UPDATES_URL 未设置时）。 */
const UPDATES_URL_DEFAULT = 'http://127.0.0.1:18791'
const PROBE_ITEM = '更新服务探测'
const PROBE_FIX = '改过 tools/diagserve 须按 RUNBOOK 升级小节重建安装并 restart，再续跑 npm run release -- <版本> --yes'

/** 探测基址：DSH_UPDATES_URL 去首尾空白与尾部斜杠；未设置为默认 loopback 地址。 */
function resolveUpdatesUrl(env: NodeJS.ProcessEnv): string {
  const raw = (env.DSH_UPDATES_URL ?? '').trim().replace(/\/+$/, '')
  return raw === '' ? UPDATES_URL_DEFAULT : raw
}

/** redactUrl 的占位：取值解析不出 http(s) 地址时只输出它，绝不回显原串。 */
const REDACTED_URL = '<无法解析的地址>'

/**
 * 输出用的地址脱敏（preflight 的取值非法文案与探测的全部 FAIL detail 都经它输出）：去掉 userinfo（user:pass@）
 * 与 query（问号及其后内容），只留 scheme、host、port 与 path。取值不以 http:// 或 https:// 开头（例如没写 scheme 的
 * user:pass@host 会被 URL 解析成 scheme=user 而原样回显）、或 URL 解析失败，一律返回占位——DSH_UPDATES_URL 若被人
 * 写了凭据，不能跟着文案进终端与发版日志。curl 请求本身仍用原地址。
 */
function redactUrl(url: string): string {
  if (!/^https?:\/\//.test(url)) return REDACTED_URL
  try {
    const u = new URL(url)
    u.username = ''
    u.password = ''
    u.search = ''
    u.hash = ''
    return u.toString()
  } catch {
    return REDACTED_URL
  }
}

/**
 * 探测运行中的自托管更新服务是否真在分发本次版本，返回与 check-version 同形的 CheckLine。
 * 只经 runner 同步跑 curl，步骤机保持同步：
 * 1. DSH_UPDATES_URL=off → 恰一条 SKIP（带修复提示），不发请求。
 * 2. GET /dsh-updates/latest.json（状态码由 -w 附在输出末行）：curl 非零退出、非 200、正文不是 JSON、
 *    version_name 与 office-windows / office-macos / office-linux 的 version 任一不等于本次版本，
 *    都是恰一条 FAIL 并短路——不可达时不逐个等满六次超时。
 * 3. 对本次版本的 Electron 五件安装包与 Android APK 逐个 HEAD：状态行非 200、无 Content-Length 或其为 0、
 *    curl 非零退出，都记入失败清单，汇总成一条 FAIL。
 * 失败文案点名未分发的路径与原因（HTTP 状态或 curl 的错误），地址一律经 redactUrl 脱敏，并指向 RUNBOOK 的升级小节。
 */
export function probeUpdateSource(d: Pick<ReleaseDeps, 'runner' | 'env'>, version: string): CheckLine[] {
  if ((d.env.DSH_UPDATES_URL ?? '').trim() === 'off') {
    return [{ status: 'SKIP', item: PROBE_ITEM, detail: `DSH_UPDATES_URL=off：未探测运行中的自托管更新服务；${PROBE_FIX}` }]
  }
  const base = resolveUpdatesUrl(d.env)
  const fail = (what: string): CheckLine[] => [{ status: 'FAIL', item: PROBE_ITEM, detail: `${what}；${PROBE_FIX}` }]

  const manifestUrl = `${base}/dsh-updates/latest.json`
  const shownManifest = redactUrl(manifestUrl)
  const get = d.runner('curl', ['-sS', '--max-time', '5', '-w', '\n%{http_code}', manifestUrl])
  if (get.status !== 0) return fail(`运行中的更新服务不可达：GET ${shownManifest} 失败（${reason(get)}）`)
  const getLines = get.stdout.split('\n')
  const code = (getLines.pop() ?? '').trim()
  const body = getLines.join('\n')
  if (code !== '200') return fail(`运行中的更新服务未分发 ${shownManifest}（HTTP ${code || '无状态码'}）`)
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    return fail(`${shownManifest} 返回 200 但正文不是 JSON（首 60 字符：${JSON.stringify(body.slice(0, 60))}）`)
  }
  const manifest = parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {}
  const versions: Array<[string, unknown]> = [
    ['version_name', manifest.version_name],
    ['office-windows.version', sub(manifest, 'office-windows').version],
    ['office-macos.version', sub(manifest, 'office-macos').version],
    ['office-linux.version', sub(manifest, 'office-linux').version],
  ]
  const stale = versions.filter(([, got]) => got !== version).map(([key, got]) => `${key}=${String(got)}`)
  if (stale.length > 0) return fail(`运行中的更新服务清单不是本次版本 ${version}（${stale.join('、')}）`)

  const notServed: string[] = []
  for (const name of expectedAssets(version).filter((n) => n.startsWith('dsh-office_') || n.endsWith('.apk'))) {
    const url = `${base}/dsh-updates/${name}`
    const shown = redactUrl(url)
    const head = d.runner('curl', ['-sS', '-I', '--max-time', '5', url])
    if (head.status !== 0) {
      notServed.push(`${shown}（${reason(head)}）`)
      continue
    }
    const statusLine = (head.stdout.split('\n')[0] ?? '').trim()
    if (!/^HTTP\/\S+ 200\b/.test(statusLine)) {
      notServed.push(`${shown}（${statusLine || '无状态行'}）`)
      continue
    }
    const length = /^content-length:\s*(\d+)\s*$/im.exec(head.stdout)
    if (length === null || Number(length[1]) === 0) notServed.push(`${shown}（${length === null ? '无 Content-Length' : 'Content-Length 为 0'}）`)
  }
  if (notServed.length > 0) return fail(`运行中的更新服务未正确分发：${notServed.join('；')}`)
  return [{ status: 'OK', item: PROBE_ITEM }]
}

export const verifyCross: StepFn = (d, s) => {
  const dir = d.env.DSH_UPDATES_DIR ?? ''
  const lines = checkVersionA(d, s.version, true)
  const manifest = readManifest(d, dir)
  if (manifest !== null && manifest !== 'invalid') {
    const officeNames = officeArtifactNames(s.version)
    const files: Array<[string, string, unknown]> = [
      ['android', apkArtifactName(s.version), manifest.sha256],
      ['office-windows', officeNames.windows, sub(manifest, 'office-windows').sha256],
      ['office-macos', officeNames.macosZip, sub(manifest, 'office-macos').sha256],
      ['office-linux', officeNames.linuxAppImage, sub(manifest, 'office-linux').sha256],
    ]
    for (const [label, name, listed] of files) {
      const path = join(dir, name)
      const actual = d.fileExists(path) ? d.sha256File(path) : '缺失'
      lines.push(check(`sha256 ${label} 实算等于清单`, actual === listed, `实算 ${actual.slice(0, 12)}，清单 ${String(listed).slice(0, 12)}`))
    }
  }
  const assets = releaseAssets(d, s.version)
  if (assets === null) lines.push({ status: 'FAIL', item: `Release v${s.version} 资产`, detail: 'gh release view 失败' })
  else {
    const missing = expectedAssets(s.version).filter((n) => !assets.includes(n))
    lines.push(check(`Release v${s.version} 资产齐全`, missing.length === 0, `缺少 ${missing.join('、')}`))
  }
  lines.push(...probeUpdateSource(d, s.version))
  const failed = printLines(d, lines)
  return failed === 0 ? 0 : failWith(d, `交叉校验 ${failed} 项不一致`)
}

export const report: StepFn = (d, s) => {
  const email = out(d, 'git', ['config', 'user.email']) || '（未配置）'
  const login = out(d, 'gh', ['api', 'user', '--jq', '.login']) || '（未知）'
  const dir = d.env.DSH_UPDATES_DIR ?? ''
  const manifest = readManifest(d, dir)
  const m = manifest !== null && manifest !== 'invalid' ? manifest : {}
  const short = (v: unknown): string => String(v ?? '?').slice(0, 12)
  d.out('──── 发版报告 ────')
  d.out(`执行人：${email}（gh ${login}）`)
  d.out(`版本：${s.version}（${s.mode === 'fresh' ? '全新发版' : '续跑'}）`)
  d.out(`合并提交：${s.mergeSha ?? tagCommit(d, s.version) ?? '?'}  tag：v${s.version}`)
  d.out(`Release run：${s.runId ?? '（已正式发布，未等待）'}`)
  d.out(`sha256：android ${short(m.sha256)}`)
  d.out(
    `sha256：office-windows ${short(sub(m, 'office-windows').sha256)}  office-macos ${short(sub(m, 'office-macos').sha256)}  office-linux ${short(sub(m, 'office-linux').sha256)}`
  )
  return 0
}

export const STEPS: Record<Exclude<StepName, 'preflight'>, StepFn> = {
  bump,
  regression,
  merge,
  tag,
  push,
  'await-release': awaitRelease,
  'sync-android': syncAndroid,
  'sync-office': syncOffice,
  'verify-cross': verifyCross,
  report,
}

export function resumeHint(step: StepName, version: string): string {
  const again = `修复后在 dev 上重跑同一命令续跑：npm run release -- ${version} --yes（按仓库与远端真实状态续跑，不会重复升版或重复打 tag）`
  if (step === 'push' || step.startsWith('sync-') || step === 'await-release' || step === 'verify-cross') {
    return `已推 main 与 tag 的部分不可撤回；${again}`
  }
  return again
}

export function writePlan(version: string, mode: ReleaseMode, command: string): string[] {
  return [
    `bump：${mode === 'resume' ? '跳过（package.json 已是目标版本）' : `npm version ${version} --no-git-tag-version；git add package.json package-lock.json；git commit -m "${bumpMessage(version)}"`}`,
    `regression：xvfb-run -a bash -c "${command}"（日志 ${regressionLogPath(version)}）`,
    `merge：git checkout main；git merge --no-ff dev -m "${mergeMessage(version)}"；git diff --quiet main dev`,
    `tag：git tag v${version}（打在合并提交上）`,
    `push：git push origin dev；git push origin main；git push origin refs/tags/v${version}`,
    'await-release：gh run list --workflow release.yml --commit <合并提交> 轮询至 success',
    'sync：node scripts/android-release.mts；node scripts/office-release.mts（HEAD 在 tag 提交）',
    'verify-cross / report：latest.json、本地实算 sha256、Release 资产三方核对并输出报告',
    'finally：git checkout dev',
  ]
}

function backToDev(d: ReleaseDeps): void {
  if (out(d, 'git', ['branch', '--show-current']) === 'dev') return
  const co = run(d, 'git', ['checkout', 'dev'])
  if (co.status !== 0) d.err(`切回 dev 失败：${reason(co)}（请手动 git checkout dev）`)
  else d.out('已切回 dev')
}

export function runRelease(
  d: ReleaseDeps,
  opts: { version: string; dryRun: boolean; yes: boolean },
  steps: Record<Exclude<StepName, 'preflight'>, StepFn> = STEPS,
): number {
  const total = STEP_NAMES.length
  d.out(`==> [1/${total}] preflight`)
  const pf = preflight(d, opts.version)
  if (pf.problems.length > 0 || pf.mode === null) {
    d.err(`预检未通过（${pf.problems.length} 项）：`)
    for (const p of pf.problems) d.err(`  - ${p}`)
    d.err(`停在第 1 步 preflight；${resumeHint('preflight', opts.version)}`)
    return EXIT_FAIL
  }
  d.out(`预检通过（${pf.mode === 'fresh' ? '全新发版' : '续跑'}）`)
  const plan = writePlan(opts.version, pf.mode, readRegressionCommand(d))

  if (opts.dryRun) {
    d.out('DRY-RUN：只做预检与版本检查，不执行任何写操作')
    const code = runCheckVersion(d, undefined, false)
    d.out('DRY-RUN 步骤计划：')
    for (const line of plan) d.out(`  ${line}`)
    d.out('DRY-RUN 结束：未带 --yes 时真实运行会在任何写操作前停下')
    return code
  }
  if (!opts.yes) {
    d.out('将要执行的写操作：')
    for (const line of plan) d.out(`  ${line}`)
    d.err('未带 --yes：不执行任何写操作。确认无误后加 --yes 重跑')
    return EXIT_NEEDS_YES
  }

  const s: ReleaseState = { version: opts.version, mode: pf.mode, yes: opts.yes, pushed: [] }
  try {
    for (let i = 1; i < total; i++) {
      const name = STEP_NAMES[i] as Exclude<StepName, 'preflight'>
      d.out(`==> [${i + 1}/${total}] ${name}`)
      const code = steps[name](d, s)
      if (code !== 0) {
        d.err(`停在第 ${i + 1} 步 ${name}；${resumeHint(name, opts.version)}`)
        return code
      }
    }
    d.out(`==> 发版完成：v${opts.version}`)
    return 0
  } finally {
    backToDev(d)
  }
}

export function main(argv: string[] = process.argv.slice(2), d: ReleaseDeps = defaultDeps()): number {
  const args = parseArgs(argv)
  if (args.kind === 'help') {
    d.out(USAGE)
    return 0
  }
  if (args.kind === 'error') {
    d.err(`release：${args.message}`)
    d.err(USAGE)
    return EXIT_FAIL
  }
  if (args.kind === 'check-version') return runCheckVersion(d, args.expect, false)
  if (args.awaitTimeoutMinutes !== undefined) {
    d = { ...d, awaitTimeoutMs: args.awaitTimeoutMinutes * 60_000 }
  }
  if (args.dryRun) return runRelease(d, args)
  // 真跑（含 needs-yes 提示路径之前的判断之外）：--yes 才占运行锁；dry-run / 提示路径零副作用不碰锁。
  // needs-yes 只打印计划，无并发风险，不占锁。
  if (!args.yes) return runRelease(d, args)
  const lock = acquireReleaseLock(d, args.version, args.logFile, d.pidAlive ?? (() => true))
  if (!lock.ok) {
    d.err(`release：${lock.message}`)
    return EXIT_FAIL
  }
  try {
    return runRelease(d, args)
  } finally {
    releaseReleaseLock(d.env)
  }
}

// 仅作为 node 直运行的入口脚本时执行；被测试导入时不触发。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
