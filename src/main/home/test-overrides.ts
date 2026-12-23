// 端到端测试的替身：只有未打包且显式携带 --dsh-test-home=<文件> 时生效，正式安装包恒为关闭
// （security-secrets/desktop-secrets-need-os-keyring）。文件内容：
// { roots: PEM 列表, dial: { "主机:端口": 本机端口 }, systemVault?: true 表示仍用系统的密钥保管 }。
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import type { Vault } from './identity'

export const TEST_HOME_ARG = '--dsh-test-home='

export interface HomeOverrides {
  roots: string[]
  dial: Record<string, number>
  // 为 null 时仍用系统的密钥保管。
  vault: Vault | null
}

export function testHomeOverrides(isPackaged: boolean, argv: readonly string[]): HomeOverrides | null {
  const path = isPackaged ? undefined : argv.find((a) => a.startsWith(TEST_HOME_ARG))?.slice(TEST_HOME_ARG.length)
  if (path === undefined) return null
  const { roots, dial, systemVault } = JSON.parse(readFileSync(path, 'utf8')) as { roots: string[]; dial: Record<string, number>; systemVault?: boolean }
  if (systemVault === true) return { roots, dial, vault: null }
  const key = createHash('sha256').update('dsh-test-home').digest()
  return {
    roots,
    dial,
    vault: {
      available: () => true,
      seal: async (text) => {
        const iv = randomBytes(12)
        const c = createCipheriv('aes-256-gcm', key, iv)
        const data = Buffer.concat([c.update(text, 'utf8'), c.final()])
        return Buffer.concat([iv, c.getAuthTag(), data])
      },
      open: async (data) => {
        const d = createDecipheriv('aes-256-gcm', key, data.subarray(0, 12))
        d.setAuthTag(data.subarray(12, 28))
        return Buffer.concat([d.update(data.subarray(28)), d.final()]).toString('utf8')
      }
    }
  }
}
