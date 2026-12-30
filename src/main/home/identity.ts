// 这台电脑的登记信息（desktop-home-access/secrets-encrypted）：私钥与动态码密钥只以系统钥匙加密后的形式落盘，
// 使用时在主进程内存里解开。
import { X509Certificate, createPrivateKey, createPublicKey } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeFileAtomic } from '../config'
import type { DeviceCredential } from './routes'

// Vault 是系统提供的加密；available 为假时不得保存任何密钥。
export interface Vault {
  available(): boolean
  seal(text: string): Promise<Buffer>
  open(data: Buffer): Promise<string>
}

// SafeStorage 是 Electron safeStorage 中用到的部分。
export interface SafeStorage {
  isEncryptionAvailable(): boolean
  getSelectedStorageBackend?(): string
  encryptStringAsync(text: string): Promise<Buffer>
  decryptStringAsync(data: Buffer): Promise<{ result: string }>
}

// systemVault：Linux 没有钥匙串时后端是 basic_text（固定口令），异步接口仍称可用，所以必须看后端名称。
export function systemVault(storage: SafeStorage, platform: NodeJS.Platform): Vault {
  return {
    available: () => {
      if (!storage.isEncryptionAvailable()) return false
      const backend = platform === 'linux' ? (storage.getSelectedStorageBackend?.() ?? 'unknown') : ''
      return backend !== 'basic_text' && backend !== 'unknown'
    },
    seal: (text) => storage.encryptStringAsync(text),
    open: async (data) => (await storage.decryptStringAsync(data)).result
  }
}

export interface Registration {
  host: string
  deviceId: string
  // 设备证书加签发它的设备 CA，PEM。
  chain: readonly string[]
  key: KeyObject
  secret: Buffer
}

// Staged 是已写进文件、还没有生效的登记；previous 是写入之前的文件原文，没有文件时为 null。
export interface Staged {
  next: Registration
  sealed: string
  previous: string | null
}

const spkiOf = (key: KeyObject): Buffer => key.export({ type: 'spki', format: 'der' })

// acceptChain 核对家里返回的证书链：恰好两张，第一张用 publicKey 且由第二张 CA 签发；否则返回 null。
export function acceptChain(value: unknown, publicKey: KeyObject): string[] | null {
  try {
    if (!Array.isArray(value) || value.length !== 2) return null
    const [leaf, ca] = value.map((pem) => new X509Certificate(String(pem)))
    if (!ca!.ca || !leaf!.verify(ca!.publicKey) || !leaf!.checkIssued(ca!) || !spkiOf(leaf!.publicKey).equals(spkiOf(publicKey))) return null
    return [leaf!.toString(), ca!.toString()]
  } catch {
    return null
  }
}

export class DeviceIdentity {
  static readonly FILE = 'device.json'
  private readonly path: string
  private current: Registration | null = null
  private sealed: string | null = null
  // 有登记文件，但系统解不开（例如换了系统账号或钥匙串被清空）。
  private lockedHost: string | null = null

  constructor(
    dir: string,
    readonly vault: Vault
  ) {
    this.path = join(dir, DeviceIdentity.FILE)
  }

  registered(host: string): Registration | null {
    return this.current?.host === host ? this.current : null
  }

  isLocked(host: string): boolean {
    return this.current === null && this.lockedHost === host
  }

  credential(): DeviceCredential | null {
    return this.current === null ? null : { key: this.current.key.export({ type: 'pkcs8', format: 'pem' }) as string, chain: this.current.chain.join('') }
  }

  async load(): Promise<void> {
    let file: { host: string; deviceId: string; chain: unknown; sealed: string }
    try {
      file = JSON.parse(readFileSync(this.path, 'utf8')) as typeof file
      if (typeof file.host !== 'string' || typeof file.deviceId !== 'string' || typeof file.sealed !== 'string') return
    } catch {
      return
    }
    this.lockedHost = file.host
    try {
      if (!this.vault.available()) return
      const secrets = JSON.parse(await this.vault.open(Buffer.from(file.sealed, 'base64'))) as { deviceId: string; key: string; secret: string }
      const key = createPrivateKey(secrets.key)
      const chain = acceptChain(file.chain, createPublicKey(key))
      if (secrets.deviceId !== file.deviceId || chain === null) return
      this.current = { host: file.host, deviceId: file.deviceId, chain, key, secret: Buffer.from(secrets.secret, 'base64') }
      this.sealed = file.sealed
      this.lockedHost = null
    } catch {
      // 保持为解不开
    }
  }

  // prepare 加密新的登记，返回真正写入的动作；写入失败时原有登记不变。
  async prepare(next: Registration): Promise<() => void> {
    const sealed = await this.seal(next)
    return () => this.store(next, sealed)
  }

  // stage 加密新的登记，只写进文件：commit 之前正在使用的仍是原有登记，新的证书不会被拿去连接。
  // beforeWrite 在加密之后、写入之前执行；它抛错就不写。写入失败时文件不变。
  async stage(next: Registration, beforeWrite: () => void): Promise<Staged> {
    const sealed = await this.seal(next)
    beforeWrite()
    const previous = this.raw()
    this.write(next, sealed)
    return { next, sealed, previous }
  }

  // commit 换上已写进文件的登记。
  commit(staged: Staged): void {
    this.use(staged.next, staged.sealed)
  }

  // rollback 把文件恢复成写入之前的样子；正在使用的登记从未变过。
  rollback(staged: Staged): void {
    if (staged.previous === null) rmSync(this.path, { force: true })
    else writeFileAtomic(this.path, staged.previous)
  }

  // renew 换上同一把公钥的新证书，密文不变。
  renew(chain: readonly string[]): void {
    if (this.current !== null && this.sealed !== null) this.store({ ...this.current, chain }, this.sealed)
  }

  forget(): void {
    this.current?.secret.fill(0)
    this.current = null
    this.sealed = null
    this.lockedHost = null
    rmSync(this.path, { force: true })
  }

  private async seal(next: Registration): Promise<string> {
    const text = JSON.stringify({ deviceId: next.deviceId, key: next.key.export({ type: 'pkcs8', format: 'pem' }), secret: next.secret.toString('base64') })
    return (await this.vault.seal(text)).toString('base64')
  }

  // raw 是登记文件的原文；读不出时抛错，不当作没有。
  private raw(): string | null {
    try {
      return readFileSync(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  private store(next: Registration, sealed: string): void {
    this.write(next, sealed)
    this.use(next, sealed)
  }

  private write(next: Registration, sealed: string): void {
    writeFileAtomic(this.path, `${JSON.stringify({ host: next.host, deviceId: next.deviceId, chain: next.chain, sealed })}\n`)
  }

  private use(next: Registration, sealed: string): void {
    this.current = next
    this.sealed = sealed
    this.lockedHost = null
  }
}
