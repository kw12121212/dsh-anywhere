// 从最终安装包里取出内置的家里根证书，按固定指纹清单逐张核对（技术标准 packaging/release-packages-embed-home-roots）。
// 构建输入正确不代表产物正确，所以只看产物：
//   - 桌面三平台：安装包 → app.asar → out/main 的主进程脚本（electron.vite.config.ts 写入的 __HOME_ROOTS__）；
//   - Android：APK → classes*.dex 里的 BuildConfig.HOME_ROOTS_PEM。
// 用法：node scripts/verify-package-roots.mts [安装包...]；不带参数时核对 dist/ 下本平台应有的全部安装包（CI 打包后）。
// 解包用 7z（三个打包平台与发版机都自带），deb 用 dpkg-deb，macOS 上的 dmg 用 hdiutil。
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { officeArtifactNames } from '../src/main/office-dist.ts'
import { checkHomeRoots, loadFingerprints, parseHomeRoots } from './home-roots.mts'
import type { HomeRootFingerprints } from './home-roots.mts'
import { readPackageVersion } from './package-version.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))

/** 运行外部命令，失败时抛错；可注入以便测试各平台的分支。 */
export type Exec = (command: string, args: string[]) => void

type Run = (command: string, args: string[]) => { status: number | null; stdout: string; stderr: string; error?: string }

/** 把发版脚本的 Runner 接成 Exec。 */
export const runnerExec =
  (run: Run): Exec =>
  (command, args) => {
    const r = run(command, args)
    if (r.status !== 0) {
      throw new Error(`${command} 解包失败：${r.error ?? ((r.stderr || r.stdout).trim().slice(-200) || `退出码 ${String(r.status)}`)}`)
    }
  }

const spawnExec = runnerExec((command, args) => {
  const r = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '', ...(r.error ? { error: r.error.message } : {}) }
})

/** 列出目录下（递归，不跟随符号链接）满足条件的文件。 */
function filesUnder(dir: string, wanted: (name: string) => boolean): string[] {
  const files: string[] = []
  const walk = (current: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      // readdirSync({ recursive: true }) 会跟随目录符号链接；DMG 里的
      // Applications -> /Applications 会因此把整个 /Applications 卷进来。
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile() && wanted(entry.name)) files.push(path)
    }
  }
  walk(dir)
  return files
}

interface AsarNode {
  files?: Record<string, AsarNode>
  offset?: string
  size?: number
}

/** 读出 app.asar 里 out/main 下全部脚本的文本。格式：两段 pickle 头（JSON 目录）后接文件内容。 */
export function asarMainScripts(asar: Buffer): string {
  const base = 8 + asar.readUInt32LE(4)
  const header = JSON.parse(asar.toString('utf8', 16, 16 + asar.readUInt32LE(12))) as AsarNode
  const texts: string[] = []
  const walk = (node: AsarNode): void => {
    for (const [name, child] of Object.entries(node.files ?? {})) {
      if (child.files) walk(child)
      else if (/\.[cm]?js$/.test(name) && child.offset !== undefined) {
        const start = base + Number(child.offset)
        texts.push(asar.toString('utf8', start, start + (child.size ?? 0)))
      }
    }
  }
  walk(header.files?.['out']?.files?.['main'] ?? {})
  return texts.join('\n')
}

/** 解包到 dir，返回每个信任根载体（每个 asar 或含证书的 dex）的文本。 */
function carriers(file: string, dir: string, exec: Exec, platform: string): string[] {
  const kind = extname(file).toLowerCase()
  if (kind === '.apk') {
    exec('7z', ['e', '-y', `-o${dir}`, file, 'classes*.dex'])
    return filesUnder(dir, (n) => n.endsWith('.dex'))
      .map((path) => readFileSync(path, 'latin1'))
      .filter((text) => PEM_BLOCK.test(text))
  }
  const asars = (from: string): string[] => filesUnder(from, (n) => n.endsWith('.asar')).map((path) => asarMainScripts(readFileSync(path)))
  switch (kind) {
    case '.deb':
      exec('dpkg-deb', ['-x', file, dir])
      return asars(dir)
    case '.exe': {
      // NSIS 安装包里应用本体是一个内嵌的 7z。
      const app = join(dir, 'app')
      exec('7z', ['e', '-y', `-o${dir}`, file, '$PLUGINSDIR/app-64.7z'])
      exec('7z', ['x', '-y', `-o${app}`, join(dir, 'app-64.7z'), 'resources/*.asar'])
      return asars(app)
    }
    case '.dmg':
      if (platform === 'darwin') {
        const mount = join(dir, 'mnt')
        mkdirSync(mount)
        exec('hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, file])
        try {
          return asars(mount)
        } finally {
          exec('hdiutil', ['detach', '-force', mount])
        }
      }
      exec('7z', ['x', '-y', `-o${dir}`, file, '-r', '*.asar'])
      return asars(dir)
    case '.zip':
    case '.appimage':
      exec('7z', ['x', '-y', `-o${dir}`, file, '-r', '*.asar'])
      return asars(dir)
    default:
      throw new Error('不认识的安装包类型')
  }
}

// 换行在 dex 里是真换行，在脚本里是字符串转义 \n。
const PEM_BLOCK = /-----BEGIN CERTIFICATE-----(?:\\[rn]|[A-Za-z0-9+/=\s])+-----END CERTIFICATE-----/
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\[rn]|\s)*[A-Za-z0-9+/=]{16}/

/** 核对一个最终安装包，返回全部问题；空数组即通过。 */
export function packageRootProblems(
  file: string,
  pinned: HomeRootFingerprints,
  options: { exec?: Exec; platform?: string } = {}
): string[] {
  if (!existsSync(file)) return ['文件不存在']
  const dir = mkdtempSync(join(tmpdir(), 'package-roots-'))
  try {
    const texts = carriers(file, dir, options.exec ?? spawnExec, options.platform ?? process.platform)
    if (texts.length === 0) return ['安装包里没有找到内置根证书']
    // 多个载体（如 universal 包没有合并 asar）时每一个都必须合规。
    const problems = texts.flatMap((text) => {
      const blocks = text.match(new RegExp(PEM_BLOCK, 'g')) ?? []
      const certs = blocks.flatMap((b) => parseHomeRoots(b.replace(/\\[rn]/g, '\n'), basename(file)))
      return [...(PRIVATE_KEY.test(text) ? ['安装包里混入了私钥'] : []), ...checkHomeRoots(certs, pinned)]
    })
    return [...new Set(problems)]
  } catch (error) {
    return [(error as Error).message]
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

/** 本平台打包应产出的全部安装包（dist/ 下）。 */
export function expectedPackages(platform: string, version: string, dist: string = join(repoRoot, 'dist')): string[] {
  const n = officeArtifactNames(version)
  const names: Record<string, string[]> = { linux: [n.linuxAppImage, n.linuxDeb], win32: [n.windows], darwin: [n.macosDmg, n.macosZip] }
  return (names[platform] ?? []).map((name) => join(dist, name))
}

export function main(argv: string[] = process.argv.slice(2), pinned: () => HomeRootFingerprints = loadFingerprints): number {
  if (argv.includes('-h') || argv.includes('--help')) {
    console.log('用法：node scripts/verify-package-roots.mts [安装包...]（不带参数时核对 dist/ 下本平台的全部安装包）')
    return 0
  }
  try {
    const files = argv.length > 0 ? argv : expectedPackages(process.platform, readPackageVersion(join(repoRoot, 'package.json')))
    if (files.length === 0) throw new Error(`没有要核对的安装包（平台 ${process.platform}）`)
    const fingerprints = pinned()
    let failed = 0
    for (const file of files) {
      const problems = packageRootProblems(file, fingerprints)
      if (problems.length === 0) console.log(`OK   ${basename(file)}：两张根证书与固定指纹清单一致`)
      else {
        failed++
        console.error(`FAIL ${basename(file)}：${problems.join('；')}`)
      }
    }
    return failed === 0 ? 0 : 1
  } catch (error) {
    console.error(`verify-package-roots：${(error as Error).message}`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
