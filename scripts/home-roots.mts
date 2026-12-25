// 构建时读入家里根证书（desktop-home-access），与 Android 用同一个文件（android/app/build.gradle.kts 的 homeRootsPem）：
// 环境变量 DSH_HOME_ROOTS 优先，缺省 ~/.config/dsh-anywhere/home-roots.pem，可含多张（在用的根与离线备用根）。
// 没有缺省文件时照常构建，应用里的绑定功能不可用；指定了却读不到证书，或文件里混入私钥时直接失败。证书不进仓库。
//
// 正式发布另有一道核对（packaging/release-packages-embed-home-roots）：恰好两张、不重复、都是 CA、在有效期内，
// 且 SHA-256 指纹与 home-root-fingerprints.json 逐张一致。清单只存指纹；备用根指纹没补齐（null）时一律不通过。
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const FINGERPRINTS_FILE = 'scripts/home-root-fingerprints.json'

type ReadText = (path: string) => string

const readIfExists: ReadText = (path) => (existsSync(path) ? readFileSync(path, 'utf8') : '')

export function readHomeRoots(
  env: Record<string, string | undefined> = process.env,
  home: string = homedir(),
  read: ReadText = readIfExists
): string[] {
  const named = env['DSH_HOME_ROOTS']
  const path = named ?? join(home, '.config', 'dsh-anywhere', 'home-roots.pem')
  const text = read(path)
  if (named === undefined && text === '') return []
  return parseHomeRoots(text, path)
}

/** 解析 PEM 文本里的全部证书；path 只用于报错，报错不带文件内容。 */
export function parseHomeRoots(text: string, path: string): string[] {
  if (text.includes('PRIVATE KEY')) throw new Error(`家里根证书文件里混入了私钥，拒绝打进安装包：${path}`)
  const blocks = text.match(/-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\s]+-----END CERTIFICATE-----/g) ?? []
  if (blocks.length === 0) throw new Error(`家里根证书文件里没有证书：${path}`)
  return blocks.map((pem) => {
    try {
      return new X509Certificate(pem).toString()
    } catch {
      throw new Error(`家里根证书文件里有损坏的证书：${path}`)
    }
  })
}

/** 两张根证书的 SHA-256 指纹，小写十六进制、不带冒号。 */
export interface HomeRootFingerprints {
  current: string
  backup: string
}

const ROOT_LABELS = { current: '当前根', backup: '备用根' } as const

/** 解析固定指纹清单；缺项、占位或两项相同都抛错，不返回半份清单。 */
export function parseFingerprints(text: string): HomeRootFingerprints {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new Error(`根证书指纹清单缺失或不是合法 JSON：${FINGERPRINTS_FILE}`)
  }
  const map = (raw ?? {}) as Record<string, unknown>
  const one = (key: keyof HomeRootFingerprints): string => {
    const value = map[key]
    // 全是同一个字符的值只可能是占位。
    if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value) || /^(.)\1+$/.test(value)) {
      throw new Error(`根证书指纹清单不完整：${ROOT_LABELS[key]}（${key}）还没有有效的 SHA-256 指纹，补齐 ${FINGERPRINTS_FILE} 之前不能发布`)
    }
    return value
  }
  const pinned = { current: one('current'), backup: one('backup') }
  if (pinned.current === pinned.backup) throw new Error(`根证书指纹清单里当前根与备用根相同：${FINGERPRINTS_FILE}`)
  return pinned
}

export function loadFingerprints(): HomeRootFingerprints {
  return parseFingerprints(readIfExists(fileURLToPath(new URL('./home-root-fingerprints.json', import.meta.url))))
}

/** 按固定清单核对一组根证书，返回全部不符之处；空数组即通过。文案不含证书内容。 */
export function checkHomeRoots(certs: readonly string[], pinned: HomeRootFingerprints, now: Date = new Date()): string[] {
  const problems: string[] = []
  if (certs.length !== 2) problems.push(`根证书必须恰好两张（当前根与备用根），实际 ${certs.length} 张`)
  const parsed = certs.map((pem) => new X509Certificate(pem))
  const prints = parsed.map((cert) => cert.fingerprint256.replaceAll(':', '').toLowerCase())
  if (new Set(prints).size !== prints.length) problems.push('根证书有重复')
  parsed.forEach((cert, i) => {
    const which = `第 ${i + 1} 张根证书`
    if (!cert.ca) problems.push(`${which}不是 CA 证书`)
    // 取反比较：日期解析不出来（NaN）时也算不通过。
    if (!(Date.parse(cert.validFrom) <= now.getTime() && now.getTime() <= Date.parse(cert.validTo))) problems.push(`${which}不在有效期内`)
    if (prints[i] !== pinned.current && prints[i] !== pinned.backup) problems.push(`${which}的指纹不在固定清单里`)
  })
  for (const key of ['current', 'backup'] as const) {
    if (!prints.includes(pinned[key])) problems.push(`缺少${ROOT_LABELS[key]}`)
  }
  return problems
}

/** 发布前核对本机的根证书来源（与构建读同一个文件），返回全部问题；空数组即通过。 */
export function homeRootsProblems(
  env: Record<string, string | undefined>,
  options: { home?: string; read?: ReadText; pinned?: () => HomeRootFingerprints } = {}
): string[] {
  const problems: string[] = []
  const attempt = <T,>(fn: () => T): T | null => {
    try {
      return fn()
    } catch (error) {
      problems.push((error as Error).message)
      return null
    }
  }
  const pinned = attempt(options.pinned ?? loadFingerprints)
  const certs = attempt(() => readHomeRoots(env, options.home, options.read))
  if (certs?.length === 0) problems.push('没有家里根证书文件：~/.config/dsh-anywhere/home-roots.pem 不存在，也没有设置 DSH_HOME_ROOTS')
  else if (pinned && certs) problems.push(...checkHomeRoots(certs, pinned))
  return problems
}
