// android-release 的判定与序列测试：假 Runner 注入，覆盖五类前置失败（含
// DSH_UPDATES_DIR 未设置/目录缺失）、资产冲突、覆盖语义与成功路径命令序列
// （自托管三件套先于 gh upload；不真跑 git/gradle/gh）。
import { afterAll, describe, expect, it } from 'vitest'
import { assetExists, certificatesMatch, apkArtifactName, main, preflight, publishSelfhost, versionCodeOf } from './android-release.mts'
import type { Runner } from './android-release.mts'
import { backupCA, homeCA, publicCA } from '../src/main/home/testkit.ts'
import { pinnedFor } from './home-roots-testkit.mts'
import { readPackageVersion } from './package-version.mts'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { apksignerPath, compareVersionDirs, gradleInvocation, keytoolInvocation, quoteForCmd, shellCommandLine } from './android-release.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

// 家里根证书用测试夹具，不依赖本机的真实根证书。
const rootsDir = mkdtempSync(join(tmpdir(), 'dsh-roots-'))
const ROOTS = join(rootsDir, 'home-roots.pem')
writeFileSync(ROOTS, homeCA.cert + backupCA.cert)
afterAll(() => rmSync(rootsDir, { recursive: true, force: true }))
const pinned = () => pinnedFor(homeCA.cert, backupCA.cert)

const OK = { status: 0, stdout: '', stderr: '' }

function fakeRunner(overrides: Array<{ match: (cmd: string, args: string[]) => boolean; result: { status: number; stdout: string; stderr: string } }>): Runner & { calls: Array<[string, string[]]>; callOpts: Array<{ shell?: boolean; env?: Record<string, string> } | undefined> } {
  const calls: Array<[string, string[]]> = []
  const callOpts: Array<{ shell?: boolean; env?: Record<string, string> } | undefined> = []
  const runner = ((cmd: string, args: string[], opts?: { shell?: boolean; env?: Record<string, string> }) => {
    calls.push([cmd, args])
    callOpts.push(opts)
    for (const o of overrides) {
      if (o.match(cmd, args)) return o.result
    }
    return { status: 0, stdout: '', stderr: '' }
  }) as Runner & { calls: Array<[string, string[]]>; callOpts: Array<{ shell?: boolean; env?: Record<string, string> } | undefined> }
  runner.calls = calls
  runner.callOpts = callOpts
  return runner
}

const goodGit = [
  { match: (c: string, a: string[]) => c === 'git' && a[0] === 'status', result: { status: 0, stdout: '', stderr: '' } },
  { match: (c: string, a: string[]) => c === 'git' && a[0] === 'rev-parse' && a[1] === 'HEAD', result: { status: 0, stdout: 'abc123\n', stderr: '' } },
  { match: (c: string, a: string[]) => c === 'git' && a[0] === 'rev-parse' && a[1]?.startsWith('v1.'), result: { status: 0, stdout: 'abc123\n', stderr: '' } },
]

describe('preflight', () => {
  const env = { DSH_KEYSTORE_PROPS: 'C:/fake/keystore.properties' }

  it('工作区脏即拒绝', () => {
    const r = fakeRunner([{ match: (c, a) => c === 'git' && a[0] === 'status', result: { status: 0, stdout: ' M x.ts\n', stderr: '' } }])
    expect(preflight(r, '1.0.1', env, () => true)).toMatch(/工作区不干净/)
  })

  it('tag 不存在即拒绝', () => {
    const r = fakeRunner([
      { match: (c, a) => c === 'git' && a[0] === 'status', result: OK },
      { match: (c, a) => c === 'git' && a[0] === 'rev-parse' && a[1]?.startsWith('v'), result: { status: 128, stdout: '', stderr: 'fatal' } },
    ])
    expect(preflight(r, '1.0.1', env, () => true)).toMatch(/tag v1\.0\.1 不存在/)
  })

  it('HEAD 与 tag 提交不符即拒绝', () => {
    const r = fakeRunner([
      { match: (c, a) => c === 'git' && a[0] === 'status', result: OK },
      { match: (c, a) => c === 'git' && a[0] === 'rev-parse' && a[1] === 'HEAD', result: { status: 0, stdout: 'def999\n', stderr: '' } },
      { match: (c, a) => c === 'git' && a[0] === 'rev-parse' && a[1]?.startsWith('v'), result: { status: 0, stdout: 'abc123\n', stderr: '' } },
    ])
    expect(preflight(r, '1.0.1', env, () => true)).toMatch(/HEAD 不在 tag/)
  })

  it('Release 不存在即拒绝', () => {
    const r = fakeRunner([
      ...goodGit,
      { match: (c) => c === 'gh', result: { status: 1, stdout: '', stderr: 'release not found' } },
    ])
    expect(preflight(r, '1.0.1', env, () => true)).toMatch(/Release v1\.0\.1 不存在/)
  })

  it('keystore 缺失即拒绝（路径不存在的环境）', () => {
    const r = fakeRunner([...goodGit, { match: (c) => c === 'gh', result: OK }])
    expect(preflight(r, '1.0.1', { DSH_KEYSTORE_PROPS: 'C:/x' }, () => false)).toMatch(/keystore/)
  })

  it('全部满足则通过', () => {
    const r = fakeRunner([...goodGit, { match: (c) => c === 'gh', result: OK }])
    expect(preflight(r, '1.0.1', { ...env, DSH_UPDATES_DIR: 'C:/updates', DSH_HOME_ROOTS: ROOTS }, () => true, pinned)).toBeNull()
  })

  it('家里根证书缺失、不全或指纹清单没补齐即拒绝', () => {
    const r = fakeRunner([...goodGit, { match: (c) => c === 'gh', result: OK }])
    const e = { ...env, DSH_UPDATES_DIR: 'C:/updates' }
    const one = join(rootsDir, 'one.pem')
    writeFileSync(one, homeCA.cert)
    expect(preflight(r, '1.0.1', { ...e, DSH_HOME_ROOTS: join(rootsDir, 'none.pem') }, () => true, pinned)).toMatch(/家里根证书不合规.*没有证书/)
    expect(preflight(r, '1.0.1', { ...e, DSH_HOME_ROOTS: one }, () => true, pinned)).toMatch(/缺少备用根/)
    const incomplete = (): never => { throw new Error('根证书指纹清单不完整') }
    expect(preflight(r, '1.0.1', { ...e, DSH_HOME_ROOTS: ROOTS }, () => true, incomplete)).toMatch(/指纹清单不完整/)
  })

  it('DSH_UPDATES_DIR 未设置即拒绝（自托管同步强制，含 UNC 示例）', () => {
    const r = fakeRunner([...goodGit, { match: (c) => c === 'gh', result: OK }])
    expect(preflight(r, '1.0.1', env, () => true)).toMatch(/DSH_UPDATES_DIR/)
    expect(preflight(r, '1.0.1', env, () => true)).toMatch(/wsl\.localhost/)
  })

  it('DSH_UPDATES_DIR 目录不存在即拒绝', () => {
    const r = fakeRunner([...goodGit, { match: (c) => c === 'gh', result: OK }])
    const e = { ...env, DSH_UPDATES_DIR: 'C:/no/such/updates-dir' }
    expect(preflight(r, '1.0.1', e, (p) => !p.includes('no/such/updates-dir'))).toMatch(/DSH_UPDATES_DIR/)
  })
})

// 发布签名证书的指纹在这里独立写一遍，脚本里的常量被改动时测试会失败。
const RELEASE_CERT = '49b073193b91b1a9ca551c31079e5dabbf2885997f7a285ee284d19eebb04cb8'
const DN = 'CN=DSH Anywhere, O=Keepwriting'
const colons = (hex: string) => hex.toUpperCase().replace(/..(?=.)/g, '$&:')
// 两个工具的真实输出形态：指纹前后还有 SHA-1 等其他行。
const apksignerCert = (sha: string, signer = 'Signer #1') =>
  `${signer} certificate DN: ${DN}\n${signer} certificate SHA-256 digest: ${sha}\n${signer} certificate SHA-1 digest: ${'11'.repeat(20)}\n`
const keytoolCert = (sha: string) =>
  `Owner: ${DN}\nCertificate fingerprints:\n\t SHA1: ${colons('11'.repeat(20))}\n\t SHA256: ${colons(sha)}\nSignature algorithm name: SHA384withRSA\n`

describe('assetExists / certificatesMatch / 命名', () => {
  it('按资产名判定存在', () => {
    const r = fakeRunner([
      { match: (c, a) => c === 'gh' && a[1] === 'view', result: { status: 0, stdout: '{"assets":[{"name":"DSH-Anywhere-1.0.1.apk"},{"name":"other"}]}', stderr: '' } },
    ])
    expect(assetExists(r, 'v1.0.1', 'DSH-Anywhere-1.0.1.apk')).toBe(true)
    expect(assetExists(r, 'v1.0.1', 'DSH-Anywhere-1.0.2.apk')).toBe(false)
  })

  it('签名证书：两侧各恰好一个 SHA-256 指纹，且都等于固定的发布签名指纹才通过', () => {
    const other = 'ab'.repeat(32)
    expect(certificatesMatch(apksignerCert(RELEASE_CERT), keytoolCert(RELEASE_CERT))).toBe(true)
    expect(certificatesMatch(apksignerCert(RELEASE_CERT).replaceAll('\n', '\r\n'), keytoolCert(RELEASE_CERT).replaceAll('\n', '\r\n'))).toBe(true)
    // DN 相同、证书不同；包括两侧一致但不是发布证书。
    expect(certificatesMatch(apksignerCert(other), keytoolCert(RELEASE_CERT))).toBe(false)
    expect(certificatesMatch(apksignerCert(RELEASE_CERT), keytoolCert(other))).toBe(false)
    expect(certificatesMatch(apksignerCert(other), keytoolCert(other))).toBe(false)
    // 缺指纹：只有 DN 不算。
    expect(certificatesMatch(`Signer #1 certificate DN: ${DN}`, `Owner: ${DN}`)).toBe(false)
    expect(certificatesMatch(apksignerCert(RELEASE_CERT), `Owner: ${DN}`)).toBe(false)
    expect(certificatesMatch('', keytoolCert(RELEASE_CERT))).toBe(false)
    // 多个签名者或证书，不论是否相同。
    for (const extra of [RELEASE_CERT, other]) {
      expect(certificatesMatch(apksignerCert(RELEASE_CERT) + apksignerCert(extra, 'Signer #2'), keytoolCert(RELEASE_CERT))).toBe(false)
      expect(certificatesMatch(apksignerCert(RELEASE_CERT) + apksignerCert(extra, 'Signer (minSdkVersion=33, maxSdkVersion=2147483647)'), keytoolCert(RELEASE_CERT))).toBe(false)
      expect(certificatesMatch(apksignerCert(RELEASE_CERT), keytoolCert(RELEASE_CERT) + keytoolCert(extra))).toBe(false)
    }
    // 格式异常：过长、过短、多出内容、缺冒号。
    for (const bad of [`${RELEASE_CERT}00`, RELEASE_CERT.slice(2)]) {
      expect(certificatesMatch(apksignerCert(bad), keytoolCert(RELEASE_CERT))).toBe(false)
      expect(certificatesMatch(apksignerCert(RELEASE_CERT), keytoolCert(bad))).toBe(false)
    }
    expect(certificatesMatch(apksignerCert(`${RELEASE_CERT} x`), keytoolCert(RELEASE_CERT))).toBe(false)
    expect(certificatesMatch(apksignerCert(RELEASE_CERT), `SHA256: ${RELEASE_CERT}`)).toBe(false)
  })

  it('APK 命名带版本', () => {
    expect(apkArtifactName('1.2.3')).toBe('DSH-Anywhere-1.2.3.apk')
  })

  it('versionCodeOf：MAJOR*10000+MINOR*100+PATCH（与 App 侧 VersionSpec 同式）', () => {
    expect(versionCodeOf('1.0.0')).toBe(10000)
    expect(versionCodeOf('1.8.3')).toBe(10803)
    expect(versionCodeOf('2.10.99')).toBe(21099)
  })
})

describe('平台调用形态（回归：v1.1.0 在 Windows 上 spawn ENOENT）', () => {
  it('gradle 入口按平台选择：win32 为 gradlew.bat 且经 shell，非 win32 为无扩展名脚本', () => {
    const g = gradleInvocation()
    if (process.platform === 'win32') {
      expect(g.command.replace(/\\/g, '/')).toBe('android/gradlew.bat')
      expect(g.shell).toBe(true)
    } else {
      expect(g.command).toBe('android/gradlew')
      expect(g.shell).toBe(false)
    }
    expect(g.args).toEqual(['-p', 'android', 'assembleRelease'])
  })

  it('apksigner 路径按平台带扩展名：win32 取 build-tools 内 apksigner.bat，非 win32 取 apksigner', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-android-home-'))
    try {
      const btDir = join(home, 'build-tools', '99.0.0')
      mkdirSync(btDir, { recursive: true })
      writeFileSync(join(btDir, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner'), '')
      const p = apksignerPath(home).replace(/\\/g, '/')
      const expected = `/build-tools/99.0.0/${process.platform === 'win32' ? 'apksigner.bat' : 'apksigner'}`
      expect(p.endsWith(expected)).toBe(true)
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })

  it('keytool 带 -v 与 -storepass:env，密码只进环境变量、不进命令行', () => {
    const k = keytoolInvocation('C:/keys/release.keystore', 'dsh', 'top-secret-pass')
    expect(k.args).toEqual(['-list', '-v', '-keystore', 'C:/keys/release.keystore', '-alias', 'dsh', '-storepass:env', 'DSH_KEYSTORE_STOREPASS'])
    expect(k.env).toEqual({ DSH_KEYSTORE_STOREPASS: 'top-secret-pass' })
    expect(k.args.join(' ')).not.toContain('top-secret-pass')
  })
})

describe('cmd 引用与 build-tools 版本比较（回归：DEP0190 与字典序）', () => {
  it('quoteForCmd：纯实参不变，含空白加引号，内嵌引号加倍', () => {
    expect(quoteForCmd('assembleRelease')).toBe('assembleRelease')
    expect(quoteForCmd('C:/sp ace/x.apk')).toBe('"C:/sp ace/x.apk"')
    expect(quoteForCmd('a"b')).toBe('"a""b"')
  })

  it('shellCommandLine：command 与 args 逐个引用后以空格拼成单命令串', () => {
    expect(shellCommandLine('cmd.bat', ['-p', 'android', 'C:/sp ace/x.apk'])).toBe('cmd.bat -p android "C:/sp ace/x.apk"')
  })

  it('compareVersionDirs：点分数值比较，9.0.0 < 34.0.0、10.0.0 > 9.0.0、相等为 0', () => {
    expect(compareVersionDirs('9.0.0', '34.0.0')).toBeLessThan(0)
    expect(compareVersionDirs('10.0.0', '9.0.0')).toBeGreaterThan(0)
    expect(compareVersionDirs('36.1.0', '36.1.0')).toBe(0)
    expect(['9.0.0', '34.0.0', '10.0.0'].sort(compareVersionDirs)).toEqual(['9.0.0', '10.0.0', '34.0.0'])
  })

  it('apksignerPath 数值取最新：9.0.0 与 34.0.0 并存时取 34.0.0（修复前字典序取 9.0.0）', () => {
    const home = mkdtempSync(join(tmpdir(), 'dsh-bt-sort-'))
    try {
      for (const v of ['9.0.0', '34.0.0']) {
        const d = join(home, 'build-tools', v)
        mkdirSync(d, { recursive: true })
        writeFileSync(join(d, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner'), '')
      }
      expect(apksignerPath(home).replace(/\\/g, '/')).toContain('/34.0.0/')
    } finally {
      rmSync(home, { recursive: true, force: true })
    }
  })
})

describe('main 序列（假 Runner，process.exit 打桩）', () => {
  function withExitStubbed<T>(fn: () => T): { result: T; exits: number[]; messages: string[] } {
    const exits: number[] = []
    const messages: string[] = []
    const origExit = process.exit
    const origErr = console.error
    ;(process as { exit?: unknown }).exit = (code?: number): never => {
      exits.push(code ?? 1)
      throw new Error('exit')
    }
    console.error = (msg: string) => { messages.push(String(msg)) }
    try {
      const result = fn()
      return { result, exits, messages }
    } finally {
      process.exit = origExit
      console.error = origErr
    }
  }

  /** 扮演 7z：把带指定证书的 classes.dex 放进 -o 目录。 */
  const unpackApk = (certs: string[]) => ({
    match: (c: string, a: string[]) => {
      if (c !== '7z') return false
      const dir = a.find((x) => x.startsWith('-o'))!.slice(2)
      writeFileSync(join(dir, 'classes.dex'), `dex\n035\0${certs.join('\n')}\0`)
      return true
    },
    result: OK,
  })

  it.each([
    ['没有根证书', []],
    ['少备用根', [homeCA.cert]],
    ['根证书被换掉', [homeCA.cert, publicCA.cert]],
  ])('最终 APK %s时拒绝发布：自托管目录不变，也不上传', (_name, certs) => {
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-apk-'))
    const updDir = mkdtempSync(join(tmpdir(), 'dsh-updates-'))
    try {
      writeFileSync(join(outDir, 'app-release.apk'), 'dummy-apk')
      const r = fakeRunner([...goodGit, unpackApk(certs), { match: (c) => c === 'gh', result: OK }])
      const { exits, messages } = withExitStubbed(() => {
        expect(() => main([], r, { DSH_KEYSTORE_PROPS: 'C:/fake/keystore.properties', DSH_UPDATES_DIR: updDir, DSH_HOME_ROOTS: ROOTS }, () => true, { pinned, outDir })).toThrow(/exit/)
      })
      expect(exits).toEqual([1])
      expect(messages.join('\n')).toMatch(/最终 APK 的家里根证书不合规，拒绝发布/)
      expect(readdirSync(updDir)).toEqual([])
      expect(r.calls.some(([c, a]) => c === 'gh' && a[1] === 'upload')).toBe(false)
    } finally {
      rmSync(outDir, { recursive: true, force: true })
      rmSync(updDir, { recursive: true, force: true })
    }
  })

  it('同名资产已存在且无 --overwrite 时拒绝（不出现 upload）', () => {
    // 资产名按当前版本派生，避免升版后与 package.json 脱节误走后续构建。
    const r = fakeRunner([
      ...goodGit,
      { match: (c, a) => c === 'gh' && c !== undefined, result: { status: 0, stdout: `{"assets":[{"name":"${apkArtifactName(readPackageVersion(join(repoRoot, 'package.json')))}"}]}`, stderr: '' } },
    ])
    const { exits } = withExitStubbed(() => {
      expect(() => main([], r, { DSH_KEYSTORE_PROPS: 'C:/fake/keystore.properties', DSH_UPDATES_DIR: 'C:/fake/updates', DSH_HOME_ROOTS: ROOTS }, () => true, { pinned })).toThrow(/exit/)
    })
    expect(exits).toEqual([1])
    const uploaded = r.calls.filter(([c, a]) => c === 'gh' && a[0] === 'release' && a[1] === 'upload')
    expect(uploaded).toHaveLength(0)
  })

  it('构建产物缺失即失败（到达 gradle 之后、upload 之前）', () => {
    const r = fakeRunner([...goodGit, { match: (c) => c === 'gh', result: OK }])
    const { exits, messages } = withExitStubbed(() => {
      // fileExists：keystore 与更新目录 true、构建产物 false → 走「未找到构建产物」fail。
      expect(() => main([], r, { DSH_KEYSTORE_PROPS: 'C:/fake/keystore.properties', DSH_UPDATES_DIR: 'C:/fake/updates', DSH_HOME_ROOTS: ROOTS }, (p) => p.includes('keystore.properties') || p.includes('updates'), { pinned })).toThrow(/exit/)
    })
    expect(exits).toEqual([1])
    expect(messages.join('\n')).toMatch(/未找到构建产物/)
    // 命令序列：AAR 构建、assembleRelease 都已发出；从未 upload。
    const commands = r.calls.map(([c, a]) => `${c} ${(a ?? []).join(' ')}`)
    // 正式发版必须强制干净重建 AAR，不复用缓存，且先于 gradle。
    const aarAt = commands.indexOf('node scripts/build-android-tstunnel.mts --force')
    expect(aarAt).toBeGreaterThanOrEqual(0)
    expect(commands.filter((s) => s.includes('build-android-tstunnel.mts'))).toHaveLength(1)
    expect(commands.findIndex((s) => s.includes('assembleRelease'))).toBeGreaterThan(aarAt)
    expect(commands.some((s) => s.includes('release upload'))).toBe(false)
  })

  it('win32 上 gradle 调用为 gradlew.bat 且经 shell（修复前记录的是无扩展名 android/gradlew）', () => {
    const r = fakeRunner([...goodGit, { match: (c) => c === 'gh', result: OK }])
    withExitStubbed(() => {
      expect(() => main([], r, { DSH_KEYSTORE_PROPS: 'C:/fake/keystore.properties', DSH_UPDATES_DIR: 'C:/fake/updates', DSH_HOME_ROOTS: ROOTS }, (p) => p.includes('keystore.properties') || p.includes('updates'), { pinned })).toThrow(/exit/)
    })
    const idx = r.calls.findIndex(([, a]) => a.includes('assembleRelease'))
    expect(idx).toBeGreaterThanOrEqual(0)
    const [cmd] = r.calls[idx]
    if (process.platform === 'win32') {
      expect(cmd.replace(/\\/g, '/')).toBe('android/gradlew.bat')
      expect(r.callOpts[idx]?.shell).toBe(true)
    } else {
      expect(cmd).toBe('android/gradlew')
      expect(r.callOpts[idx]?.shell).toBeUndefined()
    }
  })

  it('成功路径：apksigner 按平台入口与 shell、keytool 透传 env 且带 -v/-storepass:env，密码不进命令行与输出，upload 携带双资产，自托管三件套先于 upload 落盘', () => {
    const version = readPackageVersion(join(repoRoot, 'package.json'))
    const apkName = apkArtifactName(version)
    const storePass = 'unit-test-store-pass'
    // 真实文件四件：keystore.properties、假 androidHome（含 build-tools/99.0.0）、构建产物 app-release.apk（临时输出目录里的哑文件）、自托管更新目录。
    const tmpProps = mkdtempSync(join(tmpdir(), 'dsh-props-'))
    const tmpHome = mkdtempSync(join(tmpdir(), 'dsh-android-home-'))
    const updDir = mkdtempSync(join(tmpdir(), 'dsh-updates-'))
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-apk-'))
    // upload 命中时记录自托管是否已落盘（顺序断言：同步先于上传）。
    let selfhostDoneBeforeUpload = false
    try {
      writeFileSync(join(tmpProps, 'keystore.properties'), `storeFile=C:/fake/release.keystore\nstorePassword=${storePass}\nkeyAlias=dsh\n`)
      mkdirSync(join(tmpHome, 'build-tools', '99.0.0'), { recursive: true })
      writeFileSync(join(tmpHome, 'build-tools', '99.0.0', process.platform === 'win32' ? 'apksigner.bat' : 'apksigner'), '')
      writeFileSync(join(outDir, 'app-release.apk'), 'dummy-apk')
      const r = fakeRunner([
        ...goodGit,
        unpackApk([homeCA.cert, backupCA.cert]),
        { match: (c, a) => c === 'gh' && a[0] === 'release' && a[1] === 'view', result: { status: 0, stdout: '{"assets":[]}', stderr: '' } },
        { match: (c, a) => (c.endsWith('apksigner') || c.endsWith('apksigner.bat')) && a.includes('verify'), result: { status: 0, stdout: apksignerCert(RELEASE_CERT), stderr: '' } },
        { match: (c) => c === 'keytool', result: { status: 0, stdout: keytoolCert(RELEASE_CERT), stderr: '' } },
        {
          // match 在命令命中时才执行：此刻记录自托管是否已落盘（顺序断言）。
          match: (c, a) => {
            if (c === 'gh' && a[0] === 'release' && a[1] === 'upload') {
              selfhostDoneBeforeUpload = existsSync(join(updDir, 'latest.json')) && existsSync(join(updDir, apkName))
              return true
            }
            return false
          },
          result: { status: 0, stdout: '', stderr: '' },
        },
      ])
      main([], r, { DSH_KEYSTORE_PROPS: join(tmpProps, 'keystore.properties'), ANDROID_HOME: tmpHome, DSH_UPDATES_DIR: updDir, DSH_HOME_ROOTS: ROOTS }, (p) => p.includes('keystore.properties') || p.endsWith('app-release.apk') || p.replace(/\\/g, '/').endsWith(updDir.replace(/\\/g, '/')), { pinned, outDir })
      // apksigner：平台入口 + win32 shell。
      const vi = r.calls.findIndex(([c, a]) => (c.endsWith('apksigner') || c.endsWith('apksigner.bat')) && a.includes('verify'))
      expect(vi).toBeGreaterThanOrEqual(0)
      expect(process.platform === 'win32' ? r.calls[vi][0].endsWith('apksigner.bat') : r.calls[vi][0].endsWith('apksigner')).toBe(true)
      expect(r.callOpts[vi]?.shell).toBe(process.platform === 'win32' ? true : undefined)
      // keytool：-v + -storepass:env，密码经 env 透传、不出现在任何命令行参数或 stub 输出。
      const ki = r.calls.findIndex(([c]) => c === 'keytool')
      expect(ki).toBeGreaterThanOrEqual(0)
      expect(r.calls[ki][1]).toContain('-v')
      expect(r.calls[ki][1]).toContain('-storepass:env')
      expect(r.callOpts[ki]?.env).toEqual({ DSH_KEYSTORE_STOREPASS: storePass })
      const allArgs = r.calls.map(([, a]) => a.join(' ')).join(' ')
      expect(allArgs).not.toContain(storePass)
      // upload：APK 与 .sha256 双资产。
      const upload = r.calls.filter(([c, a]) => c === 'gh' && a[0] === 'release' && a[1] === 'upload')
      expect(upload).toHaveLength(1)
      expect(upload[0][1].join(' ')).toContain(apkName)
      expect(upload[0][1].join(' ')).toContain(`${apkName}.sha256`)
      // 自托管三件套：先于 upload 落盘；latest.json 字段与 .sha256 内容自洽。
      expect(selfhostDoneBeforeUpload).toBe(true)
      const manifest = JSON.parse(readFileSync(join(updDir, 'latest.json'), 'utf8')) as {
        version_name: string; version_code: number; sha256: string; size: number
      }
      expect(manifest.version_name).toBe(version)
      expect(manifest.version_code).toBe(versionCodeOf(version))
      expect(manifest.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(manifest.size).toBe(statSync(join(updDir, apkName)).size)
      expect(readFileSync(join(updDir, `${apkName}.sha256`), 'utf8')).toBe(`${manifest.sha256}  ${apkName}\n`)
      // 原子写：目录里不留 latest.json.*.tmp 残片。
      expect(readdirSync(updDir).filter((f) => /^latest\.json\..*\.tmp$/.test(f))).toEqual([])
    } finally {
      rmSync(tmpProps, { recursive: true, force: true })
      rmSync(tmpHome, { recursive: true, force: true })
      rmSync(updDir, { recursive: true, force: true })
      rmSync(outDir, { recursive: true, force: true })
    }
  })

  it('gh 上传失败时自托管已先落盘（同步先于上传，失败可收敛重跑）', () => {
    const version = readPackageVersion(join(repoRoot, 'package.json'))
    const apkName = apkArtifactName(version)
    const storePass = 'unit-test-store-pass'
    const tmpProps = mkdtempSync(join(tmpdir(), 'dsh-props-'))
    const tmpHome = mkdtempSync(join(tmpdir(), 'dsh-android-home-'))
    const updDir = mkdtempSync(join(tmpdir(), 'dsh-updates-'))
    const outDir = mkdtempSync(join(tmpdir(), 'dsh-apk-'))
    try {
      writeFileSync(join(tmpProps, 'keystore.properties'), `storeFile=C:/fake/release.keystore\nstorePassword=${storePass}\nkeyAlias=dsh\n`)
      mkdirSync(join(tmpHome, 'build-tools', '99.0.0'), { recursive: true })
      writeFileSync(join(tmpHome, 'build-tools', '99.0.0', process.platform === 'win32' ? 'apksigner.bat' : 'apksigner'), '')
      writeFileSync(join(outDir, 'app-release.apk'), 'dummy-apk')
      const r = fakeRunner([
        ...goodGit,
        unpackApk([homeCA.cert, backupCA.cert]),
        { match: (c, a) => c === 'gh' && a[0] === 'release' && a[1] === 'view', result: { status: 0, stdout: '{"assets":[]}', stderr: '' } },
        { match: (c, a) => (c.endsWith('apksigner') || c.endsWith('apksigner.bat')) && a.includes('verify'), result: { status: 0, stdout: apksignerCert(RELEASE_CERT), stderr: '' } },
        { match: (c) => c === 'keytool', result: { status: 0, stdout: keytoolCert(RELEASE_CERT), stderr: '' } },
        { match: (c, a) => c === 'gh' && a[0] === 'release' && a[1] === 'upload', result: { status: 1, stdout: '', stderr: 'upload boom' } },
      ])
      const fileExists = (p: string) =>
        p.includes('keystore.properties') || p.endsWith('app-release.apk') || p.replace(/\\/g, '/').endsWith(updDir.replace(/\\/g, '/'))
      const { exits } = withExitStubbed(() => {
        expect(() => main([], r, { DSH_KEYSTORE_PROPS: join(tmpProps, 'keystore.properties'), ANDROID_HOME: tmpHome, DSH_UPDATES_DIR: updDir, DSH_HOME_ROOTS: ROOTS }, fileExists, { pinned, outDir })).toThrow(/exit/)
      })
      expect(exits).toEqual([1])
      // 自托管同步发生在 gh 上传尝试之前：上传失败也已有三件套（重跑收敛）。
      expect(existsSync(join(updDir, 'latest.json'))).toBe(true)
      expect(existsSync(join(updDir, apkName))).toBe(true)
      expect(existsSync(join(updDir, `${apkName}.sha256`))).toBe(true)
    } finally {
      rmSync(tmpProps, { recursive: true, force: true })
      rmSync(tmpHome, { recursive: true, force: true })
      rmSync(updDir, { recursive: true, force: true })
      rmSync(outDir, { recursive: true, force: true })
    }
  })


})

describe('publishSelfhost 合并 latest.json（1.13.1 整写清单冲掉 macOS 条目的回归）', () => {
  const macos = { version: '1.13.0', zip: 'dsh-anywhere_1.13.0_macos_universal.zip', sha256: 'b'.repeat(64), size: 8433318 }
  const windows = { version: '1.13.0', installer: 'dsh-anywhere_1.13.0_windows_amd64_installer.exe', sha256: 'c'.repeat(64), size: 62252725 }

  function withDirs<T>(fn: (updDir: string, apk: string) => T): T {
    const updDir = mkdtempSync(join(tmpdir(), 'dsh-updates-merge-'))
    const srcDir = mkdtempSync(join(tmpdir(), 'dsh-apk-src-'))
    try {
      const apk = join(srcDir, 'DSH-Anywhere-1.13.1.apk')
      writeFileSync(apk, 'apk-bytes')
      return fn(updDir, apk)
    } finally {
      rmSync(updDir, { recursive: true, force: true })
      rmSync(srcDir, { recursive: true, force: true })
    }
  }

  it('预置三平台清单后只替换 Android 四字段，保留 macos 与 windows 子对象逐键相等', () => {
    withDirs((updDir, apk) => {
      writeFileSync(join(updDir, 'latest.json'), `${JSON.stringify({ version_name: '1.13.0', version_code: 11300, sha256: 'a'.repeat(64), size: 1, macos, windows }, null, 2)}\n`)
      publishSelfhost(updDir, apk, 'DSH-Anywhere-1.13.1.apk', 'd'.repeat(64), '1.13.1')
      const manifest = JSON.parse(readFileSync(join(updDir, 'latest.json'), 'utf8')) as Record<string, unknown>
      expect(manifest).toEqual({ version_name: '1.13.1', version_code: 11301, sha256: 'd'.repeat(64), size: statSync(apk).size, macos, windows })
      expect(manifest.macos).toEqual(macos)
      expect(manifest.windows).toEqual(windows)
      expect(readdirSync(updDir).filter((n) => n.endsWith('.tmp'))).toEqual([])
    })
  })

  it('latest.json 不存在时从空对象开始，只写 Android 四字段', () => {
    withDirs((updDir, apk) => {
      publishSelfhost(updDir, apk, 'DSH-Anywhere-1.13.1.apk', 'd'.repeat(64), '1.13.1')
      const manifest = JSON.parse(readFileSync(join(updDir, 'latest.json'), 'utf8')) as Record<string, unknown>
      expect(manifest).toEqual({ version_name: '1.13.1', version_code: 11301, sha256: 'd'.repeat(64), size: statSync(apk).size })
    })
  })

  it('latest.json 为非法 JSON 时拒绝写入：抛错、原文件字节不变、不落 APK 与 .sha256', () => {
    withDirs((updDir, apk) => {
      const broken = '{"version_name": "1.13.0", "macos": {'
      writeFileSync(join(updDir, 'latest.json'), broken)
      expect(() => publishSelfhost(updDir, apk, 'DSH-Anywhere-1.13.1.apk', 'd'.repeat(64), '1.13.1')).toThrow(/不是合法 JSON/)
      expect(readFileSync(join(updDir, 'latest.json'), 'utf8')).toBe(broken)
      expect(readdirSync(updDir).sort()).toEqual(['latest.json'])
    })
  })

  it('latest.json 是 JSON 但不是对象（数组）时同样拒绝写入', () => {
    withDirs((updDir, apk) => {
      writeFileSync(join(updDir, 'latest.json'), '[]')
      expect(() => publishSelfhost(updDir, apk, 'DSH-Anywhere-1.13.1.apk', 'd'.repeat(64), '1.13.1')).toThrow(/不是合法 JSON/)
      expect(readFileSync(join(updDir, 'latest.json'), 'utf8')).toBe('[]')
    })
  })
})
