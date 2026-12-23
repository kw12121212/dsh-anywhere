// 构建时读入家里根证书（desktop-home-access），与 Android 用同一个文件（android/app/build.gradle.kts 的 homeRootsPem）：
// 环境变量 DSH_HOME_ROOTS 优先，缺省 ~/.config/dsh-anywhere/home-roots.pem，可含多张（在用的根与离线备用根）。
// 没有缺省文件时照常构建，应用里的绑定功能不可用；指定了却读不到证书，或文件里混入私钥时直接失败。证书不进仓库。
import { X509Certificate } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export function readHomeRoots(env: Record<string, string | undefined> = process.env, home: string = homedir()): string[] {
  const named = env['DSH_HOME_ROOTS']
  const path = named ?? join(home, '.config', 'dsh-anywhere', 'home-roots.pem')
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  if (named === undefined && text === '') return []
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
