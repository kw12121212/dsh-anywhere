// 本机转发口（desktop-home-access/local-door-private）：Chromium 不能指定拨号地址，也不能直接使用应用保存的设备证书，
// 所以会话分区把发往家里的连接交给这里，由主进程选路并完成双向证书核对。只在两条 TLS 之间搬运字节，不解析 HTTP。
import { X509Certificate, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { createServer } from 'node:net'
import type { Server, Socket } from 'node:net'
import { TLSSocket } from 'node:tls'
import { issueCertificate } from './certificate'
import { RouteError } from './routes'

const MAX_HEAD = 8 * 1024
const HEAD_TIMEOUT_MS = 10_000
export const DOOR_USER = 'dsh'

export interface DoorTarget {
  knows(host: string, port: number): boolean
  open(host: string, port: number): Promise<TLSSocket>
}

const reply = (status: string, extra = ''): string => `HTTP/1.1 ${status}\r\n${extra}Content-Length: 0\r\n\r\n`

export class LocalDoor {
  // 每次启动现生成：口令与证书都不落盘。
  readonly secret = randomBytes(32).toString('base64url')
  readonly fingerprint: string
  private readonly key: string
  private readonly cert: string
  private readonly sockets = new Set<Socket>()
  private server: Server | null = null
  private listening = 0

  constructor(
    readonly host: string,
    private readonly target: DoorTarget
  ) {
    const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
    this.cert = issueCertificate({ subject: 'dsh-local', issuer: 'dsh-local', publicKey, signWith: privateKey, dns: host })
    this.key = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string
    this.fingerprint = new X509Certificate(this.cert).fingerprint256
  }

  get port(): number {
    return this.listening
  }

  start(): Promise<void> {
    return new Promise((resolve, reject) => {
      const server = createServer((socket) => this.serve(socket))
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        server.off('error', reject)
        server.on('error', () => {})
        this.server = server
        this.listening = (server.address() as { port: number }).port
        resolve()
      })
    })
  }

  // drop 断开现有连接，之后的连接重新选路并出示当前的设备证书。
  drop(): void {
    for (const socket of this.sockets) socket.destroy()
  }

  close(): void {
    this.server?.close()
    this.server = null
    this.drop()
  }

  private hold(socket: Socket): void {
    this.sockets.add(socket)
    socket.on('error', () => socket.destroy())
    socket.once('close', () => this.sockets.delete(socket))
  }

  private serve(socket: Socket): void {
    this.hold(socket)
    const timer = setTimeout(() => socket.destroy(), HEAD_TIMEOUT_MS)
    socket.once('close', () => clearTimeout(timer))
    let head = Buffer.alloc(0)
    const refuse = (status: string): void => {
      socket.off('data', read)
      socket.end(reply(status, 'Connection: close\r\n'))
    }
    const read = (chunk: Buffer): void => {
      head = Buffer.concat([head, chunk])
      const end = head.indexOf('\r\n\r\n')
      if (end < 0) {
        if (head.length > MAX_HEAD) refuse('431 Request Header Fields Too Large')
        return
      }
      const lines = head.subarray(0, end).toString('latin1').split('\r\n')
      const extra = head.length - end - 4
      head = Buffer.alloc(0)
      const m = /^CONNECT ([^\s:]+):(\d{1,5}) HTTP\/1\.1$/.exec(lines[0]!)
      if (m === null || extra > 0) return refuse('400 Bad Request')
      if (!this.authorized(lines)) {
        // 不关闭连接：Chromium 会在同一条连接上带口令重发
        socket.write(reply('407 Proxy Authentication Required', 'Proxy-Authenticate: Basic realm="dsh"\r\n'))
        return
      }
      const host = m[1]!.toLowerCase()
      const port = Number(m[2])
      if (host !== this.host || !this.target.knows(host, port)) return refuse('403 Forbidden')
      clearTimeout(timer)
      socket.off('data', read)
      socket.pause()
      this.target.open(host, port).then(
        (home) => this.join(socket, home),
        (error: unknown) => socket.end(reply(error instanceof RouteError && error.untrusted !== null ? '495 Untrusted' : '502 Bad Gateway', 'Connection: close\r\n'))
      )
    }
    socket.on('data', read)
  }

  private authorized(lines: string[]): boolean {
    const given = lines.find((l) => /^proxy-authorization:/i.test(l))?.replace(/^[^:]*:\s*/, '').trim() ?? ''
    const want = `Basic ${Buffer.from(`${DOOR_USER}:${this.secret}`).toString('base64')}`
    const a = Buffer.from(given)
    const b = Buffer.from(want)
    return a.length === b.length && timingSafeEqual(a, b)
  }

  private join(socket: Socket, home: TLSSocket): void {
    if (socket.destroyed) {
      home.destroy()
      return
    }
    this.hold(home)
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n')
    const inside = new TLSSocket(socket, { isServer: true, key: this.key, cert: this.cert, minVersion: 'TLSv1.2', ALPNProtocols: ['http/1.1'] })
    inside.on('error', () => home.destroy())
    inside.on('close', () => home.destroy())
    home.on('error', () => socket.destroy())
    home.pipe(inside)
    inside.pipe(home)
  }
}
