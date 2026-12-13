import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// 与 dsh web 会话失效时返回的正文一致。
export const EXPIRED_TEXT = 'dsh web authentication required; reopen the URL printed by dsh web.\n'
export const VALID_TOKEN = 'launch-token-abc123'

export interface RequestRecord {
  path: string
  cookie: 'valid' | 'invalid' | 'none'
}

// ApiRecord 记录 /api/bot 与 /api/bot/feed 请求的端点与关键请求头，供断言不带 Origin、Host 为受信地址。
export interface ApiRecord {
  method: string
  path: string
  endpoint: string | null
  payload?: Record<string, unknown>
  origin: string | undefined
  host: string | undefined
  lastEventId: string | undefined
}

// FakeTeam 是 state 应答中的团队数据；形态取 testdata/dsbot/state-full.json 的真实脱敏结构。
export interface FakeTeam {
  bots: unknown[]
  rooms: unknown[]
  sections: unknown[]
  agents: unknown[]
}

const DSBOT_FIXTURES = join(__dirname, '..', 'testdata', 'dsbot')
const FEED_BOOT = '00000000-0000-4000-8000-000000000047'

// FakeDsh 模拟 dsh web 的启动令牌流程：带有效 token 的请求签发 HttpOnly、SameSite=Strict 会话 cookie
// 并 302 到去掉 token 的地址；没有有效会话时返回 401 与固定正文；/status/502 返回带正文的 502，/status/502-empty 返回正文为空的 502。
//
// DS-Bot 部分（像素办公室开发期入口用）：POST /api/bot 的 hello、update-check、state 应答取
// testdata/dsbot 的真实脱敏夹具（hello.json、update-check-047.json、state-unchanged.json 的形态），
// GET /api/bot/feed 先发带 id 的 hello 帧并保持连接，pushFeed 向在役连接推帧；未持有效会话时 401，
// apiStatus 可强制下一次起的 /api/bot 应答为指定状态（如 403）。
export class FakeDsh {
  readonly requests: RequestRecord[] = []
  readonly apiRequests: ApiRecord[] = []
  private readonly sessions = new Set<string>()
  private readonly feeds = new Set<ServerResponse>()
  private server: Server | null = null
  private port = 0
  private revision = 100
  private feedSeq = 0
  private team: FakeTeam = { bots: [], rooms: [], sections: [], agents: [] }
  // liveFields 随下一次起的 state 应答下发（live-sync-043：unchanged 应答可只覆盖随附的 live 字段）。
  private liveFields: Record<string, unknown> = {}
  private forcedApiStatus: number | null = null
  private chatResponse: Record<string, unknown> = { items: [], cursor: null }
  // 私聊 chat 带 cursor 翻页时的应答（null 表示沿用首屏应答）；0.4.7 的 cursor 是 {part, beforeSeq} 对象
  private chatEarlierResponse: Record<string, unknown> | null = null
  // 私聊 chat 以 cursor {part: i}（不带 beforeSeq）定位旧分段时按段号返回的应答
  private chatPartResponses = new Map<number, Record<string, unknown>>()
  private sideSeq = 0

  get baseURL(): string {
    return `http://127.0.0.1:${this.port}/`
  }

  async start(port = 0): Promise<void> {
    const server = createServer((req, res) => this.handle(req, res))
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(port, '127.0.0.1', () => resolve())
    })
    this.server = server
    this.port = (server.address() as AddressInfo).port
  }

  // setTeam 替换团队数据并推进 revision；已打开的 feed 连接收到 revision 事件。
  setTeam(team: FakeTeam): void {
    this.team = team
    this.revision += 1
    this.pushFeed('revision', { revision: this.revision })
  }

  // setLive 设定随 state 应答下发的 live 字段并推 live 事件，让主进程做一次增量补齐。
  setLive(fields: Record<string, unknown>): void {
    this.liveFields = fields
    this.pushFeed('live', { key: `${FEED_BOOT}:live` })
  }

  setChatResponse(payload: Record<string, unknown>): void {
    this.chatResponse = payload
  }

  setChatEarlierResponse(payload: Record<string, unknown> | null): void {
    this.chatEarlierResponse = payload
  }

  setChatPartResponse(part: number, payload: Record<string, unknown>): void {
    this.chatPartResponses.set(part, payload)
  }

  // apiStatus 让后续 /api/bot 与 feed 请求直接返回该 HTTP 状态（null 恢复正常）。
  apiStatus(status: number | null): void {
    this.forcedApiStatus = status
  }

  pushFeed(event: string, data: unknown): void {
    this.feedSeq += 1
    for (const res of this.feeds) {
      res.write(`id: ${FEED_BOOT}:${this.feedSeq}\nevent: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
    }
  }

  get openFeeds(): number {
    return this.feeds.size
  }

  async stop(): Promise<void> {
    for (const res of this.feeds) {
      res.destroy()
    }
    this.feeds.clear()
    const server = this.server
    this.server = null
    if (server !== null) {
      server.closeAllConnections()
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  }

  // expireSessions 模拟 dsh web 重启：已签发的会话全部失效。
  expireSessions(): void {
    this.sessions.clear()
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url ?? '/', this.baseURL)
    const session = /(?:^|;\s*)dsh_session=([^;]+)/.exec(req.headers.cookie ?? '')?.[1]
    const valid = session !== undefined && this.sessions.has(session)
    if (url.pathname.startsWith('/api/')) {
      this.handleApi(req, res, url, valid)
      return
    }
    const token = url.searchParams.get('token')
    url.searchParams.delete('token')
    this.requests.push({
      path: `${url.pathname}${url.search}${token === null ? '' : `${url.search === '' ? '?' : '&'}token=*`}`,
      cookie: valid ? 'valid' : session === undefined ? 'none' : 'invalid'
    })

    if (token === VALID_TOKEN) {
      const id = randomBytes(8).toString('hex')
      this.sessions.add(id)
      res.writeHead(302, {
        'Set-Cookie': `dsh_session=${id}; HttpOnly; SameSite=Strict; Path=/; Max-Age=3600`,
        Location: `${url.pathname}${url.search}`
      })
      res.end()
      return
    }
    if (url.pathname === '/status/502-empty') {
      res.writeHead(502)
      res.end()
      return
    }
    if (url.pathname === '/status/502') {
      res.writeHead(502, { 'Content-Type': 'text/plain' })
      res.end('bad gateway from fake dsh')
      return
    }
    if (!valid) {
      res.writeHead(401, { 'Content-Type': 'text/plain' })
      res.end(EXPIRED_TEXT)
      return
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><title>harness ${url.pathname}</title>
<h1 id="harness">harness ${url.pathname}</h1>
<a id="same" href="/sessions/1">same</a>
<a id="blank" href="/sessions/3" target="_blank">blank</a>
<a id="ext" href="https://example.org/docs">ext</a>
<a id="port" href="http://127.0.0.1:${this.port === 1 ? 2 : 1}/">port</a>
<a id="file" href="file:///etc/passwd">file</a>`)
  }

  private handleApi(req: IncomingMessage, res: ServerResponse, url: URL, valid: boolean): void {
    const record: ApiRecord = {
      method: req.method ?? '',
      path: url.pathname,
      endpoint: null,
      origin: req.headers.origin,
      host: req.headers.host,
      lastEventId: typeof req.headers['last-event-id'] === 'string' ? req.headers['last-event-id'] : undefined
    }
    if (this.forcedApiStatus !== null) {
      this.apiRequests.push(record)
      res.writeHead(this.forcedApiStatus, { 'Content-Type': 'text/plain' })
      res.end('forbidden')
      return
    }
    if (!valid) {
      this.apiRequests.push(record)
      res.writeHead(401, { 'Content-Type': 'text/plain' })
      res.end(EXPIRED_TEXT)
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/file') {
      this.apiRequests.push(record)
      const filePath = url.searchParams.get('path') ?? ''
      const v = url.searchParams.get('v')
      if (filePath === '/tmp/redirect.png' && !v) {
        // 与真实 dsh serveFile 一致：Location 仅给查询串
        res.writeHead(302, { Location: '?path=%2Ftmp%2Fredirect.png&v=1' })
        res.end()
        return
      }
      if (filePath === '/tmp/redirect.png' && v === '1') {
        const png = Buffer.from(
          'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
          'base64'
        )
        res.writeHead(200, { 'Content-Type': 'image/png', 'Content-Length': String(png.length) })
        res.end(png)
        return
      }
      if (filePath === '/tmp/cross.png') {
        res.writeHead(302, { Location: 'https://evil.other.example/leak.png' })
        res.end()
        return
      }
      if (filePath === '/tmp/413.bin') {
        res.writeHead(413, { 'Content-Type': 'text/plain' })
        res.end('too large')
        return
      }
      res.writeHead(404, { 'Content-Type': 'text/plain' })
      res.end('not found')
      return
    }
    if (req.method === 'GET' && url.pathname === '/api/bot/feed') {
      this.apiRequests.push(record)
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' })
      this.feedSeq += 1
      const hello = { revision: this.revision, api: 1, boot: FEED_BOOT, seq: 1, resumed: false, feedSeq: this.feedSeq }
      res.write(`id: ${FEED_BOOT}:${this.feedSeq}\nevent: hello\ndata: ${JSON.stringify(hello)}\n\n`)
      this.feeds.add(res)
      res.on('close', () => this.feeds.delete(res))
      return
    }
    if (req.method !== 'POST' || url.pathname !== '/api/bot') {
      this.apiRequests.push(record)
      res.writeHead(405, { Allow: 'GET, HEAD' })
      res.end()
      return
    }
    let body = ''
    req.on('data', (chunk: Buffer) => {
      body += chunk.toString('utf8')
    })
    req.on('end', () => {
      let envelope: { endpoint?: unknown; payload?: { since?: unknown } } = {}
      try {
        envelope = JSON.parse(body) as typeof envelope
      } catch {
        // 非 JSON 信封按未知端点处理。
      }
      record.endpoint = typeof envelope.endpoint === 'string' ? envelope.endpoint : null
      if (envelope.payload && typeof envelope.payload === 'object') {
        record.payload = envelope.payload as Record<string, unknown>
      }
      this.apiRequests.push(record)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(this.answer(record.endpoint, envelope.payload)))
    })
  }

  private answer(endpoint: string | null, payload: { since?: unknown } | undefined): unknown {
    if (endpoint === 'hello') {
      const hello = fixture('hello.json') as { value: Record<string, unknown> }
      return { ok: true, value: { ...hello.value, boot: FEED_BOOT, revision: this.revision } }
    }
    if (endpoint === 'update-check') {
      return fixture('update-check-047.json')
    }
    if (endpoint === 'state') {
      if (payload?.since === this.revision) {
        return { ok: true, value: { revision: this.revision, unchanged: true, liveKey: `${FEED_BOOT}:1`, ...this.liveFields } }
      }
      return { ok: true, value: { revision: this.revision, liveKey: `${FEED_BOOT}:1`, ...this.team, ...this.liveFields } }
    }
    if (endpoint === 'chat') {
      const botId = (payload as { botId?: unknown } | undefined)?.botId
      if (typeof botId !== 'string' || botId.length === 0) {
        return { ok: false, error: { code: 'bot/not-found', message: 'Unknown Bot', details: {} } }
      }
      const cursor = (payload as { cursor?: unknown } | undefined)?.cursor
      const c = (typeof cursor === 'object' && cursor !== null ? cursor : {}) as { part?: unknown; beforeSeq?: unknown }
      if (typeof c.part === 'number' && c.beforeSeq === undefined && this.chatPartResponses.has(c.part)) {
        return { ok: true, value: this.chatPartResponses.get(c.part) }
      }
      if (cursor !== undefined && cursor !== null && this.chatEarlierResponse !== null) {
        return { ok: true, value: this.chatEarlierResponse }
      }
      return { ok: true, value: this.chatResponse }
    }
    if (endpoint === 'room-chat') {
      return { ok: true, value: this.chatResponse }
    }
    if (endpoint === 'image') {
      const p = (payload ?? {}) as { sessionId?: unknown; attachmentId?: unknown }
      if (typeof p.sessionId !== 'string' || p.sessionId.length === 0) {
        return { ok: false, error: { code: 'bot/not-found', message: 'Unknown session', details: {} } }
      }
      if (typeof p.attachmentId !== 'string' || p.attachmentId.length === 0) {
        return { ok: false, error: { code: 'bot/invalid', message: 'Missing attachmentId', details: {} } }
      }
      return {
        ok: true,
        value: {
          mime: 'image/png',
          data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=='
        }
      }
    }
    if (endpoint === 'file-download') {
      const p = (payload ?? {}) as { offset?: number }
      const offset = typeof p.offset === 'number' ? p.offset : 0
      const chunk1 = 512 * 1024
      const total = 600 * 1024
      if (offset === 0) {
        return {
          ok: true,
          value: {
            name: 'report.bin',
            mime: 'application/octet-stream',
            bytes: Buffer.alloc(chunk1, 0x41).toString('base64'),
            size: total,
            version: 'v-1',
            nextOffset: chunk1,
            done: false
          }
        }
      }
      return {
        ok: true,
        value: {
          name: 'report.bin',
          mime: 'application/octet-stream',
          bytes: Buffer.alloc(total - chunk1, 0x42).toString('base64'),
          size: total,
          version: 'v-1',
          nextOffset: total,
          done: true
        }
      }
    }
    if (endpoint === 'stage-image') {
      return { ok: true, value: { id: 'img-staged-1' } }
    }
    if (endpoint === 'stage-file') {
      return { ok: true, value: { id: 'file-staged-1' } }
    }
    if (endpoint === 'send') {
      const p = (payload ?? {}) as { sessionId?: unknown; roomId?: unknown }
      if (typeof p.sessionId !== 'string' || p.sessionId.length === 0 || p.roomId !== undefined) {
        return { ok: false, error: { code: 'bot/invalid', message: 'Nothing to send', details: {} } }
      }
      return { ok: true, value: { ok: true } }
    }
    if (endpoint === 'steer') {
      return { ok: true, value: { ok: true } }
    }
    if (endpoint === 'side-new') {
      this.sideSeq += 1
      return { ok: true, value: { chatId: `side-${this.sideSeq}` } }
    }
    if (endpoint === 'side-ask') {
      return { ok: true, value: { chatId: `side-${this.sideSeq || 1}`, entryId: `entry-${this.sideSeq || 1}`, answer: 'Side reply ok' } }
    }
    if (endpoint === 'side-close') {
      return { ok: true, value: {} }
    }
    if (endpoint === 'btw-delete') {
      return { ok: true, value: { deleted: true } }
    }
    return { ok: false, error: { code: 'bot/not-found', message: `Unknown endpoint ${endpoint ?? ''}`, details: {} } }
  }
}

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(DSBOT_FIXTURES, name), 'utf8')) as unknown
}
