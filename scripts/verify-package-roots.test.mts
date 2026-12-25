// 各安装包格式的解包由假命令扮演（把夹具放进输出目录）；zip、APK、deb 另用真实 7z / dpkg-deb 走一遍。
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { backupCA, homeCA, publicCA } from '../src/main/home/testkit.ts'
import { pinnedFor } from './home-roots-testkit.mts'
import { asarMainScripts, expectedPackages, main, packageRootProblems, runnerExec } from './verify-package-roots.mts'
import type { Exec } from './verify-package-roots.mts'

const dir = mkdtempSync(join(tmpdir(), 'verify-roots-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
afterEach(() => vi.restoreAllMocks())

const pinned = pinnedFor(homeCA.cert, backupCA.cert)
const GOOD = [homeCA.cert, backupCA.cert]
const privateKey = homeCA.key.export({ type: 'pkcs8', format: 'pem' }) as string

function put(path: string, content: string | Buffer = ''): string {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, content)
  return path
}

/** 按 asar 格式打包：两段 pickle 头（JSON 目录）后接文件内容。 */
function asar(files: Record<string, string>): Buffer {
  const root: { files: Record<string, unknown> } = { files: {} }
  const bodies: Buffer[] = []
  let offset = 0
  for (const [path, text] of Object.entries(files)) {
    const parts = path.split('/')
    const name = parts.pop()!
    let node = root
    for (const part of parts) node = (node.files[part] ??= { files: {} }) as typeof root
    const body = Buffer.from(text)
    node.files[name] = { size: body.length, offset: String(offset) }
    offset += body.length
    bodies.push(body)
  }
  const json = Buffer.from(JSON.stringify(root))
  const padded = Math.ceil(json.length / 4) * 4
  const head = Buffer.alloc(16 + padded)
  head.writeUInt32LE(4, 0)
  head.writeUInt32LE(8 + padded, 4)
  head.writeUInt32LE(4 + padded, 8)
  head.writeUInt32LE(json.length, 12)
  json.copy(head, 16)
  return Buffer.concat([head, ...bodies])
}

// 与 electron-vite 的产物同形：数组字面量，换行是转义的 \n；解析 PEM 的正则代码不能被当成证书。
const script = (certs: string[]): string => `const re = /-----BEGIN CERTIFICATE-----[A-Z]+-----END CERTIFICATE-----/;\nvar HOME_ROOTS = ${JSON.stringify(certs)};\n`
const appAsar = (certs: string[]): Buffer => asar({ 'package.json': '{}', 'out/main/index.js': script(certs), 'out/renderer/a.js': 'x' })
const dex = (certs: string[]): string => `dex\n035\0${certs.map((c) => c.trimEnd()).join('\n')}\0`

const outDir = (args: string[]): string => args.find((a) => a.startsWith('-o'))!.slice(2)

const FORMATS: Record<string, { platform: string; exec: (content: Buffer) => Exec }> = {
  'a.AppImage': { platform: 'linux', exec: (c) => (_cmd, a) => void put(join(outDir(a), 'resources/app.asar'), c) },
  'a.zip': { platform: 'darwin', exec: (c) => (_cmd, a) => void put(join(outDir(a), 'DSH Office.app/Contents/Resources/app.asar'), c) },
  'a.deb': { platform: 'linux', exec: (c) => (_cmd, a) => void put(join(a[2]!, 'opt/DSH Office/resources/app.asar'), c) },
  'a.exe': {
    platform: 'win32',
    exec: (c) => (_cmd, a) => void (a.includes('$PLUGINSDIR/app-64.7z') ? put(join(outDir(a), 'app-64.7z')) : put(join(outDir(a), 'resources/app.asar'), c))
  },
  'a.dmg': { platform: 'darwin', exec: (c) => (_cmd, a) => void (a[0] === 'attach' && put(join(a[a.indexOf('-mountpoint') + 1]!, 'DSH Office.app/Contents/Resources/app.asar'), c)) }
}

describe('桌面安装包', () => {
  for (const [name, { platform, exec }] of Object.entries(FORMATS)) {
    const file = put(join(dir, name))
    const check = (content: Buffer): string => packageRootProblems(file, pinned, { platform, exec: exec(content) }).join('；')

    it(`${name}：两张都相符时通过；没有、缺一张、多一张、重复或被换掉时失败`, () => {
      expect(check(appAsar(GOOD))).toBe('')
      expect(check(appAsar([]))).toContain('实际 0 张')
      expect(check(appAsar([homeCA.cert]))).toContain('缺少备用根')
      expect(check(appAsar([...GOOD, publicCA.cert]))).toContain('实际 3 张')
      expect(check(appAsar([homeCA.cert, homeCA.cert]))).toContain('有重复')
      expect(check(appAsar([homeCA.cert, publicCA.cert]))).toContain('指纹不在固定清单里')
    })
  }

  const zip = put(join(dir, 'b.zip'))

  it('根证书只出现在主进程之外的文件里不算数', () => {
    const exec = FORMATS['a.zip']!.exec(asar({ 'out/main/index.js': script([]), 'out/renderer/a.js': script(GOOD) }))
    expect(packageRootProblems(zip, pinned, { exec }).join()).toContain('实际 0 张')
  })

  it('有多个 asar 时每一个都要合规', () => {
    const exec: Exec = (_cmd, a) => {
      put(join(outDir(a), 'Resources/app-x64.asar'), appAsar(GOOD))
      put(join(outDir(a), 'Resources/app-arm64.asar'), appAsar([homeCA.cert]))
    }
    expect(packageRootProblems(zip, pinned, { exec }).join()).toContain('缺少备用根')
  })

  it('混入私钥时失败，文案不带内容', () => {
    const exec = FORMATS['a.zip']!.exec(asar({ 'out/main/index.js': script([...GOOD, privateKey]) }))
    expect(packageRootProblems(zip, pinned, { exec })).toEqual(['安装包里混入了私钥'])
  })

  it('没解出 asar、asar 损坏、解包命令失败、文件缺失或类型不认识时都失败，并清掉临时目录', () => {
    const temps = (): string[] => readdirSync(tmpdir()).filter((n) => n.startsWith('package-roots-'))
    const before = temps()
    expect(packageRootProblems(zip, pinned, { exec: () => {} })).toEqual(['安装包里没有找到内置根证书'])
    expect(packageRootProblems(zip, pinned, { exec: FORMATS['a.zip']!.exec(Buffer.from('坏')) })).toHaveLength(1)
    const failing = runnerExec(() => ({ status: 2, stdout: '', stderr: 'Can not open the file as archive' }))
    expect(packageRootProblems(zip, pinned, { exec: failing })).toEqual(['7z 解包失败：Can not open the file as archive'])
    const missing = runnerExec(() => ({ status: null, stdout: '', stderr: '', error: 'spawnSync 7z ENOENT' }))
    expect(packageRootProblems(zip, pinned, { exec: missing })).toEqual(['7z 解包失败：spawnSync 7z ENOENT'])
    expect(packageRootProblems(join(dir, 'none.zip'), pinned)).toEqual(['文件不存在'])
    expect(packageRootProblems(put(join(dir, 'a.rpm')), pinned)).toEqual(['不认识的安装包类型'])
    expect(temps().filter((n) => !before.includes(n))).toEqual([])
  })

  it('macOS 上的 dmg 用完即卸载，核对失败也一样；其他平台用 7z', () => {
    const dmg = put(join(dir, 'c.dmg'))
    const calls: string[] = []
    packageRootProblems(dmg, pinned, { platform: 'darwin', exec: (c, a) => void calls.push(`${c} ${a[0]}`) })
    expect(calls).toEqual(['hdiutil attach', 'hdiutil detach'])
    calls.length = 0
    packageRootProblems(dmg, pinned, { platform: 'linux', exec: (c, a) => void calls.push(`${c} ${a[0]}`) })
    expect(calls).toEqual(['7z x'])
  })

  it('dmg 挂载目录里的目录符号链接（Applications → 外部目录）不参与遍历', () => {
    // 模拟 electron-builder 的 macOS DMG：挂载目录里既有真实 app 的 asar，也有
    // Applications -> /Applications 符号链接。外部目录放一张不合规的 asar，
    // 如果递归遍历跟随符号链接，就会把外部文件也当成载体并报「缺少备用根」。
    const dmg = put(join(dir, 'symlink.dmg'))
    const external = join(dir, 'symlink-external')
    put(join(external, 'bad.asar'), appAsar([homeCA.cert]))
    const exec: Exec = (_cmd, a) => {
      if (a[0] !== 'attach') return
      const mount = a[a.indexOf('-mountpoint') + 1]!
      put(join(mount, 'DSH Office.app/Contents/Resources/app.asar'), appAsar(GOOD))
      symlinkSync(external, join(mount, 'Applications'), 'dir')
    }
    expect(packageRootProblems(dmg, pinned, { platform: 'darwin', exec })).toEqual([])
  })
})

describe('APK', () => {
  const apk = put(join(dir, 'a.apk'))
  const withDex = (files: Record<string, string>): Exec => (_cmd, a) => {
    for (const [name, text] of Object.entries(files)) put(join(outDir(a), name), text)
  }
  const check = (files: Record<string, string>): string => packageRootProblems(apk, pinned, { exec: withDex(files) }).join('；')

  it('从含证书的 dex 里取出核对，其余 dex 忽略', () => {
    expect(check({ 'classes.dex': 'dex', 'classes2.dex': dex(GOOD) })).toBe('')
  })

  it('没有、缺一张或被换掉时失败', () => {
    expect(check({ 'classes.dex': 'dex' })).toContain('没有找到内置根证书')
    expect(check({ 'classes.dex': dex([homeCA.cert]) })).toContain('缺少备用根')
    expect(check({ 'classes.dex': dex([publicCA.cert, backupCA.cert]) })).toContain('缺少当前根')
  })
})

// 假命令证明不了真实工具的参数写法，这里用真实工具各走一遍。
const has = (tool: string): boolean => spawnSync(tool, ['--help']).error === undefined
describe('真实解包工具', () => {
  it.skipIf(!has('7z'))('7z：zip 与 APK', () => {
    const src = join(dir, 'real')
    put(join(src, 'DSH Office.app/Contents/Resources/app.asar'), appAsar(GOOD))
    put(join(src, 'classes2.dex'), dex(GOOD))
    for (const [name, entry] of [['real.zip', 'DSH Office.app'], ['real.apk', 'classes2.dex']] as const) {
      const file = join(dir, name)
      expect(spawnSync('7z', ['a', '-tzip', file, entry], { cwd: src }).status).toBe(0)
      expect(packageRootProblems(file, pinned)).toEqual([])
      expect(packageRootProblems(file, pinnedFor(homeCA.cert, publicCA.cert)).join()).toContain('缺少备用根')
    }
  })

  it.skipIf(!has('dpkg-deb'))('dpkg-deb：deb', () => {
    const src = join(dir, 'deb')
    put(join(src, 'DEBIAN/control'), 'Package: x\nVersion: 1\nArchitecture: amd64\nMaintainer: x <x@example.com>\nDescription: x\n')
    put(join(src, 'opt/DSH Office/resources/app.asar'), appAsar(GOOD))
    // dpkg-deb 要求控制目录权限在 0755 到 0775 之间，不能随运行者的 umask 变。
    chmodSync(join(src, 'DEBIAN'), 0o755)
    const file = join(dir, 'real.deb')
    expect(spawnSync('dpkg-deb', ['-b', src, file]).status).toBe(0)
    expect(packageRootProblems(file, pinned)).toEqual([])
  })
})

describe('命令行', () => {
  const quiet = (): string[] => {
    const lines: string[] = []
    vi.spyOn(console, 'log').mockImplementation((l: string) => void lines.push(l))
    vi.spyOn(console, 'error').mockImplementation((l: string) => void lines.push(l))
    return lines
  }

  it('各平台应有的安装包固定，缺一件也算失败', () => {
    expect(expectedPackages('linux', '1.2.3', 'd')).toEqual([join('d', 'dsh-office_1.2.3_linux_amd64.AppImage'), join('d', 'dsh-office_1.2.3_linux_amd64.deb')])
    expect(expectedPackages('win32', '1.2.3', 'd')).toEqual([join('d', 'dsh-office_1.2.3_windows_amd64_setup.exe')])
    expect(expectedPackages('darwin', '1.2.3', 'd')).toEqual([join('d', 'dsh-office_1.2.3_macos_universal.dmg'), join('d', 'dsh-office_1.2.3_macos_universal.zip')])
    expect(expectedPackages('aix', '1.2.3', 'd')).toEqual([])
  })

  it('任一安装包不合规即退出 1，逐个报出', () => {
    const lines = quiet()
    expect(main([join(dir, 'x.zip'), join(dir, 'y.deb')], () => pinned)).toBe(1)
    expect(lines).toEqual(['FAIL x.zip：文件不存在', 'FAIL y.deb：文件不存在'])
  })

  it('指纹清单没补齐时退出 1', () => {
    const lines = quiet()
    expect(main([join(dir, 'x.zip')], () => { throw new Error('根证书指纹清单不完整') })).toBe(1)
    expect(lines).toEqual(['verify-package-roots：根证书指纹清单不完整'])
  })

  it('-h 只打印用法', () => {
    const lines = quiet()
    expect(main(['-h'], () => { throw new Error('不该读清单') })).toBe(0)
    expect(lines.join()).toContain('用法')
  })
})

it('asarMainScripts 只读 out/main 下的脚本', () => {
  expect(asarMainScripts(asar({ 'out/main/a.js': '甲', 'out/main/chunks/b.mjs': '乙', 'out/main/c.map': '丙', 'out/preload/d.js': '丁' }))).toBe('甲\n乙')
})
