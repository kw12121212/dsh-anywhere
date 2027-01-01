import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'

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
  // 网络不通开关（setPaused）：为真时入站连接直接断开，端口仍监听、会话保留。
  private paused = false
  // 按端点的业务失败（ok:false 信封、HTTP 仍 200）：验证在线刷新失败提示与重试而连接不断开（all-platform-chat-cache-first）。
  private failingEndpoints = new Set<string>()
  // 应答闸门（all-platform-chat-cache-first e2e）：按端点 / 房间 / Bot 挂起应答直到 release，验证慢同步与切会话竞态。
  private endpointGates = new Map<string, Promise<void>>()
  // 按目标的聊天应答：验证两个会话各自的缓存/刷新与旧响应过期丢弃。
  private roomResponses = new Map<string, Record<string, unknown>>()
  private botChatResponses = new Map<string, Record<string, unknown>>()
  private chatResponse: Record<string, unknown> = { items: [], cursor: null }
  // 私聊 chat 带 cursor 翻页时的应答（null 表示沿用首屏应答）；0.4.7 的 cursor 是 {part, beforeSeq} 对象
  private chatEarlierResponse: Record<string, unknown> | null = null
  // 私聊 chat 以 cursor {part: i}（不带 beforeSeq）定位旧分段时按段号返回的应答
  private chatPartResponses = new Map<number, Record<string, unknown>>()
  private sideSeq = 0
  private readonly stalePausedIds = new Set<string>()

  get baseURL(): string {
    return `http://127.0.0.1:${this.port}/`
  }

  private customCapabilities: string[] | null = null
  private avatarItems: { id: string; name: string; mime: string; bytes: number; createdAt: number; image: string }[] = []
  private customLocalAgents: { id: string; name: string; command: string; args: string[]; route: string; available: boolean }[] = [
    { id: 'la-1', name: 'EchoCustom', command: 'echo', args: ['hello'], route: 'local-custom-la-1', available: true }
  ]
  private memoryEntries: { id: string; scope: 'own' | 'team' | 'group'; topic: string | null; text: string; pinned: boolean }[] = [
    { id: 'm1', scope: 'own', topic: null, text: 'SENTINEL_MEMORY_BODY_7c8d9e', pinned: false }
  ]
  private memoryAskFail = false
  private memoryPinNoMatchOnce = false
  // 发送失败开关（electron-office-sound-engine e2e 用）：默认 false，既有用例的 send 应答形态不变。
  private sendFail = false
  private providerModelsSaveMode: 'ok' | 'unknown' | 'refused' = 'ok'
  private schedulesList: { id: string; sessionId: string; title: string; prompt: string; paused: boolean; canPause?: boolean }[] = [
    { id: 'sc-1', sessionId: 'sess-1', title: 'Daily Digest', prompt: 'Summarize', paused: false, canPause: true }
  ]
  // schedules 应答模式（pixel-town-calendar e2e）：缺省沿用上面的内置列表（既有 pixel-settings 等用例的应答形态不变）；
  // 'tasks' 返回带完整字段的任务列表（kind / time / timeZone / weekdays / everySeconds / expression / scheduledAt / status / state / botId / roomId），
  // 'disabled' 返回 available:false，'unsupported' 返回 code 为 bot/not-found 且 message 以 Unknown endpoint 开头的失败信封。
  private schedulesMode: 'default' | 'tasks' | 'disabled' | 'unsupported' = 'default'
  private schedulesTasks: Record<string, unknown>[] = []
  // usage 应答模式（pixel-town-ledger e2e）：缺省沿用下面的内置成功应答（既有 pixel-settings 等用例的应答形态不变）；
  // 'custom' 返回 setUsage 注入的值（多 owner / 多天 rows，供账本交互日断言），'fail' 返回 ok:false 的失败信封，
  // 'not-found' 返回 code 为 bot/not-found 的失败信封，'malformed' 返回 ok:true 但 value 不是对象。
  private usageMode: 'default' | 'custom' | 'fail' | 'not-found' | 'malformed' = 'default'
  private usageValue: unknown = null
  private memoryTidy: { scope: 'own' | 'team' | 'group'; batch: string; at: number; merged: number; moved: number; retired: number; items: unknown[] } | null = null
  private browserFrameValue: { mime: string; data: string; url: string; title: string } = {
    mime: 'image/jpeg',
    data: 'U0VOVElORUxfQlJPV1NFUl9GTEFNRV9CNjQ=',
    url: 'https://sentinel-browser-url.example.test/private',
    title: 'SENTINEL_BROWSER_TITLE_9a8b'
  }

  setMemoryAskFail(fail: boolean): void {
    this.memoryAskFail = fail
  }

  setSendFail(fail: boolean): void {
    this.sendFail = fail
  }

  setMemoryPinNoMatchOnce(enable: boolean): void {
    this.memoryPinNoMatchOnce = enable
  }

  setProviderModelsSaveMode(mode: 'ok' | 'unknown' | 'refused'): void {
    this.providerModelsSaveMode = mode
  }

  setCapabilities(caps: string[] | null): void {
    this.customCapabilities = caps
  }

  /** 切换 schedules 应答模式；'tasks' 模式带完整任务列表（prompt 原样返回，供哨兵断言）。 */
  setSchedules(mode: 'tasks' | 'disabled' | 'unsupported' | 'default', tasks: Record<string, unknown>[] = []): void {
    this.schedulesMode = mode
    this.schedulesTasks = tasks
  }

  /** 切换 usage 应答模式；'custom' 模式按注入值原样应答。 */
  setUsage(mode: 'default' | 'custom' | 'fail' | 'not-found' | 'malformed', value: unknown = null): void {
    this.usageMode = mode
    this.usageValue = value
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

  /** 让指定端点固定返回 ok:false 业务失败（HTTP 仍 200、连接不断开）。fail=false 恢复正常。 */
  failEndpoint(endpoint: string, fail: boolean): void {
    if (fail) this.failingEndpoints.add(endpoint)
    else this.failingEndpoints.delete(endpoint)
  }

  /** 挂起指定端点的应答，直到返回的 release 被调用；释放后该闸门移除。 */
  holdEndpoint(endpoint: string): () => void {
    return this.holdGate(endpoint)
  }

  /** 仅挂起指定房间的 room-chat 应答（其他房间正常应答）。 */
  holdRoomChat(roomId: string): () => void {
    return this.holdGate(`room-chat:${roomId}`)
  }

  /** 仅挂起指定 Bot 的 chat 应答。 */
  holdBotChat(botId: string): () => void {
    return this.holdGate(`chat:${botId}`)
  }

  private holdGate(key: string): () => void {
    let release: () => void = () => {}
    const promise = new Promise<void>((resolve) => {
      release = resolve
    })
    this.endpointGates.set(key, promise)
    return () => {
      if (this.endpointGates.get(key) === promise) this.endpointGates.delete(key)
      release()
    }
  }

  /** 指定房间的 room-chat 应答（未设置时沿用 setChatResponse）。 */
  setRoomResponse(roomId: string, payload: Record<string, unknown>): void {
    this.roomResponses.set(roomId, payload)
  }

  /** 指定 Bot 的 chat 应答（未设置时沿用 setChatResponse）。 */
  setBotChatResponse(botId: string, payload: Record<string, unknown>): void {
    this.botChatResponses.set(botId, payload)
  }

  // apiStatus 让后续 /api/bot 与 feed 请求直接返回该 HTTP 状态（null 恢复正常）。
  apiStatus(status: number | null): void {
    this.forcedApiStatus = status
  }

  // setPaused 让服务进入 / 退出「网络不通」状态（electron-offline-first e2e 用）：期间所有入站连接直接断开
  //（页面、API、feed 一律失败，在役 feed 也断开），但端口仍监听、已签发的会话保留；setPaused(false) 后
  // 同一会话 cookie 仍有效，可用来验证「地址不可达 → 恢复后自动重连且免重新认证」。
  setPaused(paused: boolean): void {
    this.paused = paused
    if (paused) {
      for (const res of this.feeds) {
        res.destroy()
      }
      this.feeds.clear()
    }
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

  /**
   * 等后台请求静默后再返回：轮询 `apiRequests.length + requests.length`，连续 quietMs 不变即认为已落定；
   * 判定按连续未变采样计数而不是墙钟差：每拍（≤100ms）取一次计数，变化则清零，凑足 need 拍（ceil(quietMs / step)）才返回；
   * 事件循环顿挫后唤醒的那一拍只算 1 次采样，不再按墙钟提前返回（顿挫后总等待会超过 quietMs，上限仍是 timeoutMs）。
   * 超过 timeoutMs 仍不静默则抛出带当前计数的错误（不静默放行）。
   * 用途：以全局请求计数为基线的断言，取基线前先等主进程后台预取落定（src/main/pixel-sync.ts 会按团队数据预取各会话首页、
   * 页完成后追加页内图片，相邻两次启动间隔 ≥200ms，团队推送 / 重试会再发）。只观察计数，不改变任何请求的处理与记录。
   * 边界：预取失败会按退避重试（第 2 次退避 2 秒 > 默认 quietMs 1.5 秒），夹具若让预取失败，静默可能提前返回（当前夹具预取都成功、不触发）；
   * 这条边界是预取侧行为，与本函数的判定口径无关（本函数只在计数连续未变 need 拍后返回）。
   */
  async waitForApiQuiet(quietMs = 1500, timeoutMs = 30_000): Promise<void> {
    const count = (): number => this.apiRequests.length + this.requests.length
    const startedAt = Date.now()
    const step = Math.min(100, Math.max(1, quietMs))
    const need = Math.max(1, Math.ceil(quietMs / step))
    let last = count()
    let quietPolls = 0
    for (;;) {
      await new Promise<void>((resolve) => setTimeout(resolve, step))
      const now = count()
      if (now !== last) {
        last = now
        quietPolls = 0
      } else {
        quietPolls += 1
      }
      if (quietPolls >= need) return
      if (Date.now() - startedAt >= timeoutMs) {
        throw new Error(`waitForApiQuiet: 后台请求在 ${timeoutMs}ms 内未静默（apiRequests=${this.apiRequests.length} requests=${this.requests.length}）`)
      }
    }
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

  // markPausedStale：让某个 live.work.paused 项在服务端「已不存在」——对其 resume-work/cancel-work 回 bot/stale。
  markPausedStale(id: string): void {
    this.stalePausedIds.add(id)
  }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    if (this.paused) {
      req.socket.destroy()
      return
    }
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
    // 持有效会话的 POST /api/bot 先读完正文再按强制状态应答：强制失败期间请求的端点与负载仍被记录
    // （供「不自动重发」计数）；无会话或其余请求照旧直接回强制状态。
    if (this.forcedApiStatus !== null && !(valid && req.method === 'POST' && url.pathname === '/api/bot')) {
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
    const bodyDecoder = new StringDecoder('utf8')
    req.on('data', (chunk: Buffer) => {
      body += bodyDecoder.write(chunk)
    })
    req.on('end', () => {
      body += bodyDecoder.end()
      let envelope: { endpoint?: unknown; payload?: Record<string, unknown> } = {}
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
      if (this.forcedApiStatus !== null) {
        res.writeHead(this.forcedApiStatus, { 'Content-Type': 'text/plain' })
        res.end('forbidden')
        return
      }
      const respond = (): void => {
        if (res.writableEnded) return
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(this.answer(record.endpoint, envelope.payload)))
      }
      const p = envelope.payload ?? {}
      const specific =
        record.endpoint === 'room-chat'
          ? `room-chat:${String(p['roomId'] ?? '')}`
          : record.endpoint === 'chat'
            ? `chat:${String(p['botId'] ?? '')}`
            : null
      const gate =
        (specific !== null ? this.endpointGates.get(specific) : undefined) ?? this.endpointGates.get(record.endpoint ?? '')
      if (gate !== undefined) void gate.then(respond)
      else respond()
    })
  }

  private answer(endpoint: string | null, payload: Record<string, unknown> | undefined): unknown {
    if (endpoint !== null && this.failingEndpoints.has(endpoint)) {
      return { ok: false, error: { code: 'bot/unavailable', message: 'forced endpoint failure', details: {} } }
    }
    if (endpoint === 'hello') {
      const hello = fixture('hello.json') as { value: Record<string, unknown> }
      const caps = this.customCapabilities ?? hello.value['capabilities']
      return { ok: true, value: { ...hello.value, capabilities: caps, boot: FEED_BOOT, revision: this.revision } }
    }
    if (endpoint === 'update-check') {
      return fixture('update-check-047.json')
    }
    if (endpoint === 'state') {
      if (payload?.models === 'mk-2') {
        const teamRec = this.team as unknown as Record<string, unknown>
        const curModels = Array.isArray(teamRec['models']) ? (teamRec['models'] as unknown[]) : []
        const hasV4 = curModels.some((m) => (m as { ref?: string }).ref === 'deepseek/v4')
        const nextModels = hasV4 ? curModels : [...curModels, { ref: 'deepseek/v4', name: 'DeepSeek V4' }]
        this.revision += 1
        return { ok: true, value: { revision: this.revision, liveKey: `${FEED_BOOT}:1`, ...this.team, models: nextModels, ...this.liveFields } }
      }
      if ((payload?.since as unknown) === this.revision) {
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
      if (this.botChatResponses.has(botId)) {
        return { ok: true, value: this.botChatResponses.get(botId) }
      }
      return { ok: true, value: this.chatResponse }
    }
    if (endpoint === 'room-chat') {
      const roomId = (payload as { roomId?: unknown } | undefined)?.roomId
      if (typeof roomId === 'string' && this.roomResponses.has(roomId)) {
        return { ok: true, value: this.roomResponses.get(roomId) }
      }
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
      if (this.sendFail) return { ok: false, error: { code: 'bot/unavailable', message: 'Send failed (fake switch)', details: {} } }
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
    return this.answerWrite(endpoint, payload)
  }

  // answerWrite：审批与管控类写端点按真实服务的形态校验（负载键与取值出自 tech/dsbot-api 的登记，
  // 拒绝码与文案取自 ds-bot 源码）：旧形态、缺字段、指向不存在的对象一律返回错误，绝不做「什么都接受」的夹具。
  private answerWrite(endpoint: string | null, payload: Record<string, unknown> | undefined): unknown {
    const p = payload ?? {}
    const merged = { ...this.team, ...this.liveFields } as Record<string, unknown>
    const work = (merged['work'] ?? {}) as Record<string, unknown>
    const botList = (merged['bots'] ?? []) as Record<string, unknown>[]
    const roomList = (merged['rooms'] ?? []) as Record<string, unknown>[]
    const botIds = new Set(botList.map((b) => b['id']).filter((id): id is string => typeof id === 'string'))
    const roomIds = new Set(roomList.map((r) => r['id']).filter((id): id is string => typeof id === 'string'))
    const sessionIds = new Set<string>()
    for (const bot of botList) {
      if (typeof bot['sessionId'] === 'string') sessionIds.add(bot['sessionId'])
      if (Array.isArray(bot['parts'])) {
        for (const part of bot['parts']) if (typeof part === 'string') sessionIds.add(part)
      }
    }
    const onlyKeys = (allowed: readonly string[]): boolean => Object.keys(p).every((key) => allowed.includes(key))
    const str = (key: string): string | null => (typeof p[key] === 'string' && (p[key] as string).length > 0 ? (p[key] as string) : null)
    const listOf = (v: unknown): Record<string, unknown>[] =>
      Array.isArray(v) ? (v as Record<string, unknown>[]) : v && typeof v === 'object' ? (Object.values(v as Record<string, unknown>).flat() as Record<string, unknown>[]) : []
    const requestsOf = (key: string): Record<string, unknown>[] => listOf(merged[key])
    // Bot ask_user 的 state.questions{会话id→单卡}（publicCards 输出；数组形态也兼容）
    const askCardsOf = (sessionId: unknown): Record<string, unknown>[] => {
      const entry = ((merged['questions'] ?? {}) as Record<string, unknown>)[sessionId as string]
      return Array.isArray(entry) ? (entry as Record<string, unknown>[]) : entry && typeof entry === 'object' ? [entry as Record<string, unknown>] : []
    }

    switch (endpoint) {
      case 'approval-answer': {
        if (!onlyKeys(['id', 'choice']) || str('id') === null || (p['choice'] !== 'allow' && p['choice'] !== 'reject')) return invalid('Invalid approval answer')
        const known = listOf(work['approvals']).some((a) => a['id'] === p['id'])
        return known ? { ok: true, value: true } : notFound('Unknown approval request')
      }
      case 'session-question-answer':
      case 'session-question-dismiss': {
        if (!onlyKeys(['sessionId', 'requestId', 'answers'])) return invalid('Unexpected fields')
        const sessionId = p['sessionId']
        if (typeof sessionId !== 'string' || !sessionIds.has(sessionId)) return notFound('Unknown session')
        const requestId = typeof p['requestId'] === 'string' ? (p['requestId'] as string).trim() : ''
        if (requestId === '') return invalid('A question id is required')
        const group = listOf(merged['userQuestions']).find((g) => g['id'] === requestId && g['sessionId'] === sessionId)
        const open = group !== undefined && (endpoint === 'session-question-answer' || group['mode'] !== 'continued')
        if (!open) return stale('This question is no longer open')
        if (endpoint === 'session-question-dismiss') return { ok: true, value: { accepted: true } }
        // 与 ds-bot normalizeAnswers 一致：answers 须覆盖每个 question.id 各一次
        const answers = p['answers']
        if (!Array.isArray(answers)) return invalid('Answers must be a list')
        const expected = new Set(listOf(group['questions']).map((q) => q['id']))
        const seen = new Set<unknown>()
        for (const item of answers) {
          if (!item || typeof item !== 'object') return invalid('Invalid answer item')
          const id = (item as Record<string, unknown>)['id']
          if (!expected.has(id) || seen.has(id)) return invalid('Answers must match each question once')
          seen.add(id)
        }
        if (seen.size !== expected.size) return invalid('Answers must match each question once')
        return { ok: true, value: { accepted: true } }
      }
      case 'answer-question': {
        // 与 ds-bot answerQuestion / questionReply 一致：
        // sessionId 非字符串或 answer 不是对象 → Nothing to send；问题已不在或 id 不符 → bot/stale；
        // 既无有效选项（单选只取第一个、未知选项过滤）也无自由作答 → Nothing to send
        if (typeof p['sessionId'] !== 'string') return invalid('Nothing to send')
        const answer = p['answer']
        if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return invalid('Nothing to send')
        const card = askCardsOf(p['sessionId']).find((c) => c['id'] === p['questionId'])
        if (card === undefined) return stale('This question is no longer open')
        const a = answer as Record<string, unknown>
        const labels = new Set(listOf(card['options']).map((o) => o['label']))
        const picked = (Array.isArray(a['selected']) ? (a['selected'] as unknown[]) : []).filter((l) => typeof l === 'string' && labels.has(l))
        const selected = card['multiSelect'] === true ? [...new Set(picked)] : picked.slice(0, 1)
        const custom = typeof a['custom'] === 'string' ? (a['custom'] as string).trim() : ''
        if (selected.length === 0 && custom === '') return invalid('Nothing to send')
        return { ok: true, value: true }
      }
      case 'dismiss-question': {
        // 与 ds-bot 一致：有卡就关掉，没有卡也回 true
        return { ok: true, value: true }
      }
      case 'secret-set':
      case 'secret-allow':
      case 'secret-cancel': {
        const allowed = endpoint === 'secret-set' ? ['requestId', 'value'] : ['requestId']
        if (!onlyKeys(allowed) || str('requestId') === null) return invalid('Invalid request')
        const request = requestsOf('secretRequests').find((r) => r['id'] === p['requestId'])
        if (request === undefined) return refused('Unknown secret request')
        if (endpoint === 'secret-set') {
          if (typeof p['value'] !== 'string') return invalid('A value is required')
          if (request['delivery'] === 'file' && ((p['value'] as string).length > 16384 || (p['value'] as string).trim().length < 4)) return refused('Invalid file value')
        }
        return { ok: true, value: { secrets: [], secretStore: { mode: 'plaintext', locked: false, source: 'user' } } }
      }
      case 'connector-request-cancel': {
        if (!onlyKeys(['requestId']) || str('requestId') === null) return invalid('Invalid request')
        return requestsOf('connectorRequests').some((r) => r['id'] === p['requestId']) ? { ok: true, value: true } : refused('Unknown connector request')
      }
      case 'learning-answer': {
        if (!onlyKeys(['id', 'approve']) || str('id') === null || typeof p['approve'] !== 'boolean') return invalid('Invalid request')
        return requestsOf('learning').some((r) => r['id'] === p['id']) ? { ok: true, value: true } : refused('Unknown learning proposal')
      }
      case 'mail-send-answer': {
        if (!onlyKeys(['requestId', 'choice']) || str('requestId') === null || (p['choice'] !== 'send' && p['choice'] !== 'cancel')) return invalid('Invalid request')
        return requestsOf('mailRequests').some((r) => r['id'] === p['requestId']) ? { ok: true, value: true } : refused('Unknown mail request')
      }
      case 'stop-member-work': {
        if (!onlyKeys(['roomId', 'botId']) || str('botId') === null) return invalid('Invalid request')
        if (!botIds.has(p['botId'] as string)) return notFound('Unknown Bot')
        const roomId = p['roomId']
        if (roomId !== undefined && roomId !== '' && !roomIds.has(roomId as string)) return notFound('Unknown room')
        return { ok: true, value: true }
      }
      case 'stop-room-work': {
        if (!onlyKeys(['roomId']) || !roomIds.has(p['roomId'] as string)) return notFound('Unknown room')
        return { ok: true, value: true }
      }
      case 'resume-work':
      case 'cancel-work': {
        const allowed = endpoint === 'cancel-work' ? ['id', 'reason'] : ['id']
        if (!onlyKeys(allowed) || str('id') === null) return invalid('Invalid request')
        const open = listOf(work['paused']).some((pw) => pw['id'] === p['id']) && !this.stalePausedIds.has(p['id'] as string)
        if (!open) return stale(endpoint === 'resume-work' ? 'That paused work is no longer open' : 'That work is no longer open')
        return { ok: true, value: true }
      }
      case 'resume-room-pause': {
        if (!onlyKeys(['roomId'])) return invalid('Invalid request')
        const paused = roomList.some((r) => r['id'] === p['roomId'] && r['idlePaused'] !== undefined && r['idlePaused'] !== null)
        return paused ? { ok: true, value: true } : stale('That group is not paused')
      }
      case 'computer-app-answer': {
        // 请求不存在时真实服务回 value:false（已实测）
        if (!onlyKeys(['id', 'answer']) || (p['answer'] !== 'deny' && p['answer'] !== 'once' && p['answer'] !== 'always')) return invalid('Invalid request')
        const computer = (merged['computerLive'] ?? {}) as Record<string, unknown>
        return { ok: true, value: listOf(computer['asks']).some((a) => a['id'] === p['id']) }
      }
      case 'computer-stop': {
        if (!onlyKeys(['botId']) || !botIds.has(p['botId'] as string)) return notFound('Unknown Bot')
        return { ok: true, value: true }
      }
      case 'resume': {
        if (!onlyKeys(['botId']) || !botIds.has(p['botId'] as string)) return notFound('Unknown Bot')
        return { ok: true, value: true }
      }
      case 'new-part': {
        if (!onlyKeys(['botId', 'sessionId']) || !botIds.has(p['botId'] as string)) return notFound('Unknown Bot')
        const bot = botList.find((b) => b['id'] === p['botId']) as Record<string, unknown>
        const failures = (bot['failures'] ?? {}) as Record<string, Record<string, unknown>>
        const failure = failures[p['sessionId'] as string]
        if (failure === undefined) return refused('This conversation does not need an overflow recovery switch')
        return { ok: true, value: { sessionId: `${p['botId'] as string}-part-2` } }
      }
      case 'recover-session': {
        if (!onlyKeys(['botId']) || !botIds.has(p['botId'] as string)) return notFound('Unknown Bot')
        const bot = botList.find((b) => b['id'] === p['botId']) as Record<string, unknown>
        return typeof bot['sessionMissing'] === 'string'
          ? { ok: true, value: { sessionId: `${p['botId'] as string}-recovered`, recovered: true } }
          : { ok: true, value: { sessionId: bot['sessionId'], recovered: false } }
      }
      case 'presets':
        return { ok: true, value: { presets: [{ id: 'preset-default', name: 'Default Preset' }] } }
      case 'models':
        return { ok: true, value: { modelsKey: 'mk-2' } }
      case 'efforts':
        return { ok: true, value: { efforts: [{ id: 'low', name: 'Low' }, { id: 'high', name: 'High' }], defaultEffort: 'low' } }
      case 'create-bot':
        return { ok: true, value: { id: 'bot-created', name: p['name'] } }
      case 'update-bot':
        return { ok: true, value: { id: p['id'], ...p } }
      case 'duplicate-bot':
        return { ok: true, value: { id: `${String(p['id'])}-copy`, name: 'Copy' } }
      case 'delete-bot':
      case 'private-release':
      case 'set-main':
      case 'delete-room':
        return { ok: true, value: { revision: this.revision, ...this.team } }
      case 'set-flags':
        return { ok: true, value: { id: p['id'], pinned: p['pinned'], hidden: p['hidden'] } }
      case 'create-room':
        return { ok: true, value: { id: 'room-created', name: p['name'] ?? 'New Room', members: p['members'] } }
      case 'update-room':
        return { ok: true, value: { room: { id: p['id'], ...p }, changes: [] } }
      case 'avatar':
        return { ok: true, value: { ...p, ref: 'ref-1', image: this.avatarItems[0]?.image ?? null } }
      case 'avatar-library':
        return { ok: true, value: { items: this.avatarItems, total: this.avatarItems.length, next: this.avatarItems.length } }
      case 'avatar-import': {
        const items = Array.isArray(p['items']) ? (p['items'] as { name: string; image: string }[]) : []
        const imported = items.map((it, idx) => {
          const rec = { id: `av-${Date.now()}-${idx}`, name: it.name, mime: 'image/png', bytes: it.image.length, createdAt: Date.now(), image: it.image }
          this.avatarItems = [rec, ...this.avatarItems]
          return rec
        })
        return { ok: true, value: { imported, duplicates: [], failed: [] } }
      }
      case 'avatar-delete': {
        this.avatarItems = this.avatarItems.filter((a) => a.id !== p['id'])
        return { ok: true, value: true }
      }
      case 'folders':
        return { ok: true, value: { team: '/tmp', picker: 'browse', folders: [{ path: '/tmp', title: 'tmp' }] } }
      case 'folder-list': {
        const cur = typeof p['path'] === 'string' && p['path'] ? p['path'] : '/tmp'
        return {
          ok: true,
          value: {
            path: cur,
            parent: cur === '/tmp' ? '/' : '/tmp',
            home: '/tmp',
            crumbs: [{ name: 'tmp', path: '/tmp', hidden: false }],
            entries: [
              { name: 'work-dir', path: `${cur}/work-dir`, hidden: false },
              { name: '.secret-dir', path: `${cur}/.secret-dir`, hidden: true }
            ],
            truncated: false
          }
        }
      }
      case 'folder-mkdir':
        return { ok: true, value: { path: `${String(p['path'])}/${String(p['name'])}`, name: p['name'] } }
      case 'add-agent':
        return { ok: true, value: { id: 'ag-new', name: 'DSH Agent', sessions: [{ id: 'ag-s1' }] } }
      case 'agent-chat':
        return { ok: true, value: { items: [{ id: 'ag-m1', text: 'Agent ready' }] } }
      case 'agent-session':
      case 'agent-archive':
      case 'agent-rename':
      case 'agent-adopt':
      case 'remove-agent':
      case 'stop-agent':
        return { ok: true, value: { ok: true } }
      case 'local-agents':
      case 'local-agent-refresh':
        return {
          ok: true,
          value: {
            available: true,
            detected: [{ route: 'local-claude@work', name: 'Claude CLI', version: '1.2.3', signedIn: true }],
            custom: this.customLocalAgents
          }
        }
      case 'local-agent-models':
        return { ok: true, value: [{ id: 'claude-3-7', name: 'Claude 3.7' }] }
      case 'local-agent-add': {
        const rec = {
          id: `la-${Date.now()}`,
          name: String(p['name']),
          command: String(p['command']),
          args: Array.isArray(p['args']) ? (p['args'] as string[]) : [],
          route: `local-custom-${Date.now()}`,
          available: true
        }
        this.customLocalAgents = [...this.customLocalAgents, rec]
        return { ok: true, value: rec }
      }
      case 'local-agent-update': {
        this.customLocalAgents = this.customLocalAgents.map((c) =>
          c.id === p['id'] ? { ...c, name: String(p['name']), command: String(p['command']), args: (p['args'] as string[]) ?? [] } : c
        )
        return { ok: true, value: { id: p['id'] } }
      }
      case 'local-agent-remove': {
        this.customLocalAgents = this.customLocalAgents.filter((c) => c.id !== p['id'])
        return { ok: true, value: true }
      }
      case 'memory-view':
        return {
          ok: true,
          value: { entries: this.memoryEntries, places: [{ key: 'group:room-1', kind: 'group', name: 'Ops Room' }], tidy: this.memoryTidy }
        }
      case 'memory-history':
        return {
          ok: true,
          value: {
            rows: [{ id: 'h-1', time: Date.now(), op: 'forget', scope: 'own', text: 'Deleted note', by: 'user', restored: false }],
            more: null
          }
        }
      case 'memory-add': {
        const entry = {
          id: `m-${Date.now()}`,
          scope: (p['scope'] === 'team' || p['scope'] === 'group' ? p['scope'] : 'own') as 'own' | 'team' | 'group',
          topic: typeof p['topic'] === 'string' ? p['topic'] : null,
          text: String(p['text'] ?? ''),
          pinned: false
        }
        this.memoryEntries = [...this.memoryEntries, entry]
        return {
          ok: true,
          value: { entries: this.memoryEntries, places: [{ key: 'group:room-1', kind: 'group', name: 'Ops Room' }], tidy: this.memoryTidy }
        }
      }
      case 'memory-edit': {
        this.memoryEntries = this.memoryEntries.map((e) => (e.text === p['text'] ? { ...e, text: String(p['next'] ?? e.text) } : e))
        return {
          ok: true,
          value: { entries: this.memoryEntries, places: [{ key: 'group:room-1', kind: 'group', name: 'Ops Room' }], tidy: this.memoryTidy }
        }
      }
      case 'memory-pin': {
        if (this.memoryPinNoMatchOnce) {
          this.memoryPinNoMatchOnce = false
          return { ok: false, error: { code: 'bot/refused', message: 'NO_MATCH', details: {} } }
        }
        this.memoryEntries = this.memoryEntries.map((e) => (e.text === p['text'] ? { ...e, pinned: Boolean(p['pin']) } : e))
        return {
          ok: true,
          value: { entries: this.memoryEntries, places: [{ key: 'group:room-1', kind: 'group', name: 'Ops Room' }], tidy: this.memoryTidy }
        }
      }
      case 'memory-move':
      case 'memory-layer':
      case 'memory-restore':
      case 'memory-tidy-undo':
        return {
          ok: true,
          value: { entries: this.memoryEntries, places: [{ key: 'group:room-1', kind: 'group', name: 'Ops Room' }], tidy: null }
        }
      case 'memory-forget': {
        this.memoryEntries = this.memoryEntries.filter((e) => e.text !== p['text'])
        return {
          ok: true,
          value: { entries: this.memoryEntries, places: [{ key: 'group:room-1', kind: 'group', name: 'Ops Room' }], tidy: this.memoryTidy }
        }
      }
      case 'memory-ask': {
        if (this.memoryAskFail) return { ok: false, error: { code: 'bot/unavailable', message: 'Model timeout', details: {} } }
        const added = { id: 'm-ask', scope: 'own' as const, topic: null, text: 'Ask updated entry', pinned: false }
        this.memoryEntries = [...this.memoryEntries, added]
        return {
          ok: true,
          value: {
            reply: 'Memory reply from model',
            changes: [{ op: 'add', scope: 'own', text: added.text, ok: true }],
            view: {
              entries: this.memoryEntries,
              places: [{ key: 'group:room-1', kind: 'group', name: 'Ops Room' }],
              tidy: this.memoryTidy
            }
          }
        }
      }
      case 'browser-frame':
        return { ok: true, value: this.browserFrameValue }
      case 'browser-takeover':
      case 'browser-give-back':
      case 'browser-stop':
        return { ok: true, value: { ok: true } }
      case 'providers':
        return { ok: true, value: { providers: [{ id: 'deepseek', name: 'DeepSeek', hasKey: true }], revision: 2 } }
      case 'provider-models':
        return { ok: true, value: { models: [{ id: 'deepseek-chat', name: 'DeepSeek Chat' }] } }
      case 'provider-models-save':
        if (this.providerModelsSaveMode === 'unknown') {
          return { ok: false, error: { code: 'bot/not-found', message: 'Unknown endpoint', details: {} } }
        }
        if (this.providerModelsSaveMode === 'refused') {
          return { ok: false, error: { code: 'bot/refused', message: 'Denied', details: {} } }
        }
        return { ok: true, value: { ok: true } }
      case 'provider-key': {
        if (typeof p['provider'] !== 'string' || p['provider'] === '') return invalid('provider required')
        if (p['value'] !== null && (typeof p['value'] !== 'string' || p['value'].trim() === '')) return invalid('value must be non-empty string or null')
        return { ok: true, value: { ok: true } }
      }
      case 'im-add': {
        if (typeof p['platform'] !== 'string' || typeof p['fields'] !== 'object' || p['fields'] === null) return invalid('invalid im-add')
        const f = p['fields'] as Record<string, unknown>
        if (p['platform'] === 'feishu' && (typeof f['appId'] !== 'string' || typeof f['appSecret'] !== 'string')) {
          return invalid('feishu requires appId and appSecret')
        }
        return { ok: true, value: { ok: true } }
      }
      case 'provider-add':
      case 'provider-save':
      case 'provider-remove':
      case 'capability-save':
      case 'capability-delete':
      case 'capability-approve':
      case 'bot-capability':
      case 'im-remove':
      case 'secret-set':
      case 'secret-delete':
      case 'connector-connect':
      case 'connector-remove':
      case 'connector-import-scan':
      case 'mail-account-add':
      case 'set-prefs':
      case 'section-save':
      case 'section-delete':
      case 'update-install':
      case 'diagnostics':
      case 'diagnostics-clear':
        return { ok: true, value: { ok: true } }
      case 'schedules':
        if (this.schedulesMode === 'disabled') return { ok: true, value: { available: false, tasks: [] } }
        if (this.schedulesMode === 'unsupported') return { ok: false, error: { code: 'bot/not-found', message: 'Unknown endpoint: schedules', details: {} } }
        if (this.schedulesMode === 'tasks') return { ok: true, value: { available: true, canPause: true, tasks: this.schedulesTasks } }
        return { ok: true, value: { tasks: this.schedulesList, schedules: this.schedulesList } }
      case 'schedule-create': {
        const w = p['when'] as Record<string, unknown> | undefined
        if (!w || typeof w !== 'object') return invalid('when required')
        const kind = w['kind']
        if (kind === 'daily' && (typeof w['time'] !== 'string' || typeof w['timeZone'] !== 'string')) return invalid('daily requires time and timeZone')
        if (kind === 'weekly' && (typeof w['time'] !== 'string' || typeof w['timeZone'] !== 'string' || !Array.isArray(w['weekdays']))) {
          return invalid('weekly requires time, timeZone, weekdays')
        }
        if (kind === 'at' && typeof w['at'] !== 'string') return invalid('at requires at')
        if (kind === 'every' && typeof w['minutes'] !== 'number') return invalid('every requires minutes')
        const item = { id: `sc-${Date.now()}`, sessionId: 'sess-1', title: String(p['title'] ?? ''), prompt: String(p['prompt'] ?? ''), active: true, paused: false }
        this.schedulesList = [...this.schedulesList, item]
        return { ok: true, value: item }
      }
      case 'schedule-pause':
        if (typeof p['sessionId'] !== 'string' || typeof p['id'] !== 'string' || typeof p['active'] !== 'boolean') {
          return invalid('schedule-pause requires sessionId, id, active')
        }
        this.schedulesList = this.schedulesList.map((s) => (s.id === p['id'] ? { ...s, paused: !p['active'] } : s))
        return { ok: true, value: { ok: true } }
      case 'schedule-delete':
        if (typeof p['sessionId'] !== 'string' || typeof p['id'] !== 'string') {
          return invalid('schedule-delete requires sessionId and id')
        }
        this.schedulesList = this.schedulesList.filter((s) => s.id !== p['id'])
        return { ok: true, value: { ok: true } }
      case 'usage':
        if (this.usageMode === 'custom') return { ok: true, value: this.usageValue }
        if (this.usageMode === 'fail') return refused('usage unavailable')
        if (this.usageMode === 'not-found') return notFound('Unknown endpoint usage')
        if (this.usageMode === 'malformed') return { ok: true, value: 'not-an-object' }
        return {
          ok: true,
          value: {
            owners: [{ key: 'bot-1', kind: 'bot', id: 'bot-1', name: 'Alice' }],
            models: [
              {
                key: 'deepseek/chat',
                provider: 'deepseek',
                model: 'chat',
                name: 'DeepSeek Chat',
                providerName: 'DeepSeek'
              }
            ],
            kinds: ['chat'],
            rows: [['2026-11-24 16', 0, 0, 0, 200, 100, 20, 80, 4]],
            now: '2026-11-25 13',
            scanning: false
          }
        }
      case 'update-check':
        return { ok: true, value: { current: '0.4.7', latest: '0.4.8', available: true } }
      default:
        return { ok: false, error: { code: 'bot/not-found', message: `Unknown endpoint ${endpoint ?? ''}`, details: {} } }
    }
  }
}

const invalid = (message: string): unknown => ({ ok: false, error: { code: 'bot/invalid', message, details: {} } })
const notFound = (message: string): unknown => ({ ok: false, error: { code: 'bot/not-found', message, details: {} } })
const refused = (message: string): unknown => ({ ok: false, error: { code: 'bot/refused', message, details: {} } })
const stale = (message: string): unknown => ({ ok: false, error: { code: 'bot/stale', message, details: {} } })

function fixture(name: string): unknown {
  return JSON.parse(readFileSync(join(DSBOT_FIXTURES, name), 'utf8')) as unknown
}
