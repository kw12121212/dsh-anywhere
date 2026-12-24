// CI 打包前准备家里根证书（技术标准 packaging/release-packages-embed-home-roots）。
// 从 DSH_HOME_ROOTS_B64（仓库 secret：home-roots.pem 的 base64）严格解码，按固定指纹清单核对后写到
// DSH_HOME_ROOTS 指向的临时文件（权限 0600），供随后的打包步骤读取。任何一步不符都以非零退出且不写文件；
// 报错只说原因，不带 secret 与证书内容。
import { rmSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { checkHomeRoots, loadFingerprints, parseHomeRoots } from './home-roots.mts'
import type { HomeRootFingerprints } from './home-roots.mts'

const SECRET = 'DSH_HOME_ROOTS_B64'

/** 严格 base64：只允许换行；字符集、长度与填充必须能原样还原（Buffer.from 本身会忽略坏字符）。 */
export function decodeBase64(value: string): string {
  const compact = value.replace(/[\r\n]/g, '')
  if (compact === '') throw new Error(`${SECRET} 未设置：在仓库 Actions secrets 里配置（见 docs/public-access-runbook.md 2.1）`)
  const bytes = Buffer.from(compact, 'base64')
  if (bytes.toString('base64') !== compact) throw new Error(`${SECRET} 不是合法的 base64`)
  return bytes.toString('utf8')
}

/** 解码、核对并写出根证书文件，返回写入路径。 */
export function prepareHomeRoots(env: NodeJS.ProcessEnv, pinned: () => HomeRootFingerprints = loadFingerprints): string {
  const target = env.DSH_HOME_ROOTS
  if (!target) throw new Error('DSH_HOME_ROOTS 未设置：需要写出根证书的临时文件路径')
  const certs = parseHomeRoots(decodeBase64(env[SECRET] ?? ''), SECRET)
  const problems = checkHomeRoots(certs, pinned())
  if (problems.length > 0) throw new Error(problems.join('；'))
  // 先删再建：文件已存在时 mode 不生效。只写解析出的证书，不写 secret 里的其他文字。
  rmSync(target, { force: true })
  writeFileSync(target, certs.join(''), { mode: 0o600 })
  return target
}

export function main(env: NodeJS.ProcessEnv = process.env, pinned: () => HomeRootFingerprints = loadFingerprints): number {
  try {
    console.log(`ci-home-roots：两张根证书与固定指纹清单一致，已写入 ${prepareHomeRoots(env, pinned)}`)
    return 0
  } catch (error) {
    console.error(`ci-home-roots：${(error as Error).message}`)
    return 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
