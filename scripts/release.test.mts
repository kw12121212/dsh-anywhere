// release.mts 的单测（release-pipeline 变更；技术标准 packaging/release-single-entry）。
// 判定与编排用「模拟 git 状态」的假 Runner 锁定（不真跑 gh/gradle/xvfb）；bump、merge、tag、push
// 四个 git 写步骤用临时 git 仓库加本地 bare origin 真跑，断言真实提交、合并树与远端引用。
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backupCA, homeCA, publicCA } from '../src/main/home/testkit.ts'
import { officeArtifactNames } from '../src/main/office-dist.ts'
import { pinnedFor } from './home-roots-testkit.mts'
import {
  AWAIT_INTERVAL_MS,
  AWAIT_TIMEOUT_MS,
  EXIT_FAIL,
  EXIT_NEEDS_YES,
  STEP_NAMES,
  STEPS,
  androidSdkDir,
  awaitRelease,
  bump,
  bumpMessage,
  checkSources,
  checkVersionA,
  acquireReleaseLock,
  compareVersions,
  createSpawnRunner,
  defaultDeps,
  expectedAssets,
  extractBlock,
  javaMajor,
  main,
  merge,
  mergeMessage,
  parseArgs,
  preflight,
  probeUpdateSource,
  push,
  readRegressionCommand,
  releaseLockPath,
  releaseReleaseLock,
  regression,
  report,
  resolveSpawn,
  resumeHint,
  runCheckVersion,
  runRelease,
  syncAndroid,
  syncOffice,
  tag,
  verifyCross,
} from './release.mts'
import type { ReleaseDeps, ReleaseRunnerOptions, ReleaseState, StepFn, StepName } from './release.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
// 本文件以真跑 git 仓库与 npm 的夹具为主，进程启动在 Windows 上更慢，整套并行时单条可能贴近默认 5s 上限；
// 统一放宽到 30s，避免同一批断言在不同负载下时过时不过。假 Runner 用例本身是毫秒级，不受影响。
vi.setConfig({ testTimeout: 30_000 })
const REPO = '/repo'
const UPD = '/updates'
const ROOTS = '/home/u/.config/dsh-anywhere/home-roots.pem'
const PINNED = `${REPO}/scripts/home-root-fingerprints.json`
const SOURCES = ['android/app/build.gradle.kts', 'electron-builder.yml']
const REGRESSION = 'npm ci && npm run typecheck && echo regression-ok'

// ── 模拟 git/gh 状态的假 Runner ─────────────────────────────────────────

interface Sim {
  branch: string
  refs: Record<string, string>
  tags: Record<string, string>
  remoteTags: Record<string, string>
  porcelain: string
  mainIsMerge: boolean
  treeSame: boolean
  devInMain: boolean
  originMainInMain: boolean
  aheadBehind: string
  devSubject: string
  devFiles: string
  ghAuth: number
  javaOut: string
  tagPackageVersion: string
}

type Call = { cmd: string; args: string[]; opts?: ReleaseRunnerOptions; head: string; branch: string }
type Result = { status: number; stdout: string; stderr: string }
type Override = (cmd: string, args: string[], sim: Sim) => Result | undefined

function ok(stdout = ''): Result {
  return { status: 0, stdout, stderr: '' }
}
function bad(stderr = 'boom', status = 1): Result {
  return { status, stdout: '', stderr }
}

function freshSim(over: Partial<Sim> = {}): Sim {
  return {
    branch: 'dev',
    refs: { dev: 'D1', 'origin/dev': 'D1', main: 'M0', 'origin/main': 'M0' },
    tags: {},
    remoteTags: {},
    porcelain: '',
    mainIsMerge: true,
    treeSame: false,
    devInMain: false,
    originMainInMain: true,
    aheadBehind: '0\t0',
    devSubject: 'feat: x',
    devFiles: 'src/a.ts',
    ghAuth: 0,
    javaOut: 'openjdk version "21.0.4" 2024-07-16',
    tagPackageVersion: '1.13.1',
    ...over,
  }
}

function simRunner(sim: Sim, overrides: Override[] = []): { run: (cmd: string, args: string[], opts?: ReleaseRunnerOptions) => Result; calls: Call[] } {
  const calls: Call[] = []
  const head = (): string => sim.refs[sim.branch] ?? ''
  const run = (cmd: string, args: string[], opts?: ReleaseRunnerOptions): Result => {
    calls.push({ cmd, args, opts, head: head(), branch: sim.branch })
    for (const o of overrides) {
      const r = o(cmd, args, sim)
      if (r) return r
    }
    const a = args.join(' ')
    if (cmd === 'git') {
      if (a === 'fetch origin') return ok()
      if (a === 'branch --show-current') return ok(`${sim.branch}\n`)
      if (a === 'status --porcelain') return ok(sim.porcelain)
      if (args[0] === 'rev-parse') {
        if (a === 'rev-parse -q --verify main^2') return sim.mainIsMerge ? ok('P2\n') : bad('', 1)
        const m = /^rev-parse -q --verify refs\/tags\/(v[\d.]+)\^\{commit\}$/.exec(a)
        if (m) return sim.tags[m[1]] ? ok(`${sim.tags[m[1]]}\n`) : bad('', 1)
        const ref = args[args.length - 1] === 'HEAD' ? sim.branch : args[args.length - 1]
        const sha = sim.refs[ref]
        return sha ? ok(`${sha}\n`) : bad('unknown revision', 128)
      }
      if (args[0] === 'ls-remote') {
        const m = /refs\/tags\/(v[\d.]+)$/.exec(args[3])
        const sha = m ? sim.remoteTags[m[1]] : undefined
        return ok(sha ? `${sha}\trefs/tags/${m?.[1]}\n` : '')
      }
      if (a === 'rev-list --left-right --count origin/dev...dev') return ok(`${sim.aheadBehind}\n`)
      if (a === 'log -1 --format=%s dev') return ok(`${sim.devSubject}\n`)
      if (args[0] === 'diff-tree') return ok(`${sim.devFiles}\n`)
      if (a === 'merge-base --is-ancestor origin/main main') return sim.originMainInMain ? ok() : bad('', 1)
      if (a === 'merge-base --is-ancestor dev main') return sim.devInMain ? ok() : bad('', 1)
      if (a === 'diff --quiet main dev') return sim.treeSame ? ok() : bad('', 1)
      if (args[0] === 'checkout') {
        sim.branch = args[1]
        return ok()
      }
      if (args[0] === 'show') return ok(JSON.stringify({ version: sim.tagPackageVersion }))
      if (a === 'config user.email') return ok('releaser@example.com\n')
      return ok()
    }
    if (cmd === 'gh') {
      if (a === 'auth status') return sim.ghAuth === 0 ? ok() : bad('not logged in')
      if (a === 'api user --jq .login') return ok('releaser\n')
      return ok()
    }
    // release.mts 用 node:path join 拼 java 路径，Windows 上是反斜杠；归一化后再匹配。
    if (cmd.replaceAll('\\', '/').endsWith('/bin/java')) return { status: 0, stdout: '', stderr: sim.javaOut }
    return ok()
  }
  return { run, calls }
}

interface Fake {
  deps: ReleaseDeps
  sim: Sim
  calls: Call[]
  outs: string[]
  errs: string[]
  files: Record<string, string>
  dirs: Set<string>
  sleeps: number[]
  clock: { t: number }
}

function manifest(version: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const code = compareVersions(version, '0.0.0') >= 0 ? version.split('.').map(Number).reduce((acc, n, i) => acc + n * [10000, 100, 1][i], 0) : 0
  const office = officeArtifactNames(version)
  return {
    version_name: version,
    version_code: code,
    sha256: 'a'.repeat(64),
    size: 10,
    // office 三条目（electron-cross-platform-packaging）：verifyCross 在 strict 模式要求齐全。
    'office-windows': { version, file: office.windows, sha256: 'd'.repeat(64), size: 40 },
    'office-macos': { version, file: office.macosZip, sha256: 'e'.repeat(64), size: 50 },
    'office-linux': { version, file: office.linuxAppImage, sha256: 'f'.repeat(64), size: 60 },
    ...over,
  }
}

/** 去掉 office 三条目的历史清单（v1.18.0 及更早的自托管 latest.json 形态）。 */
function legacyManifest(version: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  const { 'office-windows': _w, 'office-macos': _m, 'office-linux': _l, ...rest } = manifest(version)
  void _w
  void _m
  void _l
  return { ...rest, ...over }
}

/**
 * 默认的假 curl 扮演「运行中的更新服务正常」（verify-cross 探测用）：curl 可用；GET latest.json 返回 version 版
 * 的正常清单并以 -w 的形态把状态码附在末行；HEAD 一律 200 且带 Content-Length。用例把显式 overrides 排在前面
 * 覆盖出异常（simRunner 取第一个命中的 override）。
 */
function liveCurl(version: string): Override {
  return (c, a) => {
    if (c !== 'curl') return undefined
    if (a[0] === '--version') return ok('curl 8.5.0 (x86_64-pc-linux-gnu)\n')
    if (a.includes('-I')) return ok('HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: 1234\r\n\r\n')
    return ok(`${JSON.stringify(manifest(version))}\n200`)
  }
}

function fake(opts: { sim?: Partial<Sim>; overrides?: Override[]; env?: NodeJS.ProcessEnv; pkg?: string; files?: Record<string, string>; noDirs?: string[] } = {}): Fake {
  const sim = freshSim(opts.sim)
  const pkg = opts.pkg ?? '1.13.1'
  const { run, calls } = simRunner(sim, [...(opts.overrides ?? []), liveCurl(pkg)])
  const office = officeArtifactNames(pkg)
  const files: Record<string, string> = {
    [`${REPO}/package.json`]: JSON.stringify({ name: 'dsh-anywhere', version: pkg }),
    [`${REPO}/package-lock.json`]: JSON.stringify({ name: 'dsh-anywhere', version: pkg, packages: { '': { version: pkg } } }),
    [`${REPO}/.strict-spec-driven/config.yaml`]: `review_evidence:\n  project_regression:\n    method: complete_project_regression\n    command: ${REGRESSION}\n`,
    [`${UPD}/latest.json`]: JSON.stringify(manifest(pkg)),
    [`${UPD}/DSH-Anywhere-${pkg}.apk`]: 'apk',
    [`${UPD}/${office.windows}`]: 'office-exe',
    [`${UPD}/${office.macosZip}`]: 'office-zip',
    [`${UPD}/${office.linuxAppImage}`]: 'office-appimage',
    '/home/u/.config/dsh-anywhere/keys/keystore.properties': 'storeFile=x\n',
    [ROOTS]: homeCA.cert + backupCA.cert,
    [PINNED]: JSON.stringify(pinnedFor(homeCA.cert, backupCA.cert)),
    ...opts.files,
  }
  for (const rel of SOURCES) files[`${REPO}/${rel}`] = readFileSync(join(repoRoot, rel), 'utf8')
  const dirs = new Set([UPD, '/sdk', ...['git', 'node', 'gh', 'xvfb-run', '7z'].map((t) => `/bin/${t}`)])
  for (const d of opts.noDirs ?? []) dirs.delete(d)
  const outs: string[] = []
  const errs: string[] = []
  const sleeps: number[] = []
  const clock = { t: 0 }
  const shaOf: Record<string, string> = {
    [`${UPD}/DSH-Anywhere-${pkg}.apk`]: 'a'.repeat(64),
    [`${UPD}/${office.windows}`]: 'd'.repeat(64),
    [`${UPD}/${office.macosZip}`]: 'e'.repeat(64),
    [`${UPD}/${office.linuxAppImage}`]: 'f'.repeat(64),
  }
  // release.mts 用 node:path join 构造路径，Windows 上得到反斜杠；假文件系统的键是正斜杠字面量，
  // 两边不归一化就永远 ENOENT。查找时两边都归一化，键本身保持原样（测试会直接改 f.files）。
  const norm = (p: string): string => p.replaceAll('\\', '/')
  const findKey = (map: Record<string, string>, p: string): string | undefined => {
    const target = norm(p)
    if (target in map) return target
    return Object.keys(map).find((k) => norm(k) === target)
  }
  const hasDir = (p: string): boolean => {
    const target = norm(p)
    if (dirs.has(target)) return true
    for (const d of dirs) if (norm(d) === target) return true
    return false
  }
  const deps: ReleaseDeps = {
    repo: REPO,
    runner: run,
    env: { PATH: '/bin', HOME: '/home/u', ANDROID_HOME: '/sdk', DSH_UPDATES_DIR: UPD, JAVA_HOME: '/jdk', ...opts.env },
    fileExists: (p) => findKey(files, p) !== undefined || hasDir(p),
    readFile: (p) => {
      const key = findKey(files, p)
      if (key === undefined) throw new Error(`ENOENT ${p}`)
      return files[key]
    },
    sha256File: (p) => {
      const key = findKey(shaOf, p)
      return key === undefined ? 'f'.repeat(64) : shaOf[key]
    },
    sleep: (ms) => {
      sleeps.push(ms)
      clock.t += ms
    },
    now: () => clock.t,
    out: (l) => outs.push(l),
    err: (l) => errs.push(l),
  }
  return { deps, sim, calls, outs, errs, files, dirs, sleeps, clock }
}

const WRITE = (c: Call): boolean =>
  (c.cmd === 'git' && ['push', 'tag', 'merge', 'commit', 'add', 'checkout'].includes(c.args[0])) ||
  c.cmd === 'npm' ||
  c.cmd === 'xvfb-run' ||
  (c.cmd === 'node' && c.args[0]?.startsWith('scripts/'))

function state(over: Partial<ReleaseState> = {}): ReleaseState {
  return { version: '1.13.1', mode: 'resume', yes: true, pushed: [], ...over }
}

/** 续跑态：package.json 已是 1.13.1，tag 指向 main 的发版合并提交，dev 已推。 */
const RESUME: Partial<Sim> = {
  refs: { dev: 'D2', 'origin/dev': 'D2', main: 'M1', 'origin/main': 'M1' },
  tags: { 'v1.13.1': 'M1' },
  remoteTags: { 'v1.13.1': 'M1' },
  treeSame: true,
  devInMain: true,
}

// ── 参数、帮助与小工具 ──────────────────────────────────────────────────

describe('参数与 -h', () => {
  it('-h / --help 打印用法（含 --dry-run、--yes、check-version）退出 0 且零外部命令', () => {
    for (const flag of ['-h', '--help']) {
      const f = fake()
      expect(main([flag], f.deps)).toBe(0)
      const text = f.outs.join('\n')
      expect(text).toContain('--dry-run')
      expect(text).toContain('--yes')
      expect(text).toContain('check-version')
      expect(f.calls).toEqual([])
    }
  })

  it('parseArgs：版本、--dry-run、--yes、check-version 与 --expect', () => {
    expect(parseArgs(['1.2.3'])).toEqual({ kind: 'release', version: '1.2.3', dryRun: false, yes: false })
    expect(parseArgs(['--dry-run', '1.2.3', '--yes'])).toEqual({ kind: 'release', version: '1.2.3', dryRun: true, yes: true })
    expect(parseArgs(['check-version'])).toEqual({ kind: 'check-version' })
    expect(parseArgs(['check-version', '--expect', '1.2.3'])).toEqual({ kind: 'check-version', expect: '1.2.3' })
    expect(parseArgs(['check-version', '--expect', 'x'])).toMatchObject({ kind: 'error' })
    expect(parseArgs([])).toMatchObject({ kind: 'error' })
    expect(parseArgs(['1.2'])).toMatchObject({ kind: 'error' })
    expect(parseArgs(['1.2.3', '1.2.4'])).toMatchObject({ kind: 'error' })
    expect(parseArgs(['--force', '1.2.3'])).toMatchObject({ kind: 'error' })
  })

  it('参数非法时打印用法并退出 1，零外部命令', () => {
    const f = fake()
    expect(main(['1.2'], f.deps)).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/版本号必须是 x\.y\.z/)
    expect(f.calls).toEqual([])
  })

  it('compareVersions / javaMajor / androidSdkDir / 固定消息模板', () => {
    expect(compareVersions('1.13.1', '1.13.2')).toBeLessThan(0)
    expect(compareVersions('1.13.1', '1.13.1')).toBe(0)
    expect(compareVersions('1.10.0', '1.9.9')).toBeGreaterThan(0)
    expect(javaMajor('openjdk version "25.0.2" 2026-01-20 LTS')).toBe(25)
    expect(javaMajor('java version "1.8.0_412"')).toBe(8)
    expect(javaMajor('no version here')).toBeNull()
    expect(androidSdkDir({ ANDROID_HOME: '/a', ANDROID_SDK_ROOT: '/b' })).toBe('/a')
    expect(androidSdkDir({ ANDROID_SDK_ROOT: '/b' })).toBe('/b')
    expect(androidSdkDir({ LOCALAPPDATA: 'C:/L' })).toBe(join('C:/L', 'Android', 'Sdk'))
    expect(androidSdkDir({})).toBeUndefined()
    expect(bumpMessage('1.2.3')).toBe('chore(release): 升版 1.2.3')
    expect(mergeMessage('1.2.3')).toBe('merge: dev → main，发布 1.2.3')
  })

  it('readRegressionCommand 从 config.yaml 读取原文；真实仓库读出的与 config.yaml 第 29 行逐字一致', () => {
    expect(readRegressionCommand(fake().deps)).toBe(REGRESSION)
    const real = readRegressionCommand(defaultDeps(repoRoot))
    const line29 = readFileSync(join(repoRoot, '.strict-spec-driven', 'config.yaml'), 'utf8').split('\n')[28]
    expect(line29).toBe(`    command: ${real}`)
    const f = fake({ files: { [`${REPO}/.strict-spec-driven/config.yaml`]: 'nothing: here\n' } })
    expect(() => readRegressionCommand(f.deps)).toThrow(/缺少/)
  })
})

// ── preflight ───────────────────────────────────────────────────────────

describe('preflight', () => {
  it('全新发版：package.json 小于目标且仓库、工具链齐全时通过', () => {
    const f = fake()
    expect(preflight(f.deps, '1.13.2')).toEqual({ mode: 'fresh', problems: [] })
  })

  it('目标小于 package.json 当前版本即拒绝', () => {
    const f = fake()
    expect(preflight(f.deps, '1.13.0').problems.join('\n')).toMatch(/已大于目标 1\.13\.0/)
  })

  const fresh: Array<[string, Parameters<typeof fake>[0], RegExp]> = [
    ['不在 dev 分支', { sim: { branch: 'main' } }, /当前分支必须是 dev/],
    ['工作区不干净', { sim: { porcelain: ' M x.ts\n' } }, /工作区不干净/],
    ['dev 与 origin/dev 不一致', { sim: { refs: { dev: 'D2', 'origin/dev': 'D1', main: 'M0', 'origin/main': 'M0' } } }, /dev 与 origin\/dev 不一致/],
    ['main 与 origin/main 不一致', { sim: { refs: { dev: 'D1', 'origin/dev': 'D1', main: 'OLD', 'origin/main': 'M0' } } }, /main 与 origin\/main 不一致/],
    ['本地 tag 已存在', { sim: { tags: { 'v1.13.2': 'X' } } }, /本地 tag v1\.13\.2 已存在/],
    ['远端 tag 已存在', { sim: { remoteTags: { 'v1.13.2': 'X' } } }, /远端 tag v1\.13\.2 已存在/],
    ['git fetch 失败', { overrides: [(c, a) => (c === 'git' && a[0] === 'fetch' ? bad('no network') : undefined)] }, /git fetch origin 失败/],
    ['缺 xvfb-run', { noDirs: ['/bin/xvfb-run'] }, /缺少工具：xvfb-run/],
    ['gh 未登录', { sim: { ghAuth: 1 } }, /gh 未登录/],
    ['Android SDK 不可用', { noDirs: ['/sdk'] }, /Android SDK 不可用/],
    ['keystore 缺失', { env: { HOME: '/nobody' } }, /keystore 配置缺失/],
    [
      'Android SDK 两个变量指向不同目录',
      { env: { ANDROID_HOME: '/sdk', ANDROID_SDK_ROOT: '/mnt/c/Users/u/AppData/Local/Android/Sdk' } },
      /ANDROID_HOME（\/sdk）.*ANDROID_SDK_ROOT（\/mnt\/c\/Users\/u\/AppData\/Local\/Android\/Sdk）.*unset/,
    ],
    ['缺 7z', { noDirs: ['/bin/7z'] }, /缺少工具：7z/],
    ['没有家里根证书', { files: { [ROOTS]: '' } }, /家里根证书：没有家里根证书文件/],
    ['DSH_HOME_ROOTS 指向的文件不存在', { env: { DSH_HOME_ROOTS: '/none.pem' } }, /家里根证书：.*没有证书/],
    ['家里根证书只有一张', { files: { [ROOTS]: homeCA.cert } }, /家里根证书：缺少备用根/],
    ['家里根证书不是清单里的那张', { files: { [ROOTS]: homeCA.cert + publicCA.cert } }, /家里根证书：第 2 张根证书的指纹不在固定清单里/],
    ['家里根证书混入私钥', { files: { [ROOTS]: `${homeCA.cert}-----BEGIN PRIVATE KEY-----` } }, /家里根证书：.*私钥/],
    ['根证书指纹清单待补', { files: { [PINNED]: JSON.stringify({ current: 'ab'.repeat(32), backup: null }) } }, /家里根证书：根证书指纹清单不完整：备用根/],
    ['DSH_UPDATES_DIR 未设置', { env: { DSH_UPDATES_DIR: '' } }, /DSH_UPDATES_DIR 未设置/],
    ['DSH_UPDATES_DIR 目录不存在', { noDirs: [UPD] }, /DSH_UPDATES_DIR 目录不存在/],
    ['latest.json 非法', { files: { [`${UPD}/latest.json`]: '{oops' } }, /不是合法 JSON/],
    ['JAVA_HOME 未设置', { env: { JAVA_HOME: '' } }, /JAVA_HOME 未设置/],
    ['JAVA_HOME 是 JDK 8', { sim: { javaOut: 'java version "1.8.0_412"' } }, /不是 JDK 17\+/],
    ['config.yaml 缺回归命令', { files: { [`${REPO}/.strict-spec-driven/config.yaml`]: 'x: 1\n' } }, /缺少 review_evidence/],
  ]
  for (const [name, opts, pattern] of fresh) {
    it(`全新发版拒绝：${name}`, () => {
      const r = preflight(fake(opts).deps, '1.13.2')
      expect(r.problems.join('\n')).toMatch(pattern)
    })
  }

  it.each<[string, NodeJS.ProcessEnv]>([
    ['两个变量相同', { ANDROID_HOME: '/sdk', ANDROID_SDK_ROOT: '/sdk' }],
    ['只是写法不同', { ANDROID_HOME: '/sdk', ANDROID_SDK_ROOT: '/x/../sdk/' }],
    ['只设 ANDROID_HOME', { ANDROID_HOME: '/sdk', ANDROID_SDK_ROOT: undefined }],
    ['ANDROID_SDK_ROOT 为空', { ANDROID_HOME: '/sdk', ANDROID_SDK_ROOT: '' }],
    ['只设 ANDROID_SDK_ROOT', { ANDROID_HOME: undefined, ANDROID_SDK_ROOT: '/sdk' }],
  ])('Android SDK 变量不冲突时放行：%s', (_name, env) => {
    expect(preflight(fake({ env }).deps, '1.13.2').problems).toEqual([])
  })

  it('Android SDK 变量冲突与其他缺失一次列全', () => {
    const f = fake({ env: { ANDROID_SDK_ROOT: '/other', JAVA_HOME: '' }, noDirs: ['/bin/7z'] })
    const text = preflight(f.deps, '1.13.2').problems.join('\n')
    for (const p of [/指向不同的 Android SDK/, /JAVA_HOME 未设置/, /缺少工具：7z/]) expect(text).toMatch(p)
  })

  it('latest.json 不存在按空对象语义放行', () => {
    const f = fake()
    delete f.files[`${UPD}/latest.json`]
    expect(preflight(f.deps, '1.13.2').problems).toEqual([])
  })

  it('多项缺失一次全部列出，并打印停在第 1 步', () => {
    const f = fake({ noDirs: ['/bin/xvfb-run', '/sdk'], env: { JAVA_HOME: '', DSH_UPDATES_DIR: '' }, sim: { ghAuth: 1 } })
    const r = preflight(f.deps, '1.13.2')
    expect(r.problems.length).toBeGreaterThanOrEqual(5)
    expect(runRelease(f.deps, { version: '1.13.2', dryRun: false, yes: true })).toBe(EXIT_FAIL)
    const err = f.errs.join('\n')
    for (const p of [/xvfb-run/, /Android SDK/, /DSH_UPDATES_DIR/, /JAVA_HOME/, /gh 未登录/]) expect(err).toMatch(p)
    expect(err).toMatch(/停在第 1 步 preflight/)
    expect(f.calls.filter(WRITE)).toEqual([])
  })

  it('续跑模式通过：package.json 等于目标、tag 指向 main 合并提交且 tree 一致、dev 已推', () => {
    const f = fake({ sim: RESUME })
    expect(preflight(f.deps, '1.13.1')).toEqual({ mode: 'resume', problems: [] })
  })

  it('续跑模式通过：dev 领先 origin/dev 恰一个升版提交、尚未合并与打 tag', () => {
    const f = fake({ sim: { aheadBehind: '0\t1', devSubject: bumpMessage('1.13.1'), devFiles: 'package.json\npackage-lock.json' } })
    expect(preflight(f.deps, '1.13.1')).toEqual({ mode: 'resume', problems: [] })
  })

  it('续跑模式拒绝：tag 指向的不是 main 合并提交', () => {
    const f = fake({ sim: { ...RESUME, tags: { 'v1.13.1': 'OTHER' }, remoteTags: { 'v1.13.1': 'OTHER' } } })
    expect(preflight(f.deps, '1.13.1').problems.join('\n')).toMatch(/tag v1\.13\.1 必须指向 main 的发版合并提交/)
  })

  it('续跑模式拒绝：tag 指向 main 但合并 tree 与 dev 不一致', () => {
    const f = fake({ sim: { ...RESUME, treeSame: false } })
    expect(preflight(f.deps, '1.13.1').problems.join('\n')).toMatch(/tree 与 dev 一致/)
  })

  it('续跑模式拒绝：远端 tag 与本地指向不同、远端有本地无', () => {
    expect(preflight(fake({ sim: { ...RESUME, remoteTags: { 'v1.13.1': 'ELSE' } } }).deps, '1.13.1').problems.join('\n')).toMatch(/远端 tag v1\.13\.1 与本地指向不同/)
    expect(preflight(fake({ sim: { remoteTags: { 'v1.13.1': 'M1' } } }).deps, '1.13.1').problems.join('\n')).toMatch(/远端 tag v1\.13\.1 存在但本地没有/)
  })

  it('续跑模式拒绝：dev 领先两个提交、领先的不是升版提交、main 不含 origin/main', () => {
    expect(preflight(fake({ sim: { aheadBehind: '0\t2' } }).deps, '1.13.1').problems.join('\n')).toMatch(/领先 origin\/dev 0 或 1 个/)
    expect(preflight(fake({ sim: { aheadBehind: '0\t1', devSubject: 'feat: sneaky' } }).deps, '1.13.1').problems.join('\n')).toMatch(/不是本版升版提交/)
    expect(preflight(fake({ sim: { originMainInMain: false } }).deps, '1.13.1').problems.join('\n')).toMatch(/main 不包含 origin\/main/)
  })
})

// ── --yes 手闸、dry-run、步骤机 ───────────────────────────────────────────

describe('--yes 手闸与 dry-run', () => {
  it('不带 --yes：打印写操作摘要并退出 2，零 git push、零 tag、零 merge、零 commit、零 npm', () => {
    const f = fake()
    expect(runRelease(f.deps, { version: '1.13.2', dryRun: false, yes: false })).toBe(EXIT_NEEDS_YES)
    expect(f.calls.filter(WRITE)).toEqual([])
    const all = f.calls.map((c) => `${c.cmd} ${c.args.join(' ')}`)
    expect(all.some((c) => /^git (push|tag|merge|commit)/.test(c))).toBe(false)
    expect(f.outs.join('\n')).toContain('git push origin refs/tags/v1.13.2')
    expect(f.errs.join('\n')).toMatch(/未带 --yes/)
  })

  it('dry-run：输出 DRY-RUN、预检结果、版本检查与步骤计划，零写命令', () => {
    const f = fake()
    expect(runRelease(f.deps, { version: '1.13.2', dryRun: true, yes: true })).toBe(0)
    const text = f.outs.join('\n')
    expect(text).toContain('DRY-RUN')
    expect(text).toContain('预检通过（全新发版）')
    expect(text).toContain('check-version OK：1.13.1')
    expect(text).toContain(`xvfb-run -a bash -c "${REGRESSION}"`)
    expect(f.calls.filter(WRITE)).toEqual([])
  })

  it('续跑模式摘要标明跳过升版', () => {
    const f = fake({ sim: RESUME })
    expect(runRelease(f.deps, { version: '1.13.1', dryRun: false, yes: false })).toBe(EXIT_NEEDS_YES)
    expect(f.outs.join('\n')).toMatch(/bump：跳过/)
  })
})

describe('步骤机：固定顺序、任一步失败即停、finally 切回 dev', () => {
  function stubSteps(log: string[], failAt?: StepName): Record<Exclude<StepName, 'preflight'>, StepFn> {
    const steps = {} as Record<Exclude<StepName, 'preflight'>, StepFn>
    for (const name of STEP_NAMES.slice(1) as Array<Exclude<StepName, 'preflight'>>) {
      steps[name] = (d) => {
        log.push(name)
        if (name === 'merge') d.runner('git', ['checkout', 'main'])
        return name === failAt ? EXIT_FAIL : 0
      }
    }
    return steps
  }

  it('全部成功：十步按固定顺序执行，结束切回 dev', () => {
    const f = fake()
    const log: string[] = []
    expect(runRelease(f.deps, { version: '1.13.2', dryRun: false, yes: true }, stubSteps(log))).toBe(0)
    expect(log).toEqual(STEP_NAMES.slice(1))
    expect(f.sim.branch).toBe('dev')
    expect(f.outs.join('\n')).toContain('发版完成：v1.13.2')
  })

  for (const [i, name] of STEP_NAMES.slice(1).entries()) {
    it(`第 ${i + 2} 步 ${name} 失败即停：后续步骤不执行，打印停在第 ${i + 2} 步与续跑指引，切回 dev`, () => {
      const f = fake()
      const log: string[] = []
      expect(runRelease(f.deps, { version: '1.13.2', dryRun: false, yes: true }, stubSteps(log, name))).toBe(EXIT_FAIL)
      expect(log).toEqual(STEP_NAMES.slice(1, i + 2))
      expect(f.errs.join('\n')).toContain(`停在第 ${i + 2} 步 ${name}`)
      expect(f.errs.join('\n')).toContain('npm run release -- 1.13.2 --yes')
      expect(f.sim.branch).toBe('dev')
    })
  }

  it('切回 dev 失败时打印手动指引（不吞错误）', () => {
    const f = fake({ overrides: [(c, a) => (c === 'git' && a[0] === 'checkout' && a[1] === 'dev' ? bad('dirty tree') : undefined)] })
    const log: string[] = []
    runRelease(f.deps, { version: '1.13.2', dryRun: false, yes: true }, stubSteps(log))
    expect(f.errs.join('\n')).toMatch(/切回 dev 失败/)
  })

  it('续跑指引：推送之后的步骤提示已推部分不可撤回', () => {
    expect(resumeHint('sync-office', '1.2.3')).toMatch(/不可撤回/)
    expect(resumeHint('bump', '1.2.3')).not.toMatch(/不可撤回/)
  })

  it('真实步骤表与固定顺序一一对应', () => {
    expect(Object.keys(STEPS)).toEqual(STEP_NAMES.slice(1))
  })
})

// ── bump / regression / merge / tag / push：临时 git 仓库真跑 ─────────────

const tmpDirs: string[] = []
afterEach(() => {
  while (tmpDirs.length) rmSync(tmpDirs.pop() as string, { recursive: true, force: true })
})

function sh(cwd: string, cmd: string, args: string[]): string {
  return execFileSync(cmd, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** 临时仓库：bare origin + 工作克隆，main 与 dev 同起点并已推，package.json 1.0.0。 */
function gitFixture(): { repo: string; origin: string; deps: ReleaseDeps; outs: string[]; errs: string[] } {
  const root = mkdtempSync(join(tmpdir(), 'dsh-release-fixture-'))
  tmpDirs.push(root)
  const origin = join(root, 'origin.git')
  const repo = join(root, 'work')
  sh(root, 'git', ['init', '-q', '--bare', '-b', 'main', origin])
  sh(root, 'git', ['init', '-q', '-b', 'main', repo])
  for (const [k, v] of [['user.name', 'Fixture'], ['user.email', 'fixture@example.com'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) {
    sh(repo, 'git', ['config', k, v])
  }
  writeFileSync(join(repo, 'package.json'), `${JSON.stringify({ name: 'fixture', version: '1.0.0', private: true }, null, 2)}\n`)
  writeFileSync(
    join(repo, 'package-lock.json'),
    `${JSON.stringify({ name: 'fixture', version: '1.0.0', lockfileVersion: 3, requires: true, packages: { '': { name: 'fixture', version: '1.0.0' } } }, null, 2)}\n`,
  )
  writeFileSync(join(repo, 'README.md'), 'fixture\n')
  sh(repo, 'git', ['add', '.'])
  sh(repo, 'git', ['commit', '-q', '-m', 'init'])
  sh(repo, 'git', ['remote', 'add', 'origin', origin])
  sh(repo, 'git', ['push', '-q', 'origin', 'main'])
  sh(repo, 'git', ['checkout', '-q', '-b', 'dev'])
  writeFileSync(join(repo, 'feature.txt'), 'feature\n')
  sh(repo, 'git', ['add', 'feature.txt'])
  sh(repo, 'git', ['commit', '-q', '-m', 'feat: x'])
  sh(repo, 'git', ['push', '-q', 'origin', 'dev'])
  sh(repo, 'git', ['fetch', '-q', 'origin'])
  const outs: string[] = []
  const errs: string[] = []
  const deps: ReleaseDeps = { ...defaultDeps(repo), out: (l) => outs.push(l), err: (l) => errs.push(l) }
  return { repo, origin, deps, outs, errs }
}

describe('bump 步骤', () => {
  it('npm version 同步两文件并以固定消息提交，只提交 package.json 与 package-lock.json', () => {
    const fx = gitFixture()
    expect(bump(fx.deps, state({ version: '1.0.1', mode: 'fresh' }))).toBe(0)
    expect(JSON.parse(readFileSync(join(fx.repo, 'package.json'), 'utf8')).version).toBe('1.0.1')
    const lock = JSON.parse(readFileSync(join(fx.repo, 'package-lock.json'), 'utf8'))
    expect([lock.version, lock.packages[''].version]).toEqual(['1.0.1', '1.0.1'])
    expect(sh(fx.repo, 'git', ['log', '-1', '--format=%s'])).toBe(bumpMessage('1.0.1'))
    expect(sh(fx.repo, 'git', ['diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD']).split('\n').sort()).toEqual(['package-lock.json', 'package.json'])
    expect(sh(fx.repo, 'git', ['status', '--porcelain'])).toBe('')
  })

  it('package.json 已是目标版本则跳过，不产生新提交', () => {
    const fx = gitFixture()
    const before = sh(fx.repo, 'git', ['rev-parse', 'HEAD'])
    expect(bump(fx.deps, state({ version: '1.0.0' }))).toBe(0)
    expect(sh(fx.repo, 'git', ['rev-parse', 'HEAD'])).toBe(before)
    expect(fx.outs.join('\n')).toMatch(/跳过/)
  })

  it('升版时出现其它改动即停（禁止夹带）', () => {
    const fx = gitFixture()
    writeFileSync(join(fx.repo, 'README.md'), 'dirty\n')
    expect(bump(fx.deps, state({ version: '1.0.1', mode: 'fresh' }))).toBe(EXIT_FAIL)
    expect(fx.errs.join('\n')).toMatch(/升版只允许改 package\.json 与 package-lock\.json/)
    expect(sh(fx.repo, 'git', ['log', '-1', '--format=%s'])).toBe('feat: x')
  })

  it('npm version 失败即停', () => {
    const f = fake({ pkg: '1.13.1', overrides: [(c) => (c === 'npm' ? bad('npm boom') : undefined)] })
    expect(bump(f.deps, state({ version: '1.13.2', mode: 'fresh' }))).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/npm version 失败/)
  })
})

describe('regression 步骤', () => {
  it('xvfb-run -a 包住 config.yaml 命令原文整条执行，输出写日志文件（不经管道）', () => {
    const f = fake()
    expect(regression(f.deps, state({ version: '1.13.2', mode: 'fresh' }))).toBe(0)
    const call = f.calls.find((c) => c.cmd === 'xvfb-run')
    expect(call?.args).toEqual(['-a', 'bash', '-c', REGRESSION])
    expect(call?.opts?.stdio).toEqual({ logFile: '/tmp/dsh-1.13.2-regression.log' })
  })

  it('回归失败即停，提示日志路径与 flaky 重跑指引', () => {
    const f = fake({ overrides: [(c) => (c === 'xvfb-run' ? bad('', 1) : undefined)] })
    expect(regression(f.deps, state({ version: '1.13.2', mode: 'fresh' }))).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/完整回归失败.*\/tmp\/dsh-1\.13\.2-regression\.log/)
  })

  it('tag 已存在（续跑）时跳过回归', () => {
    const f = fake({ sim: RESUME })
    expect(regression(f.deps, state())).toBe(0)
    expect(f.calls.some((c) => c.cmd === 'xvfb-run')).toBe(false)
  })
})

describe('merge 步骤', () => {
  it('git merge --no-ff 合 dev：合并提交双亲、tree 与 dev 一致、HEAD 留在 main', () => {
    const fx = gitFixture()
    expect(bump(fx.deps, state({ version: '1.0.1', mode: 'fresh' }))).toBe(0)
    const s = state({ version: '1.0.1', mode: 'fresh' })
    expect(merge(fx.deps, s)).toBe(0)
    expect(sh(fx.repo, 'git', ['branch', '--show-current'])).toBe('main')
    expect(sh(fx.repo, 'git', ['log', '-1', '--format=%s'])).toBe(mergeMessage('1.0.1'))
    expect(sh(fx.repo, 'git', ['rev-list', '--parents', '-n', '1', 'HEAD']).split(' ')).toHaveLength(3)
    expect(sh(fx.repo, 'git', ['rev-parse', 'HEAD^{tree}'])).toBe(sh(fx.repo, 'git', ['rev-parse', 'dev^{tree}']))
    expect(s.mergeSha).toBe(sh(fx.repo, 'git', ['rev-parse', 'HEAD']))
  })

  it('main 有 dev 之外的内容致合并 tree 不一致即停（不推送）', () => {
    const fx = gitFixture()
    sh(fx.repo, 'git', ['checkout', '-q', 'main'])
    writeFileSync(join(fx.repo, 'hotfix.txt'), 'only on main\n')
    sh(fx.repo, 'git', ['add', 'hotfix.txt'])
    sh(fx.repo, 'git', ['commit', '-q', '-m', 'hotfix on main'])
    sh(fx.repo, 'git', ['push', '-q', 'origin', 'main'])
    sh(fx.repo, 'git', ['fetch', '-q', 'origin'])
    sh(fx.repo, 'git', ['checkout', '-q', 'dev'])
    expect(merge(fx.deps, state({ version: '1.0.1', mode: 'fresh' }))).toBe(EXIT_FAIL)
    expect(fx.errs.join('\n')).toMatch(/tree 与 dev 不一致/)
  })

  it('本地 main 与 origin/main 不一致即停，不合并', () => {
    const fx = gitFixture()
    sh(fx.repo, 'git', ['checkout', '-q', 'main'])
    writeFileSync(join(fx.repo, 'local.txt'), 'x\n')
    sh(fx.repo, 'git', ['add', 'local.txt'])
    sh(fx.repo, 'git', ['commit', '-q', '-m', 'local only'])
    sh(fx.repo, 'git', ['checkout', '-q', 'dev'])
    expect(merge(fx.deps, state({ version: '1.0.1', mode: 'fresh' }))).toBe(EXIT_FAIL)
    expect(fx.errs.join('\n')).toMatch(/main 与 origin\/main 不一致/)
  })

  it('dev 已合入 main 且 tree 一致（续跑）则跳过，HEAD 在 main', () => {
    const fx = gitFixture()
    expect(merge(fx.deps, state({ version: '1.0.0', mode: 'fresh' }))).toBe(0)
    const sha = sh(fx.repo, 'git', ['rev-parse', 'HEAD'])
    sh(fx.repo, 'git', ['checkout', '-q', 'dev'])
    const s = state({ version: '1.0.0' })
    expect(merge(fx.deps, s)).toBe(0)
    expect(s.mergeSha).toBe(sha)
    expect(fx.outs.join('\n')).toMatch(/跳过：dev 已合入 main/)
    expect(sh(fx.repo, 'git', ['branch', '--show-current'])).toBe('main')
  })

  it('merge 命令失败即停并提示 git merge --abort', () => {
    const f = fake({ overrides: [(c, a) => (c === 'git' && a[0] === 'merge' ? bad('CONFLICT') : undefined)] })
    expect(merge(f.deps, state({ version: '1.13.2', mode: 'fresh' }))).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/git merge --abort/)
  })
})

describe('tag 步骤', () => {
  it('tag 打在合并提交上（轻量 tag）', () => {
    const fx = gitFixture()
    expect(merge(fx.deps, state({ version: '1.0.0', mode: 'fresh' }))).toBe(0)
    expect(tag(fx.deps, state({ version: '1.0.0' }))).toBe(0)
    expect(sh(fx.repo, 'git', ['rev-parse', 'v1.0.0^{commit}'])).toBe(sh(fx.repo, 'git', ['rev-parse', 'HEAD']))
    expect(sh(fx.repo, 'git', ['cat-file', '-t', 'v1.0.0'])).toBe('commit')
  })

  it('tag 已存在且指向合并提交则复用，不重复打', () => {
    const fx = gitFixture()
    expect(merge(fx.deps, state({ version: '1.0.0', mode: 'fresh' }))).toBe(0)
    sh(fx.repo, 'git', ['tag', 'v1.0.0'])
    expect(tag(fx.deps, state({ version: '1.0.0' }))).toBe(0)
    expect(fx.outs.join('\n')).toMatch(/复用/)
  })

  it('tag 已存在但指向别的提交即停', () => {
    const fx = gitFixture()
    sh(fx.repo, 'git', ['tag', 'v1.0.0', 'origin/main'])
    expect(merge(fx.deps, state({ version: '1.0.0', mode: 'fresh' }))).toBe(0)
    expect(tag(fx.deps, state({ version: '1.0.0' }))).toBe(EXIT_FAIL)
    expect(fx.errs.join('\n')).toMatch(/已存在但指向/)
  })
})

describe('push 步骤', () => {
  function released(): ReturnType<typeof gitFixture> {
    const fx = gitFixture()
    expect(bump(fx.deps, state({ version: '1.0.1', mode: 'fresh' }))).toBe(0)
    expect(merge(fx.deps, state({ version: '1.0.1', mode: 'fresh' }))).toBe(0)
    expect(tag(fx.deps, state({ version: '1.0.1' }))).toBe(0)
    return fx
  }

  it('带 --yes 依次单推 dev、main、tag，远端三者到位', () => {
    const fx = released()
    const pushes: string[] = []
    const inner = fx.deps.runner
    const deps: ReleaseDeps = {
      ...fx.deps,
      runner: (c, a, o) => {
        if (c === 'git' && a[0] === 'push') pushes.push(a.slice(1).join(' '))
        return inner(c, a, o)
      },
    }
    const s = state({ version: '1.0.1' })
    expect(push(deps, s)).toBe(0)
    expect(pushes).toEqual(['origin dev', 'origin main', 'origin refs/tags/v1.0.1'])
    expect(s.pushed).toEqual(['dev', 'main', 'refs/tags/v1.0.1'])
    expect(sh(fx.origin, 'git', ['rev-parse', 'refs/tags/v1.0.1'])).toBe(sh(fx.repo, 'git', ['rev-parse', 'main']))
    expect(sh(fx.origin, 'git', ['rev-parse', 'dev'])).toBe(sh(fx.repo, 'git', ['rev-parse', 'dev']))
  })

  it('不带 --yes 零 git push', () => {
    const f = fake()
    expect(push(f.deps, state({ yes: false }))).toBe(EXIT_FAIL)
    expect(f.calls.some((c) => c.cmd === 'git' && c.args[0] === 'push')).toBe(false)
  })

  it('推 main 失败即停：提示已推与未推，tag 不推', () => {
    const fx = released()
    const inner = fx.deps.runner
    const deps: ReleaseDeps = {
      ...fx.deps,
      runner: (c, a, o) => (c === 'git' && a[0] === 'push' && a[2] === 'main' ? { status: 1, stdout: '', stderr: 'rejected' } : inner(c, a, o)),
    }
    expect(push(deps, state({ version: '1.0.1' }))).toBe(EXIT_FAIL)
    const err = fx.errs.join('\n')
    expect(err).toMatch(/已推：dev/)
    expect(err).toMatch(/未推：main、refs\/tags\/v1\.0\.1/)
    expect(sh(fx.origin, 'git', ['tag', '--list', 'v1.0.1'])).toBe('')
  })
})

// ── await-release / sync / crossverify / report ─────────────────────────

// 全流程 main 用：Release 已正式发布 + run success（RESUME 的 tag/清单对应 1.13.1）
function releaseViewOk(): Override {
  return (c, a) => {
    if (c === 'gh' && a[0] === 'release' && a[1] === 'view') {
      if (a.includes('isDraft')) return ok('{"isDraft":false}')
      return ok(JSON.stringify({ assets: expectedAssets('1.13.1').map((n) => ({ name: n })) }))
    }
    return undefined
  }
}
function runListSuccess(): Override {
  return (c, a) => (c === 'gh' && a[0] === 'run' && a[1] === 'list' ? ok('[{"databaseId":55,"status":"completed","conclusion":"success"}]') : undefined)
}

describe('await-release 步骤', () => {
  function runList(seq: string[]): Override {
    let i = 0
    return (c, a) => {
      if (c === 'gh' && a[0] === 'run' && a[1] === 'list') return ok(seq[Math.min(i++, seq.length - 1)])
      return undefined
    }
  }
  function releaseView(seq: string[]): Override {
    let i = 0
    return (c, a) => {
      if (c === 'gh' && a[0] === 'release' && a[1] === 'view' && a.includes('isDraft')) {
        const v = seq[Math.min(i++, seq.length - 1)]
        return v === 'missing' ? bad('release not found') : ok(v)
      }
      return undefined
    }
  }

  it('run 尚未出现与 in_progress 时按 30 秒继续轮询，success 且 Release 正式后通过；轮询前切到 tag 提交', () => {
    const f = fake({
      sim: RESUME,
      overrides: [
        releaseView(['missing', '{"isDraft":false}']),
        runList(['[]', '[{"databaseId":7,"status":"in_progress","conclusion":""}]', '[{"databaseId":7,"status":"completed","conclusion":"success"}]']),
      ],
    })
    const s = state()
    expect(awaitRelease(f.deps, s)).toBe(0)
    expect(f.sleeps).toEqual([AWAIT_INTERVAL_MS, AWAIT_INTERVAL_MS])
    expect(s.runId).toBe('7')
    const list = f.calls.find((c) => c.cmd === 'gh' && c.args[1] === 'list')
    expect(list?.args).toEqual(['run', 'list', '--workflow', 'release.yml', '--commit', 'M1', '--json', 'databaseId,status,conclusion', '--limit', '1'])
    expect(list?.head).toBe('M1')
    expect(f.sim.branch).toBe('main')
  })

  it('run failure 即停并给 gh run view 排查指引', () => {
    const f = fake({ sim: RESUME, overrides: [releaseView(['missing']), runList(['[{"databaseId":9,"status":"completed","conclusion":"failure"}]'])] })
    expect(awaitRelease(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/Release run 9 结论 failure.*gh run view 9/)
  })

  it('run success 但 Release 仍是草稿即停', () => {
    const f = fake({ sim: RESUME, overrides: [releaseView(['missing', '{"isDraft":true}']), runList(['[{"databaseId":9,"status":"completed","conclusion":"success"}]'])] })
    expect(awaitRelease(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/不是正式发布状态/)
  })

  it('超时（30 分钟）即停', () => {
    const f = fake({ sim: RESUME, overrides: [releaseView(['missing']), runList(['[{"databaseId":9,"status":"in_progress","conclusion":""}]'])] })
    expect(awaitRelease(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/超时/)
    expect(f.sleeps.length).toBe(AWAIT_TIMEOUT_MS / AWAIT_INTERVAL_MS)
  })

  it('Release 已正式发布（isDraft=false）时跳过等待，不查 run', () => {
    const f = fake({ sim: RESUME, overrides: [releaseView(['{"isDraft":false}'])] })
    expect(awaitRelease(f.deps, state())).toBe(0)
    expect(f.calls.some((c) => c.cmd === 'gh' && c.args[1] === 'list')).toBe(false)
  })

  it('Draft Release（isDraft=true）不算发布完成，继续等 run', () => {
    const f = fake({ sim: RESUME, overrides: [releaseView(['{"isDraft":true}', '{"isDraft":false}']), runList(['[{"databaseId":3,"status":"completed","conclusion":"success"}]'])] })
    expect(awaitRelease(f.deps, state())).toBe(0)
    expect(f.calls.some((c) => c.cmd === 'gh' && c.args[1] === 'list')).toBe(true)
  })

  it('tag 不存在即停', () => {
    const f = fake()
    expect(awaitRelease(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/tag v1\.13\.1 不存在/)
  })
})

describe('sync 步骤', () => {
  const stale = { [`${UPD}/latest.json`]: JSON.stringify(manifest('1.13.0')) }

  it('两脚本按 android → office 顺序执行；调用时 HEAD 在 tag 提交；结束时回到 dev', () => {
    const f = fake({ sim: RESUME, files: stale })
    const noop: StepFn = () => 0
    const steps = { ...STEPS, bump: noop, regression: noop, merge: noop, tag: noop, push: noop, 'await-release': noop, 'verify-cross': noop, report: noop }
    expect(runRelease(f.deps, { version: '1.13.1', dryRun: false, yes: true }, steps)).toBe(0)
    const syncs = f.calls.filter((c) => c.cmd === 'node')
    expect(syncs.map((c) => c.args[0])).toEqual(['scripts/android-release.mts', 'scripts/office-release.mts'])
    expect(syncs.map((c) => c.head)).toEqual(['M1', 'M1'])
    for (const c of syncs) expect(c.opts?.stdio).toBe('inherit')
    expect(syncs[0].opts?.env).toEqual({ DSH_UPDATES_DIR: UPD, ANDROID_HOME: '/sdk' })
    expect(syncs[1].opts?.env).toEqual({ DSH_UPDATES_DIR: UPD })
    expect(f.calls.at(-1)?.args).toEqual(['checkout', 'dev'])
    expect(f.sim.branch).toBe('dev')
  })

  it('同步脚本失败即停，提示已推 main 与 tag、重跑续跑', () => {
    const f = fake({ sim: RESUME, files: stale, overrides: [(c, a) => (c === 'node' && a[0] === 'scripts/office-release.mts' ? bad('', 1) : undefined)] })
    expect(syncOffice(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/已推 main 与 tag/)
  })

  it('已同步的平台（清单已是目标版本且产物在位）续跑时跳过', () => {
    const office = officeArtifactNames('1.13.1')
    const f = fake({
      sim: RESUME,
      overrides: [(c, a) => (c === 'gh' && a.includes('assets') ? ok('{"assets":[{"name":"DSH-Anywhere-1.13.1.apk"}]}') : undefined)],
      files: { [`${UPD}/${office.macosDmg}`]: 'dmg', [`${UPD}/${office.linuxDeb}`]: 'deb' },
    })
    expect(syncAndroid(f.deps, state())).toBe(0)
    expect(syncOffice(f.deps, state())).toBe(0)
    expect(f.calls.some((c) => c.cmd === 'node')).toBe(false)
  })

  it('Android 清单已是目标版本但 Release 缺 APK 资产时仍执行同步', () => {
    const f = fake({ sim: RESUME, overrides: [(c, a) => (c === 'gh' && a.includes('assets') ? ok('{"assets":[]}') : undefined)] })
    expect(syncAndroid(f.deps, state())).toBe(0)
    expect(f.calls.filter((c) => c.cmd === 'node').map((c) => c.args[0])).toEqual(['scripts/android-release.mts'])
  })

  it('切到 tag 提交失败即停，不跑同步脚本', () => {
    const f = fake({ sim: RESUME, files: stale, overrides: [(c, a) => (c === 'git' && a[0] === 'checkout' ? bad('locked') : undefined)] })
    expect(syncOffice(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.calls.some((c) => c.cmd === 'node')).toBe(false)
  })
})

describe('crossverify（verify-cross 步骤）', () => {
  const assets = (names: string[]): Override => (c, a) => (c === 'gh' && a.includes('assets') ? ok(JSON.stringify({ assets: names.map((name) => ({ name })) })) : undefined)

  it('清单版本、实算 sha256 与 Release 资产三方一致时通过', () => {
    const f = fake({ sim: RESUME, overrides: [assets(expectedAssets('1.13.1'))] })
    expect(verifyCross(f.deps, state())).toBe(0)
    expect(f.errs).toEqual([])
  })

  const cases: Array<[string, Parameters<typeof fake>[0], RegExp]> = [
    ['version_name 不一致', { files: { [`${UPD}/latest.json`]: JSON.stringify(manifest('1.13.1', { version_name: '1.13.0' })) } }, /latest\.json version_name/],
    ['version_code 不等于公式值', { files: { [`${UPD}/latest.json`]: JSON.stringify(manifest('1.13.1', { version_code: 11300 })) } }, /version_code/],
    ['sha256 实算与清单不符', { files: { [`${UPD}/latest.json`]: JSON.stringify(manifest('1.13.1', { sha256: 'e'.repeat(64) })) } }, /sha256 android 实算等于清单/],
    ['产物文件缺失', { files: {} }, /产物文件名|sha256/],
  ]
  for (const [name, opts, pattern] of cases) {
    it(`不一致即失败：${name}`, () => {
      const f = fake({ sim: RESUME, ...opts, overrides: [assets(expectedAssets('1.13.1'))] })
      if (name === '产物文件缺失') delete f.files[`${UPD}/${officeArtifactNames('1.13.1').macosZip}`]
      expect(verifyCross(f.deps, state())).toBe(EXIT_FAIL)
      expect(f.errs.join('\n')).toMatch(pattern)
    })
  }

  it('不一致即失败：Release 缺资产', () => {
    const f = fake({ sim: RESUME, overrides: [assets(expectedAssets('1.13.1').filter((n) => n !== 'SHA256SUMS'))] })
    expect(verifyCross(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/缺少 SHA256SUMS/)
  })

  it('不一致即失败：gh release view 失败、tag 不存在（发版流程内不许 SKIP）', () => {
    const f = fake({ overrides: [(c, a) => (c === 'gh' && a.includes('assets') ? bad('not found') : undefined)] })
    expect(verifyCross(f.deps, state())).toBe(EXIT_FAIL)
    const err = f.errs.join('\n')
    expect(err).toMatch(/gh release view 失败/)
    expect(err).toMatch(/FAIL tag v1\.13\.1：不存在/)
  })

  it('发版流程内 DSH_UPDATES_DIR 未设置是失败，不是 SKIP', () => {
    const f = fake({ sim: RESUME, env: { DSH_UPDATES_DIR: '' }, overrides: [assets(expectedAssets('1.13.1'))] })
    expect(verifyCross(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toMatch(/FAIL latest\.json：DSH_UPDATES_DIR 未设置/)
  })
})

describe('verify-cross：运行中更新服务探测', () => {
  const PKG = '1.13.1'
  const PROBE = '更新服务探测'
  const DEFAULT = 'http://127.0.0.1:18791'
  const allAssets: Override = (c, a) => (c === 'gh' && a.includes('assets') ? ok(JSON.stringify({ assets: expectedAssets(PKG).map((name) => ({ name })) })) : undefined)
  /** 只改 GET latest.json 的正文（仍 200）；HEAD 沿用默认的正常响应。 */
  const getBody =
    (body: string): Override =>
    (c, a) =>
      c === 'curl' && a[0] !== '--version' && !a.includes('-I') ? ok(`${body}\n200`) : undefined
  /** 只改对 name 的 HEAD 响应头。 */
  const headFor =
    (name: string, headers: string): Override =>
    (c, a) =>
      c === 'curl' && a.includes('-I') && a[a.length - 1].endsWith(`/${name}`) ? ok(headers) : undefined
  /** 只让对 name 的 HEAD 以 curl 非零退出结束（连接中途断开等）。 */
  const headExitFor =
    (name: string, stderr: string, status: number): Override =>
    (c, a) =>
      c === 'curl' && a.includes('-I') && a[a.length - 1].endsWith(`/${name}`) ? bad(stderr, status) : undefined
  const lastArg = (c: Call): string => c.args[c.args.length - 1]
  const probes = (f: Fake): Call[] => f.calls.filter((c) => c.cmd === 'curl')
  const probeLines = (f: Fake, outs: string[]): string[] => outs.filter((l) => /^FAIL 更新服务探测：/.test(l) || /^SKIP 更新服务探测：/.test(l))
  const six = expectedAssets(PKG).filter((n) => n.startsWith('dsh-office_') || n.endsWith('.apk'))

  it('1 正常服务通过：verify-cross 返回 0，输出含「更新服务探测」的 OK 行，恰好 1 次 GET 清单与 6 次 HEAD', () => {
    const f = fake({ sim: RESUME, overrides: [allAssets] })
    expect(verifyCross(f.deps, state())).toBe(0)
    expect(f.errs).toEqual([])
    expect(f.outs).toContain(`OK   ${PROBE}`)
    const gets = probes(f).filter((c) => !c.args.includes('-I'))
    const heads = probes(f).filter((c) => c.args.includes('-I'))
    expect(gets.map(lastArg)).toEqual([`${DEFAULT}/dsh-updates/latest.json`])
    expect(heads.map((c) => lastArg(c).split('/').pop())).toEqual(six)
    expect([...gets, ...heads].every((c) => c.args.includes('--max-time') && c.args[c.args.indexOf('--max-time') + 1] === '5')).toBe(true)
  })

  it('2 旧二进制：dsh-office_ 的 HEAD 返回 HTTP/1.1 404 即 FAIL，文案点名该路径与状态码并含「重建安装」；HEAD 时 curl 非零退出同样 FAIL 并带 curl 的原因', () => {
    const exe = officeArtifactNames(PKG).windows
    const f = fake({ sim: RESUME, overrides: [allAssets, headFor(exe, 'HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n')] })
    expect(verifyCross(f.deps, state())).toBe(EXIT_FAIL)
    expect(probeLines(f, f.errs)).toEqual([expect.stringContaining(`/dsh-updates/${exe}（HTTP/1.1 404 Not Found）`)])
    expect(f.errs.join('\n')).toContain('重建安装')
    expect(f.errs.join('\n')).toContain('RUNBOOK 升级小节')
    const stderr = 'curl: (18) transfer closed with outstanding read data remaining'
    const g = fake({ sim: RESUME, overrides: [allAssets, headExitFor(exe, stderr, 18)] })
    expect(verifyCross(g.deps, state())).toBe(EXIT_FAIL)
    expect(probeLines(g, g.errs)).toEqual([expect.stringContaining(`/dsh-updates/${exe}（${stderr}）`)])
    expect(g.errs.join('\n')).toContain('重建安装')
  })

  it('3 curl 非零退出（连接被拒或超时）：探测恰一条 FAIL（短路，不再 HEAD 六件），detail 含 curl 的错误原因与「重建安装」', () => {
    const cases: Array<[string, number]> = [
      ['curl: (7) Failed to connect to 127.0.0.1 port 1 after 0 ms: Connection refused', 7],
      ['curl: (28) Operation timed out after 5001 milliseconds with 0 bytes received', 28],
    ]
    for (const [stderr, status] of cases) {
      const f = fake({ sim: RESUME, overrides: [allAssets, (c, a) => (c === 'curl' && a[0] !== '--version' ? bad(stderr, status) : undefined)] })
      const lines = probeUpdateSource(f.deps, PKG)
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatchObject({ status: 'FAIL', item: PROBE })
      expect(lines[0].detail).toContain(stderr)
      expect(lines[0].detail).toContain('重建安装')
      expect(probes(f).filter((c) => c.args.includes('-I'))).toHaveLength(0)
      expect(probes(f)).toHaveLength(1)
    }
  })

  it('4 HEAD 200 但 Content-Length 为 0 或缺失即 FAIL，文案点名该文件与原因', () => {
    const apk = `DSH-Anywhere-${PKG}.apk`
    const cases: Array<[string, string]> = [
      ['HTTP/1.1 200 OK\r\nContent-Length: 0\r\n\r\n', 'Content-Length 为 0'],
      ['HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\n\r\n', '无 Content-Length'],
    ]
    for (const [headers, why] of cases) {
      const f = fake({ sim: RESUME, overrides: [allAssets, headFor(apk, headers)] })
      expect(verifyCross(f.deps, state())).toBe(EXIT_FAIL)
      expect(probeLines(f, f.errs)).toEqual([expect.stringContaining(`/dsh-updates/${apk}（${why}）`)])
    }
  })

  it('5 latest.json 为 200 但清单不是本次版本（version_name 旧、office 条目旧、完全没有 office 条目）或正文不是 JSON 即 FAIL，短路不 HEAD', () => {
    const officeLinux = manifest(PKG)['office-linux'] as Record<string, unknown>
    const bodies = [
      JSON.stringify(manifest(PKG, { version_name: '1.13.0' })),
      JSON.stringify(manifest(PKG, { 'office-linux': { ...officeLinux, version: '1.13.0' } })),
      '<html><body>Tailscale login</body></html>',
      // 清单完全没有 office 条目（旧二进制分发的 v1.18.0 形态 latest.json）：三条 office 的 version 都取到 undefined
      JSON.stringify(legacyManifest(PKG)),
    ]
    const whys = ['version_name=1.13.0', 'office-linux.version=1.13.0', '正文不是 JSON', 'office-windows.version=undefined']
    bodies.forEach((body, i) => {
      const f = fake({ sim: RESUME, overrides: [allAssets, getBody(body)] })
      expect(verifyCross(f.deps, state())).toBe(EXIT_FAIL)
      expect(probeLines(f, f.errs)).toHaveLength(1)
      expect(probeLines(f, f.errs)[0]).toContain(whys[i])
      expect(probes(f).filter((c) => c.args.includes('-I'))).toHaveLength(0)
    })
  })

  it('6 DSH_UPDATES_URL=off：恰一条 SKIP（带修复提示）、不发任何 curl、verify-cross 不因探测失败；预检接受 off、拒绝非 http(s) 取值且文案不回显原值', () => {
    const f = fake({ sim: RESUME, env: { DSH_UPDATES_URL: 'off' }, overrides: [allAssets] })
    const lines = probeUpdateSource(f.deps, PKG)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatchObject({ status: 'SKIP', item: PROBE })
    expect(lines[0].detail).toContain('改过 tools/diagserve 须按 RUNBOOK 升级小节重建安装并 restart')
    expect(probes(f)).toHaveLength(0)
    expect(verifyCross(f.deps, state())).toBe(0)
    expect(f.outs).toEqual(expect.arrayContaining([expect.stringMatching(/^SKIP 更新服务探测：/)]))
    expect(f.errs).toEqual([])
    expect(preflight(f.deps, PKG).problems).toEqual([])
    const g = fake({ sim: RESUME, env: { DSH_UPDATES_URL: '127.0.0.1:18791' } })
    expect(preflight(g.deps, PKG).problems).toEqual([expect.stringContaining('DSH_UPDATES_URL 须以 http:// 或 https:// 开头')])
    // 取值非法的 preflight 文案不回显原值：像密钥的串、没写 scheme 的 user:pass@…?token= 都只出占位
    for (const raw of ['sk-live-9f3a7c21d4e8b0', 'user:pass@office.example.ts.net:8443/?token=abc']) {
      const h = fake({ sim: RESUME, env: { DSH_UPDATES_URL: raw } })
      const problems = preflight(h.deps, PKG).problems
      expect(problems).toEqual([expect.stringContaining('DSH_UPDATES_URL 须以 http:// 或 https:// 开头')])
      expect(problems.join('\n')).toContain('<无法解析的地址>')
      expect(problems.join('\n')).not.toContain(raw)
      expect(problems.join('\n')).not.toContain('user:pass')
      expect(problems.join('\n')).not.toContain('token=')
    }
  })

  it('7 未设 DSH_UPDATES_URL 时 7 个请求都打到 http://127.0.0.1:18791/dsh-updates/；设了基址（去尾部斜杠）就打到该基址，HTTP/2 与小写头也认；基址带 userinfo 与 query 时输出全部脱敏', () => {
    const f = fake({ sim: RESUME, overrides: [allAssets] })
    expect(f.deps.env.DSH_UPDATES_URL).toBeUndefined()
    expect(verifyCross(f.deps, state())).toBe(0)
    const urls = probes(f).map(lastArg)
    expect(urls).toHaveLength(7)
    for (const u of urls) expect(u.startsWith(`${DEFAULT}/dsh-updates/`)).toBe(true)
    const custom = 'https://office.example.ts.net:8443/'
    const g = fake({
      sim: RESUME,
      env: { DSH_UPDATES_URL: custom },
      overrides: [allAssets, (c, a) => (c === 'curl' && a.includes('-I') ? ok('HTTP/2 200\r\ncontent-length: 99\r\n\r\n') : undefined)],
    })
    expect(verifyCross(g.deps, state())).toBe(0)
    expect(probes(g).map(lastArg)).toHaveLength(7)
    for (const c of probes(g)) expect(lastArg(c).startsWith('https://office.example.ts.net:8443/dsh-updates/')).toBe(true)
    // 基址带 userinfo 与 query：某件 HEAD 404 时，errs 与 outs 里出现的地址全部脱敏，请求仍打原地址。
    // 夹具的 query 放在一段路径之后：基址按 `${base}/dsh-updates/…` 字符串拼接，query 紧跟端口时拼接出的路径会并进 query，
    // 脱敏（去 query）后输出里就不剩 /dsh-updates/ 路径了。
    const secret = 'https://user:pass@office.example.ts.net:8443/dsh-updates/?token=abc'
    const exe = officeArtifactNames(PKG).windows
    const h = fake({
      sim: RESUME,
      env: { DSH_UPDATES_URL: secret },
      overrides: [allAssets, headFor(exe, 'HTTP/1.1 404 Not Found\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n')],
    })
    expect(verifyCross(h.deps, state())).toBe(EXIT_FAIL)
    expect(probeLines(h, h.errs)).toEqual([expect.stringContaining('https://office.example.ts.net:8443/dsh-updates/（HTTP/1.1 404 Not Found）')])
    const shown = [...h.errs, ...h.outs].join('\n')
    for (const leak of ['user:pass', 'token=', 'abc']) expect(shown).not.toContain(leak)
    expect(probes(h).map(lastArg)).toHaveLength(7)
    for (const c of probes(h)) expect(lastArg(c).startsWith(`${secret}/dsh-updates/`)).toBe(true)
  })

  it('8 -h 文本含 DSH_UPDATES_URL、默认地址与 off 的含义', () => {
    const f = fake()
    expect(main(['-h'], f.deps)).toBe(0)
    const text = f.outs.join('\n')
    expect(text).toContain('DSH_UPDATES_URL')
    expect(text).toContain('http://127.0.0.1:18791')
    expect(text).toContain('设为 off 显式关闭探测并输出 SKIP')
  })
})

describe('report 步骤', () => {
  it('报告记录执行人（git user.email 与 gh 账号）、版本、合并提交、run 与各平台 sha256 前 12 位', () => {
    const f = fake({ sim: RESUME })
    expect(report(f.deps, state({ mergeSha: 'M1', runId: '42' }))).toBe(0)
    const text = f.outs.join('\n')
    expect(text).toContain('执行人：releaser@example.com（gh releaser）')
    expect(text).toContain('版本：1.13.1（续跑）')
    expect(text).toContain('合并提交：M1  tag：v1.13.1')
    expect(text).toContain('Release run：42')
    expect(text).toContain(`android ${'a'.repeat(12)}`)
    expect(text).toContain(`office-windows ${'d'.repeat(12)}  office-macos ${'e'.repeat(12)}  office-linux ${'f'.repeat(12)}`)
  })

  it('执行人信息缺失时如实标注，不报错', () => {
    const f = fake({ overrides: [(c, a) => (c === 'git' && a[0] === 'config' ? bad('', 1) : c === 'gh' && a[0] === 'api' ? bad('', 1) : undefined)], env: { DSH_UPDATES_DIR: '' } })
    expect(report(f.deps, state({ mode: 'fresh' }))).toBe(0)
    expect(f.outs.join('\n')).toContain('执行人：（未配置）（gh （未知））')
  })
})

// ── check-version ───────────────────────────────────────────────────────

describe('check-version', () => {
  const realSources = (): Record<string, string> => Object.fromEntries(SOURCES.map((rel) => [rel, readFileSync(join(repoRoot, rel), 'utf8')]))
  const reader = (src: Record<string, string>) => (rel: string): string => src[rel]
  const failed = (src: Record<string, string>): string[] => checkSources(reader(src)).filter((l) => l.status === 'FAIL').map((l) => l.item)

  it('B 层：真实仓库两处派生点全部通过', () => {
    expect(failed(realSources())).toEqual([])
  })

  it('B 层注入 1：build.gradle.kts defaultConfig 写字面 versionName（派生绑定仍在）必须判失败', () => {
    const src = realSources()
    src['android/app/build.gradle.kts'] = src['android/app/build.gradle.kts'].replace('versionName = appVersionName', 'versionName = appVersionName\n        versionName = "1.13.1"')
    expect(failed(src)).toEqual(['B build.gradle.kts defaultConfig 绑定 appVersionName/appVersionCode'])
  })

  it('B 层注入 1b：versionCode 换成字面数字必须判失败', () => {
    const src = realSources()
    src['android/app/build.gradle.kts'] = src['android/app/build.gradle.kts'].replace('versionCode = appVersionCode', 'versionCode = 11301')
    expect(failed(src)).toEqual(['B build.gradle.kts defaultConfig 绑定 appVersionName/appVersionCode'])
  })

  it('B 层注入 3：electron-builder.yml 顶层加字面 version:（artifactName 仍用 ${version}）必须判失败', () => {
    const src = realSources()
    src['electron-builder.yml'] = `version: 1.13.1\n${src['electron-builder.yml']}`
    expect(failed(src)).toEqual(['B electron-builder.yml 顶层无字面 version:'])
  })

  it('B 层注入 3b：artifactName 写死版本必须判失败', () => {
    const src = realSources()
    src['electron-builder.yml'] = src['electron-builder.yml'].replace('dsh-office_${version}_linux_amd64.deb', 'dsh-office_1.13.1_linux_amd64.deb')
    expect(failed(src)).toEqual(['B electron-builder.yml artifactName 用 ${version}'])
  })

  it('extractBlock 取配对括号内的块；找不到返回 null', () => {
    expect(extractBlock('a { b { c } d } e', 'a')).toBe(' b { c } d ')
    expect(extractBlock('nothing', 'defaultConfig')).toBeNull()
    expect(extractBlock('defaultConfig { open', 'defaultConfig')).toBeNull()
  })

  it('A 层：版本出现点全部一致时 OK；DSH_UPDATES_DIR 未设时显式 SKIP 而不是 OK', () => {
    const f = fake({ sim: RESUME })
    expect(checkVersionA(f.deps, '1.13.1', false).every((l) => l.status === 'OK')).toBe(true)
    const g = fake({ sim: RESUME, env: { DSH_UPDATES_DIR: '' } })
    expect(runCheckVersion(g.deps)).toBe(0)
    expect(g.outs).toContain('SKIP latest.json 与产物文件名：DSH_UPDATES_DIR 未设置')
    expect(g.outs.some((l) => l.startsWith('OK   latest.json'))).toBe(false)
    expect(g.outs.at(-1)).toBe('check-version OK：1.13.1')
  })

  it('A 层：tag 不存在时非发版流程 SKIP', () => {
    const f = fake()
    expect(checkVersionA(f.deps, '1.13.1', false).find((l) => l.item.startsWith('tag'))).toEqual({ status: 'SKIP', item: 'tag v1.13.1 的 package.json', detail: 'tag 不存在' })
  })

  const aFails: Array<[string, (f: Fake) => void, RegExp]> = [
    ['package.json 不是目标版本', (f) => (f.files[`${REPO}/package.json`] = JSON.stringify({ version: '1.13.0' })), /package\.json version：实际 1\.13\.0/],
    ['package-lock.json 根条目漂移', (f) => (f.files[`${REPO}/package-lock.json`] = JSON.stringify({ version: '1.13.1', packages: { '': { version: '1.13.0' } } })), /packages\[""\]\.version/],
    ['tag 提交的 package.json 不是目标版本', (f) => (f.sim.tagPackageVersion = '1.13.0'), /tag v1\.13\.1 的 package\.json：实际 1\.13\.0/],
    ['latest.json 非法', (f) => (f.files[`${UPD}/latest.json`] = '{'), /latest\.json：不是合法 JSON/],
    ['latest.json 不存在', (f) => delete f.files[`${UPD}/latest.json`], /latest\.json：不存在/],
    ['package-lock.json 不可读', (f) => (f.files[`${REPO}/package-lock.json`] = '{'), /FAIL package-lock\.json/],
  ]
  for (const [name, mutate, pattern] of aFails) {
    it(`A 层不一致即失败：${name}`, () => {
      const f = fake({ sim: RESUME })
      mutate(f)
      expect(runCheckVersion(f.deps, '1.13.1')).toBe(EXIT_FAIL)
      const err = f.errs.join('\n')
      expect(err).toMatch(pattern)
      expect(err).toMatch(/check-version FAIL：\d+ 项不一致/)
    })
  }

  it('check-version 入口：--expect 省略取 package.json；package.json 不可读即失败', () => {
    const f = fake({ sim: RESUME })
    expect(main(['check-version'], f.deps)).toBe(0)
    const g = fake()
    g.files[`${REPO}/package.json`] = '{'
    expect(main(['check-version'], g.deps)).toBe(EXIT_FAIL)
    expect(main(['check-version', '--expect', '9.9.9'], fake({ sim: RESUME }).deps)).toBe(EXIT_FAIL)
  })
})

describe('resolveSpawn（Windows npm 垫片）', () => {
  it('非 win32 或非 npm 命令原样返回，不走 shell', () => {
    expect(resolveSpawn('git', ['push', 'origin', 'dev'], 'linux')).toEqual({
      command: 'git',
      args: ['push', 'origin', 'dev'],
      shell: false
    })
    expect(resolveSpawn('git', ['push', 'origin', 'dev'], 'win32')).toEqual({
      command: 'git',
      args: ['push', 'origin', 'dev'],
      shell: false
    })
    expect(resolveSpawn('npm', ['--version'], 'linux')).toEqual({ command: 'npm', args: ['--version'], shell: false })
  })

  it('win32 + npm 经 shell 启动：命令本身不加引号，参数按需加引号', () => {
    expect(resolveSpawn('npm', ['version', '1.0.1', '--no-git-tag-version'], 'win32')).toEqual({
      command: 'npm version 1.0.1 --no-git-tag-version',
      args: [],
      shell: true
    })
    expect(resolveSpawn('npm', ['run', 'my script'], 'win32')).toEqual({
      command: 'npm run "my script"',
      args: [],
      shell: true
    })
  })

  it('win32 + npm 遇到 cmd 无法逐字传递的参数即抛错，不拼被 shell 改写的命令', () => {
    for (const bad of ['a"b', '%PATH%', 'bang!']) {
      expect(() => resolveSpawn('npm', ['run', bad], 'win32')).toThrow(/无法经 shell 安全传递/)
    }
  })
})

describe('spawn Runner 与默认依赖（真进程，不经管道）', () => {
  it('缓冲模式取 stdout 与退出码；logFile 模式写日志；inherit 模式取退出码；cwd 默认仓库根', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-release-runner-'))
    tmpDirs.push(dir)
    const runner = createSpawnRunner(dir)
    // 用 node 打印 cwd：POSIX 的 pwd 在 Windows 上会被 MSYS 映射成 /tmp 形式，与 dir 不等
    expect(runner(process.execPath, ['-e', 'process.stdout.write(process.cwd() + "\\n")'])).toMatchObject({ status: 0, stdout: `${dir}\n` })
    const log = join(dir, 'out.log')
    expect(runner('sh', ['-c', 'echo to-log; echo err-log >&2; exit 3'], { stdio: { logFile: log } }).status).toBe(3)
    expect(readFileSync(log, 'utf8')).toBe('to-log\nerr-log\n')
    expect(runner('true', [], { stdio: 'inherit' }).status).toBe(0)
    expect(runner('sh', ['-c', 'echo $DSH_X'], { env: { DSH_X: 'injected' } }).stdout).toBe('injected\n')
    expect(runner('/nonexistent/binary', []).error).toBeDefined()
    expect(runner('/nonexistent/binary', [], { stdio: 'inherit' }).error).toBeDefined()
    expect(runner('/nonexistent/binary', [], { stdio: { logFile: log } }).error).toBeDefined()
  })

  it('defaultDeps：sha256File 与 readFile 读真文件，sleep 阻塞指定毫秒', () => {
    const dir = mkdtempSync(join(tmpdir(), 'dsh-release-deps-'))
    tmpDirs.push(dir)
    writeFileSync(join(dir, 'f'), 'abc')
    const d = defaultDeps(dir)
    expect(d.sha256File(join(dir, 'f'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(d.readFile(join(dir, 'f'))).toBe('abc')
    expect(d.fileExists(join(dir, 'f'))).toBe(true)
    const t = Date.now()
    d.sleep(20)
    expect(Date.now() - t).toBeGreaterThanOrEqual(15)
    expect(existsSync(dir)).toBe(true)
  })
})

// ── 缺陷修复回归：await-release 失败明细/超时参数化 + 运行锁 ─────────────

describe('await-release 失败明细与超时参数化', () => {
  it('conclusion=failure 时打印失败 job 名与 id，并给出 rerun 与续跑指引', () => {
    const f = fake({
      sim: RESUME,
      overrides: [
        (c, a) => (c === 'gh' && a[0] === 'release' && a[1] === 'view' ? bad('release not found') : undefined),
        (c, a) => (c === 'gh' && a[0] === 'run' && a[1] === 'list' ? ok('[{"databaseId":47850573063,"status":"completed","conclusion":"failure"}]') : undefined),
        (c, a) => {
          if (c === 'gh' && a[0] === 'run' && a[1] === 'view' && a.includes('--json')) {
            return ok('{"jobs":[{"name":"Package (windows-latest)","databaseId":31,"conclusion":"success"},{"name":"Package (macos-latest)","databaseId":32,"conclusion":"failure"},{"name":"Publish","databaseId":33,"conclusion":"skipped"}]}')
          }
          return undefined
        },
      ],
    })
    const s = state()
    expect(awaitRelease(f.deps, s)).toBe(EXIT_FAIL)
    const err = f.errs.join('\n')
    expect(err).toContain('失败 job：Package (macos-latest)（id=32，conclusion=failure）')
    expect(err).not.toContain('失败 job：Package (windows-latest)')
    expect(err).not.toContain('失败 job：Publish')
    expect(err).toContain('Release run 47850573063 结论 failure')
    expect(err).toContain('gh run rerun 47850573063 --failed')
    expect(err).toContain('npm run release -- 1.13.1 --yes')
    expect(s.runId).toBe('47850573063')
  })

  it('jobs 明细查询失败时降级：仍报 run 结论与排查指引', () => {
    const f = fake({
      sim: RESUME,
      overrides: [
        (c, a) => (c === 'gh' && a[0] === 'release' && a[1] === 'view' ? bad('release not found') : undefined),
        (c, a) => (c === 'gh' && a[0] === 'run' && a[1] === 'list' ? ok('[{"databaseId":9,"status":"completed","conclusion":"failure"}]') : undefined),
      ],
    })
    expect(awaitRelease(f.deps, state())).toBe(EXIT_FAIL)
    const err = f.errs.join('\n')
    expect(err).toContain('Release run 9 结论 failure')
    expect(err).toContain('gh run rerun 9 --failed')
    expect(err).toContain('未能读取失败 job 明细')
  })

  it('超时分钟数经 deps.awaitTimeoutMs 可配：小超时下两次轮询即非零退出并给续跑指引', () => {
    const f = fake({
      sim: RESUME,
      overrides: [
        (c, a) => (c === 'gh' && a[0] === 'release' && a[1] === 'view' ? bad('release not found') : undefined),
        (c, a) => (c === 'gh' && a[0] === 'run' && a[1] === 'list' ? ok('[{"databaseId":9,"status":"in_progress","conclusion":""}]') : undefined),
      ],
    })
    f.deps.awaitTimeoutMs = AWAIT_INTERVAL_MS * 2
    expect(awaitRelease(f.deps, state())).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toContain('超时（1 分钟）')
    expect(f.sleeps.length).toBe(2)
    expect(f.errs.join('\n')).toContain('npm run release -- 1.13.1 --yes')
  })

  it('默认超时是 25 分钟', () => {
    expect(AWAIT_TIMEOUT_MS).toBe(25 * 60_000)
  })
})

describe('parseArgs 新参数', () => {
  it('--await-timeout-minutes 与 --log-file 解析', () => {
    expect(parseArgs(['1.13.2', '--yes', '--await-timeout-minutes', '40', '--log-file', '/tmp/r.log'])).toEqual({
      kind: 'release', version: '1.13.2', dryRun: false, yes: true, awaitTimeoutMinutes: 40, logFile: '/tmp/r.log',
    })
  })
  it('--await-timeout-minutes 非正整数或缺值报错', () => {
    expect(parseArgs(['1.13.2', '--await-timeout-minutes', 'abc']).kind).toBe('error')
    expect(parseArgs(['1.13.2', '--await-timeout-minutes', '0']).kind).toBe('error')
    expect(parseArgs(['1.13.2', '--await-timeout-minutes']).kind).toBe('error')
  })
  it('--log-file 缺路径报错；不带新参数时保持原形态', () => {
    expect(parseArgs(['1.13.2', '--log-file']).kind).toBe('error')
    expect(parseArgs(['1.13.2', '--yes'])).toEqual({ kind: 'release', version: '1.13.2', dryRun: false, yes: true, awaitTimeoutMinutes: undefined, logFile: undefined })
  })
})

describe('运行锁（并发拒绝 / 陈旧锁 / 全流程删锁 / dry-run 零写 / 只删自己的）', () => {
  function lockHome(): { home: string; lockPath: string } {
    const home = mkdtempSync(join(tmpdir(), 'release-lock-'))
    tmpDirs.push(home)
    mkdirSync(join(home, '.cache'), { recursive: true })
    return { home, lockPath: releaseLockPath({ HOME: home } as NodeJS.ProcessEnv) }
  }

  it('并发拒绝：锁存在且 pid 存活 → 退出码 1 + 指明在跑实例，不执行任何步骤', () => {
    const { home, lockPath } = lockHome()
    writeFileSync(lockPath, JSON.stringify({ pid: 4242, started_at: '2026-12-07T20:00:00Z', version: '1.13.1', log_file: '/tmp/r.log' }))
    const f = fake({ sim: RESUME, env: { HOME: home } })
    const deps: ReleaseDeps = { ...f.deps, pidAlive: (pid) => pid === 4242 }
    expect(main(['1.13.1', '--yes'], deps)).toBe(EXIT_FAIL)
    expect(f.errs.join('\n')).toContain('另一发版实例运行中：pid=4242 版本=1.13.1')
    expect(f.outs.join('\n')).not.toContain('preflight')
    expect(readFileSync(lockPath, 'utf8')).toContain('4242')
  })

  it('陈旧锁：pid 已死 → 提示疑似异常终止与续跑方式，清旧锁写新锁', () => {
    const { home, lockPath } = lockHome()
    writeFileSync(lockPath, JSON.stringify({ pid: 999999, started_at: '2026-12-07T20:00:00Z', version: '1.13.1', log_file: '/tmp/r.log' }))
    const f = fake({ sim: RESUME, env: { HOME: home } })
    const ac = acquireReleaseLock(f.deps, '1.13.1', '/tmp/r.log', () => false)
    expect(ac).toEqual({ ok: true, stale: true })
    expect(f.errs.join('\n')).toContain('上次发版运行疑似异常终止（pid=999999 版本=1.13.1')
    expect(f.errs.join('\n')).toContain('npm run release -- <版本> --yes')
    expect((JSON.parse(readFileSync(lockPath, 'utf8')) as { pid: number }).pid).toBe(process.pid)
    releaseReleaseLock(f.deps.env)
    expect(existsSync(lockPath)).toBe(false)
  })

  it('main --yes 全流程完成后运行锁被删除（finally 释放）', () => {
    const { home, lockPath } = lockHome()
    const f = fake({
      sim: RESUME,
      env: { HOME: home },
      files: {
        [`${home}/.config/dsh-anywhere/keys/keystore.properties`]: 'storeFile=x\n',
        [`${home}/.config/dsh-anywhere/home-roots.pem`]: homeCA.cert + backupCA.cert,
      },
      overrides: [releaseViewOk(), runListSuccess()],
    })
    const ac = acquireReleaseLock(f.deps, '1.13.1', undefined, () => false)
    expect(ac.ok).toBe(true)
    expect(main(['1.13.1', '--yes'], f.deps)).toBe(0)
    expect(existsSync(lockPath)).toBe(false)
    expect(f.outs.join('\n')).toContain('发版完成：v1.13.1')
  })

  it('dry-run 不创建运行锁（零副作用）', () => {
    const { home, lockPath } = lockHome()
    const f = fake({
      sim: RESUME,
      env: { HOME: home },
      files: {
        [`${home}/.config/dsh-anywhere/keys/keystore.properties`]: 'storeFile=x\n',
        [`${home}/.config/dsh-anywhere/home-roots.pem`]: homeCA.cert + backupCA.cert,
      },
    })
    expect(main(['1.13.1', '--dry-run'], { ...f.deps, pidAlive: () => true })).toBe(0)
    expect(existsSync(lockPath)).toBe(false)
  })

  it('releaseReleaseLock 只删自己 pid 的锁，不动后来者的', () => {
    const { home, lockPath } = lockHome()
    writeFileSync(lockPath, JSON.stringify({ pid: 777, started_at: 'x', version: '1.13.2', log_file: 'y' }))
    releaseReleaseLock({ HOME: home } as NodeJS.ProcessEnv)
    expect(existsSync(lockPath)).toBe(true)
    rmSync(lockPath, { force: true })
  })

  it('expectedAssets 使用 dsh-office Linux 资产前缀而非旧 dsh-anywhere 前缀（release-linux-prefix-fix）', () => {
    const assets = expectedAssets('1.18.0')
    expect(assets).toContain('dsh-office_1.18.0_linux_amd64.AppImage')
    expect(assets).toContain('dsh-office_1.18.0_linux_amd64.deb')
    expect(assets).not.toContain('dsh-anywhere_1.18.0_linux_amd64.AppImage')
    expect(assets).not.toContain('dsh-anywhere_1.18.0_linux_amd64.deb')
  })

  it('sync-office：expectedAssets 含 Electron 五件（Linux 两件、Windows setup.exe、macOS dmg 与 zip）', () => {
    const assets = expectedAssets('1.18.0')
    for (const name of [
      'dsh-office_1.18.0_linux_amd64.AppImage',
      'dsh-office_1.18.0_linux_amd64.deb',
      'dsh-office_1.18.0_windows_amd64_setup.exe',
      'dsh-office_1.18.0_macos_universal.dmg',
      'dsh-office_1.18.0_macos_universal.zip'
    ]) {
      expect(assets).toContain(name)
    }
    // Windows 后缀为 setup.exe，不是原生 installer.exe。
    expect(assets).not.toContain('dsh-office_1.18.0_windows_amd64_installer.exe')
  })
})

describe('sync-office 步骤（electron-cross-platform-packaging）', () => {
  it('sync-office：STEP_NAMES 中 sync-office 紧跟 sync-android 且在 verify-cross 之前；STEPS 键顺序一致', () => {
    const i = STEP_NAMES.indexOf('sync-office')
    expect(i).toBeGreaterThan(0)
    expect(STEP_NAMES[i - 1]).toBe('sync-android')
    expect(STEP_NAMES[i + 1]).toBe('verify-cross')
    expect(Object.keys(STEPS)).toEqual(STEP_NAMES.slice(1))
  })

  it('sync-office：sync 调用时跑 scripts/office-release.mts，HEAD 在 tag 提交', () => {
    const f = fake({ sim: RESUME, files: { [`${UPD}/latest.json`]: JSON.stringify(manifest('1.13.0')) } })
    expect(syncOffice(f.deps, state())).toBe(0)
    const sync = f.calls.find((c) => c.cmd === 'node')
    expect(sync?.args[0]).toBe('scripts/office-release.mts')
    expect(sync?.head).toBe('M1')
    expect(sync?.opts?.stdio).toBe('inherit')
  })

  it('sync-office：office 三条目已是目标版本且五件文件在位时续跑跳过', () => {
    const names = officeArtifactNames('1.13.1')
    const synced = manifest('1.13.1', {
      'office-windows': { version: '1.13.1', file: names.windows, sha256: 'd'.repeat(64), size: 40 },
      'office-macos': { version: '1.13.1', file: names.macosZip, sha256: 'e'.repeat(64), size: 50 },
      'office-linux': { version: '1.13.1', file: names.linuxAppImage, sha256: 'f'.repeat(64), size: 60 },
    })
    const f = fake({
      sim: RESUME,
      files: {
        [`${UPD}/latest.json`]: JSON.stringify(synced),
        [`${UPD}/${names.windows}`]: 'exe',
        [`${UPD}/${names.macosDmg}`]: 'dmg',
        [`${UPD}/${names.macosZip}`]: 'zip',
        [`${UPD}/${names.linuxAppImage}`]: 'appimage',
        [`${UPD}/${names.linuxDeb}`]: 'deb'
      }
    })
    expect(syncOffice(f.deps, state())).toBe(0)
    expect(f.calls.some((c) => c.cmd === 'node')).toBe(false)
    expect(f.outs.join('\n')).toContain('跳过：office 已同步到 1.13.1')
  })

  it('sync-office：verifyCross 对 office 条目缺失或哈希不符判 EXIT_FAIL', () => {
    const names = officeArtifactNames('1.13.1')
    const synced = manifest('1.13.1', {
      'office-windows': { version: '1.13.1', file: names.windows, sha256: 'd'.repeat(64), size: 40 },
      'office-macos': { version: '1.13.1', file: names.macosZip, sha256: 'e'.repeat(64), size: 50 },
      'office-linux': { version: '1.13.1', file: names.linuxAppImage, sha256: 'f'.repeat(64), size: 60 },
    })
    const officeFiles = {
      [`${UPD}/${names.windows}`]: 'exe',
      [`${UPD}/${names.macosZip}`]: 'zip',
      [`${UPD}/${names.linuxAppImage}`]: 'appimage'
    }
    const allAssets = (c: string, a: string[]): ReturnType<Override> =>
      c === 'gh' && a.includes('assets') ? ok(JSON.stringify({ assets: expectedAssets('1.13.1').map((n) => ({ name: n })) })) : undefined
    // 缺 office 条目：strict 模式必须 FAIL（用历史清单）
    const missing = fake({ sim: RESUME, files: { [`${UPD}/latest.json`]: JSON.stringify(legacyManifest('1.13.1')) }, overrides: [allAssets] })
    expect(verifyCross(missing.deps, state())).toBe(EXIT_FAIL)
    expect(missing.errs.join('\n')).toMatch(/office-windows\.version/)
    // 哈希不符：实算 sha256 与清单不一致必须 FAIL
    const mismatch = fake({
      sim: RESUME,
      files: {
        [`${UPD}/latest.json`]: JSON.stringify({
          ...synced,
          'office-windows': { version: '1.13.1', file: names.windows, sha256: '0'.repeat(64), size: 40 }
        }),
        ...officeFiles
      },
      overrides: [allAssets]
    })
    expect(verifyCross(mismatch.deps, state())).toBe(EXIT_FAIL)
    expect(mismatch.errs.join('\n')).toMatch(/sha256 office-windows 实算等于清单/)
  })

  it('sync-office：checkVersionA 三种情形（strict=true 缺条目 FAIL、strict=false 无 office 键 SKIP、strict=false 半残清单 FAIL）', () => {
    // strict=true 缺条目：FAIL
    const strictMissing = fake({ sim: RESUME, files: { [`${UPD}/latest.json`]: JSON.stringify(legacyManifest('1.13.1')) } })
    expect(checkVersionA(strictMissing.deps, '1.13.1', true).some((l) => l.status === 'FAIL' && /office-/.test(l.item))).toBe(true)

    // strict=false 且三个 office 键全部不存在：三条目各出一行 SKIP，item 含条目键名
    const legacy = fake({ sim: RESUME, files: { [`${UPD}/latest.json`]: JSON.stringify(legacyManifest('1.13.1')) } })
    const skipLines = checkVersionA(legacy.deps, '1.13.1', false).filter((l) => l.status === 'SKIP' && /office-/.test(l.item))
    expect(skipLines).toHaveLength(3)
    for (const key of ['office-windows', 'office-macos', 'office-linux']) {
      expect(skipLines.some((l) => l.item.includes(key))).toBe(true)
    }
    expect(checkVersionA(legacy.deps, '1.13.1', false).every((l) => l.status !== 'FAIL')).toBe(true)

    // strict=false 半残清单（只有 office-windows）：三条目全部严格校验，缺项 FAIL 且失败行提到 office-macos
    const names = officeArtifactNames('1.13.1')
    const partial = fake({
      sim: RESUME,
      files: {
        // 半残清单：基于历史清单只加 office-windows 一个键
        [`${UPD}/latest.json`]: JSON.stringify(
          legacyManifest('1.13.1', { 'office-windows': { version: '1.13.1', file: names.windows, sha256: 'd'.repeat(64), size: 40 } })
        ),
        [`${UPD}/${names.windows}`]: 'exe'
      }
    })
    const partialLines = checkVersionA(partial.deps, '1.13.1', false)
    expect(partialLines.some((l) => l.status === 'FAIL' && l.item.includes('office-macos'))).toBe(true)
    expect(partialLines.some((l) => l.status === 'FAIL' && l.item.includes('office-linux'))).toBe(true)
    expect(runCheckVersion(partial.deps)).toBe(EXIT_FAIL)
    expect(partial.errs.join('\n')).toMatch(/office-macos/)
  })
})

describe('原生桌面退役（desktop-native-retire）：发版入口只留 Android 与 Electron', () => {
  it('STEP_NAMES 恰 11 步、不含原生同步步骤；STEPS 键数恰 10', () => {
    expect(STEP_NAMES).toHaveLength(11)
    expect(Object.keys(STEPS)).toHaveLength(10)
    expect(STEP_NAMES.filter((n) => n.startsWith('sync-'))).toEqual(['sync-android', 'sync-office'])
    for (const p of ['windows', 'macos']) expect(STEP_NAMES).not.toContain(`sync-${p}`)
  })

  it('expectedAssets 恰 8 项：Electron 五件、APK、APK 的 sha256 与 SHA256SUMS，不含旧 dsh-anywhere 资产', () => {
    const assets = expectedAssets('1.19.0')
    expect(assets).toHaveLength(8)
    expect(assets.filter((n) => n.startsWith('dsh-anywhere'))).toEqual([])
    expect(assets.filter((n) => n.startsWith('dsh-office_'))).toHaveLength(5)
    expect(assets.slice(-3)).toEqual(['DSH-Anywhere-1.19.0.apk', 'DSH-Anywhere-1.19.0.apk.sha256', 'SHA256SUMS'])
  })

  it('latest.json 带遗留 windows 与 macos 键（旧值、文件不在位）时，checkVersionA 与 verifyCross 的结论与不带这两键完全一致', () => {
    const legacyKeys = {
      windows: { version: '1.13.0', installer: 'dsh-anywhere_1.13.0_windows_amd64_installer.exe', sha256: 'b'.repeat(64), size: 20 },
      macos: { version: '1.13.0', zip: 'dsh-anywhere_1.13.0_macos_universal.zip', sha256: 'c'.repeat(64), size: 30 },
    }
    const allAssets: Override = (c, a) => (c === 'gh' && a.includes('assets') ? ok(JSON.stringify({ assets: expectedAssets('1.13.1').map((n) => ({ name: n })) })) : undefined)
    const plain = fake({ sim: RESUME, overrides: [allAssets] })
    const withLegacy = fake({ sim: RESUME, files: { [`${UPD}/latest.json`]: JSON.stringify(manifest('1.13.1', legacyKeys)) }, overrides: [allAssets] })
    // A 层：两键既不产生 FAIL 行也不产生 SKIP 行，逐行与不带两键时相等
    for (const strict of [true, false]) {
      const a = checkVersionA(plain.deps, '1.13.1', strict)
      const b = checkVersionA(withLegacy.deps, '1.13.1', strict)
      expect(b).toEqual(a)
      expect(b.every((l) => l.status === 'OK')).toBe(true)
    }
    // verify-cross：两边都通过，输出逐行相同，零错误
    expect(verifyCross(plain.deps, state())).toBe(0)
    expect(verifyCross(withLegacy.deps, state())).toBe(0)
    expect(withLegacy.outs).toEqual(plain.outs)
    expect(withLegacy.errs).toEqual([])
  })
})
