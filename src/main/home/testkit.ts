// 仅供测试：临时证书、扮演家里的真实 TLS 服务（规则照 tools/dsh-authgw）、内存里的保险箱与会话罐。
import { createPublicKey, generateKeyPairSync, verify } from 'node:crypto'
import type { KeyObject } from 'node:crypto'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:https'
import type { Server } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { Socket, connect, createServer as createTcpServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TLSSocket } from 'node:tls'
import { HomeAccess } from './access'
import type { HomeAccessDeps } from './access'
import { issueCertificate } from './certificate'
import { confirmMessage, proofMessage } from './enroll'
import type { SessionJar } from './gateway'
import type { Vault } from './identity'
import { totpCode, totpStep } from './totp'

export const HOST = 'home.test'
export const LAN = '192.168.77.1'
export const RELAY = '203.0.113.10'
export const TOKEN = '0123456789abcdef0123456789abcdef'
export const LINE = `dsh1;origin=https://${HOST}:18791;lan=${LAN}:18791;relay=${RELAY}:18791`
export const CODE = `${LINE};enroll=${TOKEN}`
// 远程登记码与终端标签。
export const REMOTE_CODE = `${CODE};enrollhost=${HOST}:13083`
export const LABEL = '书房的电脑'
export const SECRET_TEXT = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'
export const SECRET = Buffer.from('12345678901234567890')

export interface Authority {
  name: string
  key: KeyObject
  cert: string
}

const pair = (): { publicKey: KeyObject; privateKey: KeyObject } => generateKeyPairSync('ec', { namedCurve: 'P-256' })

function authority(name: string): Authority {
  const { publicKey, privateKey } = pair()
  return { name, key: privateKey, cert: issueCertificate({ subject: name, issuer: name, publicKey, signWith: privateKey, ca: true }) }
}

export const homeCA = authority('home-root')
export const backupCA = authority('backup-root')
export const publicCA = authority('public-root')
export const deviceCA = authority('device-root')

export interface Leaf {
  key: string
  cert: string
}

export function serverLeaf(ca: Authority, dns = HOST): Leaf {
  const { publicKey, privateKey } = pair()
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }) as string, cert: issueCertificate({ subject: 'web', issuer: ca.name, publicKey, signWith: ca.key, dns }) }
}

export const deviceCertificate = (publicKey: KeyObject, subject: string, ca = deviceCA): string =>
  issueCertificate({ subject, issuer: ca.name, publicKey, signWith: ca.key })

export interface Seen {
  line: string
  port: number
  device: string | null
  cookie: string | null
  protocol: string | false | null
  body: string
}

interface Reply {
  status: number
  body?: string
  headers?: Record<string, string | string[]>
}

const refuse = (status: number, code: string, headers: Record<string, string> = {}): Reply => ({
  status,
  body: JSON.stringify({ ok: false, code, error: '说明' }),
  headers
})
export const refusal = refuse

export class FakeHome {
  now = (): number => Date.now()
  readonly seen: Seen[] = []
  readonly codes: string[] = []
  readonly sessions = new Set<string>()
  deviceError: string | null = null
  renewDue = false
  // 替换各处的答复；enrollReply 收到正常答复。
  enrollReply: ((ok: Record<string, unknown>) => Reply | Promise<Reply>) | null = null
  // 远程登记各步的答复；返回 null 表示照常处理，但断开不答复。
  preflightReply: ((ok: Record<string, unknown>) => Reply | null) | null = null
  ackReply: ((ok: Record<string, unknown>) => Reply | null | Promise<Reply | null>) | null = null
  receiptReply: (() => Reply | null) | null = null
  // 等回执的设备：激活之前家里不认它。
  pending: { id: string; key: KeyObject; spki: Buffer } | null = null
  loginReply: Reply | null = null
  renewReply: ((publicKey: KeyObject) => Reply) | null = null
  statusReply: (() => Reply) | null = null
  discoveryReply: (() => Reply) | null = null
  dshReply: ((req: IncomingMessage) => Reply | null) | null = null
  // 前几次登录照常处理，但断开不答复。
  dropLogins = 0
  dshPort = 13080
  issued = 0
  private held: FakeHome['pending'] = null
  private lastStep = Number.MIN_SAFE_INTEGER
  private readonly publicKeys = new Map<string, KeyObject>()

  private constructor(
    readonly server: Server,
    readonly port: number
  ) {}

  static async start(leaf: Leaf = serverLeaf(homeCA)): Promise<FakeHome> {
    let home: FakeHome | null = null
    const server = createServer({ key: leaf.key, cert: leaf.cert, ca: [deviceCA.cert], requestCert: true, rejectUnauthorized: false }, (req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', () => {
        void home!.answer(req, Buffer.concat(chunks).toString('utf8')).then((r) => {
          if (r === null) return req.socket.destroy()
          res.writeHead(r.status, r.headers)
          res.end(r.body ?? '')
        })
      })
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    home = new FakeHome(server, (server.address() as { port: number }).port)
    return home
  }

  lines(): string[] {
    return this.seen.map((s) => s.line)
  }

  close(): void {
    this.server.closeAllConnections()
    this.server.close()
  }

  document(port = this.dshPort): string {
    const service = (path: string, p: number): unknown => ({
      url: `https://${HOST}:${p}${path}`,
      routes: [
        { kind: 'lan', dial: `${LAN}:${p}` },
        { kind: 'relay', dial: `${RELAY}:${p}` },
        { kind: 'tailscale', dial: `${HOST}:${p}` }
      ]
    })
    return JSON.stringify({
      schema: 'dsh-discovery/1',
      services: { dsh: service('', port), updates: service('/dsh-updates/', 18791), diagnostics: service('/api/diagnostics/reports', 18791) }
    })
  }

  private async answer(req: IncomingMessage, body: string): Promise<Reply | null> {
    const peer = (req.socket as TLSSocket).getPeerCertificate()
    const cookie = /__Host-dsh_gw_session=([^;]*)/.exec(req.headers.cookie ?? '')?.[1] ?? null
    this.seen.push({
      line: `${req.method} ${req.url}`,
      port: Number(req.headers.host?.split(':')[1] ?? 443),
      device: (peer?.subject as { CN?: string } | undefined)?.CN ?? null,
      cookie,
      protocol: (req.socket as TLSSocket).alpnProtocol,
      body
    })
    if (req.url?.startsWith('/enroll')) return this.enrolling(req.url, this.seen.at(-1)!.port === 13083, JSON.parse(body) as Record<string, string>)
    if (req.url === '/api/discovery/v1') return this.discoveryReply?.() ?? { status: 200, body: this.document(), headers: { ETag: '"v1"' } }
    if (this.deviceError !== null) return refuse(403, this.deviceError)
    if (this.pending !== null && (peer?.subject as { CN?: string } | undefined)?.CN === this.pending.id) return refuse(403, 'device_unknown')
    const authed = cookie !== null && this.sessions.has(cookie)
    switch (`${req.method} ${req.url}`) {
      case 'GET /__gw/api/status':
        return this.statusReply?.() ?? { status: 200, body: JSON.stringify({ authenticated: authed, renew_due: this.renewDue }) }
      case 'POST /__gw/api/login':
        return this.login((JSON.parse(body) as { code: string }).code)
      case 'POST /__gw/api/logout':
        this.sessions.delete(cookie ?? '')
        return { status: 200, body: '{"ok":true}' }
      case 'POST /__gw/api/renew': {
        const key = this.publicKeys.get(String((peer?.subject as { CN?: string } | undefined)?.CN).split('#')[0]!)
        return this.renewReply !== null && key !== undefined ? this.renewReply(key) : refuse(409, 'not_due')
      }
      default:
        return authed ? (this.dshReply?.(req) ?? { status: 200, body: 'dsh' }) : refuse(401, 'login_required')
    }
  }

  private login(code: string): Reply | null {
    this.codes.push(code)
    if (this.loginReply !== null) return this.loginReply
    const current = totpStep(this.now())
    const step = [current - 1, current, current + 1].find((s) => s > this.lastStep && totpCode(SECRET, s) === code)
    if (step === undefined) return refuse(401, 'invalid_code')
    this.lastStep = step
    const value = `session-value-${this.codes.length}-abcdef`
    this.sessions.add(value)
    if (this.dropLogins > 0) {
      this.dropLogins -= 1
      return null
    }
    return { status: 200, body: '{"ok":true}', headers: { 'Set-Cookie': `__Host-dsh_gw_session=${value}; Path=/; Max-Age=2592000; HttpOnly; Secure; SameSite=Strict` } }
  }

  private async enrolling(path: string, remote: boolean, body: Record<string, string>): Promise<Reply | null> {
    if (!remote) return path === '/enroll' ? this.enroll(body, {}) : refuse(404, 'not_found')
    if (path === '/enroll/ack' || path === '/enroll/receipt') return this.confirm(path, body)
    if (body['token'] !== TOKEN) return refuse(403, 'bad_token')
    if (body['confirm'] !== 'ack-v1') return refuse(426, 'client_update_required')
    if (path === '/enroll/preflight') {
      const ok = { ok: true, label: LABEL }
      return this.preflightReply === null ? { status: 200, body: JSON.stringify(ok) } : this.preflightReply(ok)
    }
    return /^[0-9a-f]{64}$/.test(body['pair'] ?? '') ? this.enroll(body, { pending: true }) : refuse(400, 'bad_pair')
  }

  private confirm(path: string, body: Record<string, string>): Reply | null | Promise<Reply | null> {
    const held = this.held
    if (held === null) return refuse(410, 'closed')
    const domain = path === '/enroll/ack' ? 'dsh-enroll-ack-v1' : 'dsh-enroll-receipt-v1'
    const signed = verify('sha256', confirmMessage(domain, TOKEN, held.id, held.spki), held.key, Buffer.from(body['proof']!, 'base64'))
    if (body['token'] !== TOKEN || body['device_id'] !== held.id || body['spki'] !== held.spki.toString('base64') || !signed) return refuse(403, 'bad_proof')
    if (path === '/enroll/receipt') {
      if (this.pending !== null) return refuse(409, 'not_activated')
      return this.receiptReply === null ? { status: 200, body: '{"ok":true}' } : this.receiptReply()
    }
    const ok = { ok: true, activated: true, device_id: held.id }
    if (this.ackReply !== null) return this.ackReply(ok)
    this.pending = null
    return { status: 200, body: JSON.stringify(ok) }
  }

  private async enroll(body: Record<string, string>, more: Record<string, unknown>): Promise<Reply> {
    if (body['token'] !== TOKEN) return refuse(403, 'bad_token')
    const spki = Buffer.from(body['spki']!, 'base64')
    const key = createPublicKey({ key: spki, type: 'spki', format: 'der' })
    if (!verify('sha256', proofMessage(TOKEN, spki), key, Buffer.from(body['proof']!, 'base64'))) return refuse(400, 'bad_proof')
    const id = `00112233445566${(++this.issued).toString(16).padStart(2, '0')}`
    this.publicKeys.set(id, key)
    if (more['pending'] === true) this.pending = this.held = { id, key, spki }
    const ok = {
      ok: true,
      ...more,
      device_id: id,
      cert_chain: [deviceCertificate(key, id), deviceCA.cert],
      totp: { secret: SECRET_TEXT, algorithm: 'SHA1', digits: 6, period: 30 }
    }
    return (await this.enrollReply?.(ok)) ?? { status: 200, body: JSON.stringify(ok) }
  }
}

// MemoryVault 用可辨认的变换代替加密，便于断言文件里没有原文。
export class MemoryVault implements Vault {
  ok = true
  broken = false
  available(): boolean {
    return this.ok
  }
  async seal(text: string): Promise<Buffer> {
    if (this.broken) throw new Error('keyring')
    return Buffer.from(text).map((b) => b ^ 0x5a) as Buffer
  }
  async open(data: Buffer): Promise<string> {
    if (this.broken) throw new Error('keyring')
    return Buffer.from(data.map((b) => b ^ 0x5a)).toString('utf8')
  }
}

export class MemoryJar implements SessionJar {
  value: string | null = null
  maxAge: number | null = null
  async get(): Promise<string | null> {
    return this.value
  }
  async set(value: string, maxAge: number | null): Promise<void> {
    this.value = value
    this.maxAge = maxAge
  }
  async clear(): Promise<void> {
    this.value = null
  }
}

export const REFUSED = (): Socket => {
  const s = new Socket()
  queueMicrotask(() => s.destroy(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' })))
  return s
}
export const SILENT = (): Socket => new Socket()

// Gate 挡在本机 port 的服务前面：连得上，但 open 之前没有回应。
export interface Gate {
  dial(): Socket
  open(): void
  close(): void
}
export async function gate(port: number): Promise<Gate> {
  let open = (): void => {}
  const opened = new Promise<void>((r) => (open = r))
  const proxy = createTcpServer((client) => {
    client.on('error', () => {})
    void opened.then(() => {
      const up = connect(port, '127.0.0.1')
      up.on('error', () => {})
      client.on('close', () => up.destroy())
      client.pipe(up).pipe(client)
    })
  })
  await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r))
  return { dial: () => connect((proxy.address() as { port: number }).port, '127.0.0.1'), open, close: () => void proxy.close() }
}

export const FAST = { staggerMs: [80, 120], stickyGraceMs: 300, deadlineMs: 1200 }

// Computer 是一台电脑：同一个目录可以「重启」出新的实例。
export class Computer {
  now = 1_800_000_000_000
  readonly slept: number[] = []
  readonly dials: string[] = []
  readonly legacyCleared: string[] = []
  readonly routes: string[] = []
  renewed = 0
  reachable: (host: string) => boolean = () => true
  // 拨号时执行，用来在中途插入动作。
  onDial: (host: string, port: number) => void = () => {}

  constructor(
    readonly home: FakeHome,
    readonly dir = mkdtempSync(join(tmpdir(), 'desktop-home-')),
    readonly vault = new MemoryVault(),
    readonly jar = new MemoryJar()
  ) {
    home.now = () => this.now
  }

  async access(more: Partial<HomeAccessDeps> = {}): Promise<HomeAccess> {
    const access = new HomeAccess({
      dir: this.dir,
      vault: this.vault,
      roots: [homeCA.cert, backupCA.cert],
      systemRoots: [publicCA.cert],
      dial: (host, port) => {
        this.dials.push(`${host}:${port}`)
        this.onDial(host, port)
        return this.reachable(host) ? connect(this.home.port, '127.0.0.1') : REFUSED()
      },
      jar: () => this.jar,
      clearLegacyCookies: async (host) => void this.legacyCleared.push(host),
      onRoute: (s) => this.routes.push(`${s.phase}:${s.route ?? '-'}`),
      onRenewed: () => (this.renewed += 1),
      clock: () => this.now,
      sleep: async (ms) => {
        this.slept.push(ms)
        this.now += ms
      },
      timings: FAST,
      ...more
    })
    await access.load()
    return access
  }

  async bound(): Promise<HomeAccess> {
    const access = await this.access()
    await access.bind(CODE).run(() => {})
    return access
  }

  files(): string {
    return readdirSync(this.dir)
      .sort()
      .map((f) => `${f}\n${readFileSync(join(this.dir, f), 'utf8')}`)
      .join('\n')
  }

  // 用完删掉这台电脑的临时目录；由测试的 afterEach 或用例末调用。共用同一个目录的实例只由创建者删一次。
  dispose(): void {
    rmSync(this.dir, { recursive: true, force: true })
  }
}
