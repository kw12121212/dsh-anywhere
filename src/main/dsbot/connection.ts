// 像素办公室的 DS-Bot 连接控制器：hello → update-check → state 全量 → feed 订阅，
// feed 的 revision/live 事件触发单飞的 since 增量；续传、轮换与退避按 tech/dsbot-api 的
// feed-rotation-resume-043。传输（Electron net 与会话分区）由调用方注入，本模块不依赖 Electron。
import type { ApiResult, FailureReason } from './api'
import { HELLO_PAYLOAD, LEGACY_CAPABILITIES, capabilitiesFrom, shouldReread, versionHint, versionsFrom } from './hello'
import type { Capabilities, CapabilityMode, RemoteVersions } from './hello'
import { SseParser, backoffMs, isRotation, sendableEventId } from './sse'
import type { SseFrame } from './sse'
import { applyState, statePayload, teamCounts } from './state'
import type { TeamCounts, TeamState } from './state'
import type { HomeProblem } from '../home/types'
import { hostId } from '../host-id'

export type ConnectionStatus =
  | 'unconfigured' // 尚未保存 harness 地址
  | 'connecting' // 握手与首次同步中
  | 'online' // feed 在役且 state 已同步
  | 'reconnecting' // 断线或不可达，按指数退避重试
  | 'auth-expired' // 401：需要重新认证
  | 'forbidden-host' // 403：Host 或 Origin 被拒

export interface ConnectionSnapshot {
  status: ConnectionStatus
  capabilityMode: CapabilityMode
  /** 已握手能力列表（只读副本），供渲染层读取，避免经 IPC 重复调用 hello。 */
  capabilities?: readonly string[]
  versionHint: RemoteVersions | null
  counts: TeamCounts
  revision: number | string | null
  lastEventAt: number | null
  /** 已保存的配置文件损坏或非法时为 true（仅 status === 'unconfigured' 时有意义）。 */
  configInvalid?: boolean
  /** 当前 harness 主机的不透明标识（hostKey 的 SHA-256 小写十六进制，pixel-town-ledger）；未配置或 base 非法时不含。不含 URL / 端口明文、cookie 或令牌。 */
  hostId?: string
  /** 绑定了家里电脑、且需要用户处理的问题（仅在 status === 'auth-expired' 时有意义）。 */
  homeProblem?: HomeProblem
}

export interface FeedCallbacks {
  // 响应头到达：ok 为流已建立，否则为分类后的失败。
  onResponse(result: { ok: true } | { ok: false; reason: FailureReason }): void
  onChunk(text: string): void
  // 连接结束：clean 为服务端正常关流，false 为读异常或网络错误。
  onEnd(clean: boolean): void
}

export interface FeedHandle {
  abort(): void
}

// Prepared：problem 需要用户处理，停止自动重连；retry 按断线重试。
export type Prepared = { kind: 'ready' } | { kind: 'problem'; problem: HomeProblem } | { kind: 'retry' }

export interface ConnectionDeps {
  // loadBase 返回已保存的干净 harness 地址；未配置或配置无效为 null。
  loadBase(): string | null
  // 可选：当 loadBase 返回 null 时区分「缺失」与「配置无效」。
  isConfigInvalid?(): boolean
  // 可选：绑定了家里电脑时，每次握手与重连之前的检查；没有绑定时返回 null，流程与以前一样。
  prepare?(): Promise<Prepared> | null
  post(base: string, endpoint: string, payload: unknown, timeoutMs?: number): Promise<ApiResult>
  // confirmed：刚检查过没有问题，这时的 403 是 dsh 自己的拒绝。
  openFeed(base: string, lastEventId: string | null, callbacks: FeedCallbacks, confirmed: boolean): FeedHandle
  // exchangeToken 以带 token 的原始地址换取会话 cookie；只返回分类结果，不回显地址。
  exchangeToken(raw: string): Promise<{ ok: true } | { ok: false; reason: FailureReason }>
  emit(snapshot: ConnectionSnapshot): void
  // onError：连接进入错误态（auth-expired / forbidden-host / reconnecting）时回调真实 FailureReason，供诊断上报去重记录。
  onError?(reason: FailureReason): void
  // onTeam：已合并的团队数据变化时推送（只读、单向；payload 由调用方按白名单构造）。
  onTeam?(state: TeamState): void
  // onNotice：feed 的 notice 事件帧（应用内提醒的数据来源之一）；payload 由调用方按字段白名单构造。
  onNotice?(notice: Record<string, unknown>): void
  now?(): number
}

// memory-ask 同步等模型作答（单次 120 秒上限、失败重试并换模型），按端点设 300_000ms 长读超时。
export const MEMORY_ASK_TIMEOUT_MS = 300_000

const FATAL: ReadonlySet<FailureReason> = new Set(['auth-expired', 'forbidden-host'])

export class DsbotConnection {
  private generation = 0
  private feedGeneration = 0
  private disposed = false
  private base: string | null = null
  private status: ConnectionStatus = 'connecting'
  private caps: Capabilities = LEGACY_CAPABILITIES
  private versions: RemoteVersions | null = null
  private state: TeamState | null = null
  private modelsKey: string | null = null
  private lastEventAt: number | null = null
  private configInvalid = false
  private resumeId: string | null = null
  private homeProblem: HomeProblem | null = null
  // 本代次里正在进行的检查；换代时作废，旧代的结果不影响新代。
  private rechecking: Promise<Prepared> | null = null
  private attempt = 0
  private feed: FeedHandle | null = null
  // 每个控制器至多一条在役 feed 与一个重连定时器、一个 state 重试定时器：开新流先中止旧流，
  // 排新的重试先清旧定时器，halt/dispose 一并清除。
  private timer: ReturnType<typeof setTimeout> | null = null
  private stateTimer: ReturnType<typeof setTimeout> | null = null
  private stateAttempt = 0
  private stateInFlight = false
  private statePending = false

  constructor(private readonly deps: ConnectionDeps) {}

  // initialSnapshot：控制器尚未创建时页面拿到的快照。
  static initialSnapshot(): ConnectionSnapshot {
    return {
      status: 'connecting',
      capabilityMode: 'legacy',
      versionHint: null,
      counts: teamCounts(null),
      revision: null,
      lastEventAt: null
    }
  }

  // call 代页面发一次白名单内的 DS-Bot 调用（白名单校验在 IPC 层完成）；未配置地址时按网络失败。
  // memory-ask 按端点使用 300_000ms 读超时，其余端点保持默认 POST_TIMEOUT_MS。
  call(endpoint: string, payload: unknown): Promise<ApiResult> {
    const base = this.deps.loadBase()
    if (base === null || this.disposed) {
      return Promise.resolve({ ok: false, reason: 'network' })
    }
    return endpoint === 'memory-ask'
      ? this.deps.post(base, endpoint, payload, MEMORY_ASK_TIMEOUT_MS)
      : this.deps.post(base, endpoint, payload)
  }

  // recheck：使用中的请求被家里拒绝时立即检查一次，同时被拒绝的共用一次。返回 true 表示没有问题，可以重发；
  // 需要用户处理就停下并说明原因；没有连上时返回 false，由原有的重试继续。没有绑定或已经停下时什么都不做。
  recheck(): Promise<boolean> {
    if (this.disposed || this.status === 'auth-expired') {
      return Promise.resolve(false)
    }
    const gen = this.generation
    if (this.rechecking === null) {
      const preparing = this.deps.prepare?.() ?? null
      if (preparing === null) {
        return Promise.resolve(false)
      }
      const shared = preparing.catch((): Prepared => ({ kind: 'retry' }))
      this.rechecking = shared
      void shared.then(() => {
        if (this.rechecking === shared) {
          this.rechecking = null
        }
      })
    }
    return this.rechecking.then((prepared) => this.settle(gen, prepared))
  }

  snapshot(): ConnectionSnapshot {
    const hid = hostId(this.base)
    return {
      status: this.status,
      capabilityMode: this.caps.mode,
      capabilities: [...this.caps.names],
      versionHint: this.status === 'online' || this.status === 'reconnecting' ? versionHint(this.versions, this.caps) : null,
      counts: teamCounts(this.state),
      revision: typeof this.state?.['revision'] === 'number' || typeof this.state?.['revision'] === 'string' ? this.state['revision'] : null,
      lastEventAt: this.lastEventAt,
      ...(hid !== null ? { hostId: hid } : {}),
      ...(this.status === 'auth-expired' && this.homeProblem !== null ? { homeProblem: this.homeProblem } : {}),
      ...(this.status === 'unconfigured' && this.configInvalid ? { configInvalid: true } : {})
    }
  }

  // adoptURL：初始化或设置保存的原始地址（可能带 token）。带 token 时先换取会话，再开始新连接周期。
  async adoptURL(raw: string, hasToken: boolean): Promise<void> {
    if (this.disposed) {
      return
    }
    if (hasToken) {
      const gen = this.halt()
      this.setStatus('connecting')
      const exchanged = await this.deps.exchangeToken(raw)
      if (gen !== this.generation) {
        return
      }
      if (!exchanged.ok && FATAL.has(exchanged.reason)) {
        this.fail(exchanged.reason)
        return
      }
    }
    await this.start()
  }

  // start 开始新连接周期：作废旧的异步结果与 feed，清空续传游标与同步锚点后重新握手；
  // 用户发起（启动、重试、保存地址）时退避归零，退避到点的内部重试保留退避计数。
  async start(resetBackoff = true): Promise<void> {
    if (this.disposed) {
      return
    }
    if (resetBackoff) {
      this.attempt = 0
    }
    const gen = this.halt()
    this.resumeId = null
    this.state = null
    this.base = this.deps.loadBase()
    if (this.base === null) {
      this.configInvalid = Boolean(this.deps.isConfigInvalid?.())
      this.setStatus('unconfigured')
      return
    }
    this.configInvalid = false
    this.setStatus(this.status === 'reconnecting' ? 'reconnecting' : 'connecting')
    this.homeProblem = null
    const preparing = this.deps.prepare?.() ?? null
    if (preparing !== null) {
      const prepared = await preparing
      if (gen !== this.generation) {
        return
      }
      if (prepared.kind === 'problem') {
        this.homeProblem = prepared.problem
        this.fail('auth-expired')
        return
      }
      if (prepared.kind === 'retry') {
        this.retryLater(gen)
        return
      }
      // 检查时可能刚取得新的地址
      this.base = this.deps.loadBase() ?? this.base
    }
    const base = this.base
    const hello = await this.deps.post(base, 'hello', HELLO_PAYLOAD)
    if (gen !== this.generation) {
      return
    }
    if (!hello.ok && FATAL.has(hello.reason)) {
      this.fail(hello.reason)
      return
    }
    if (!hello.ok && hello.reason !== 'unsupported') {
      this.retryLater(gen, hello.reason)
      return
    }
    this.caps = capabilitiesFrom(hello)
    await this.readVersions(gen, base)
    if (gen !== this.generation) {
      return
    }
    const ok = await this.fetchState(gen)
    if (gen !== this.generation || !ok) {
      return
    }
    this.connectFeed(gen)
  }

  dispose(): void {
    this.disposed = true
    this.halt()
  }

  // halt 递增代次并停止 feed 与定时器，返回新代次。
  private halt(): number {
    this.generation += 1
    this.feedGeneration += 1
    this.feed?.abort()
    this.feed = null
    this.clearTimers()
    this.stateInFlight = false
    this.statePending = false
    this.rechecking = null
    return this.generation
  }

  private clearTimers(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer)
      this.timer = null
    }
    if (this.stateTimer !== null) {
      clearTimeout(this.stateTimer)
      this.stateTimer = null
    }
  }

  private async readVersions(gen: number, base: string): Promise<void> {
    const result = await this.deps.post(base, 'update-check', {})
    if (gen === this.generation) {
      this.versions = versionsFrom(result)
    }
  }

  // fetchState 发起一次 state 请求并合并；返回 false 表示本代次已转入失败或重试。
  // incremental 为 feed 在役时的增量补齐：非致命失败只按退避重试 state，不拆 feed、不改连接状态。
  private async fetchState(gen: number, incremental = false): Promise<boolean> {
    const base = this.base
    if (base === null) {
      return false
    }
    const result = await this.deps.post(base, 'state', statePayload(this.state, this.modelsKey))
    if (gen !== this.generation) {
      return false
    }
    if (!result.ok) {
      if (FATAL.has(result.reason)) {
        this.fail(result.reason)
      } else if (incremental) {
        this.retryStateLater(gen)
      } else {
        this.retryLater(gen, result.reason)
      }
      return false
    }
    this.stateAttempt = 0
    if (typeof result.value === 'object' && result.value !== null) {
      const mk = (result.value as Record<string, unknown>)['modelsKey']
      if (typeof mk === 'string' && mk !== '') {
        this.modelsKey = mk
      }
    }
    const applied = applyState(this.state, result.value)
    if (applied !== null) {
      this.state = applied.state
      if (applied.changed) {
        this.emit()
        this.emitTeam()
      }
    }
    return true
  }

  // requestState：单飞；进行中再次请求只记一次待办，完成后补一次。
  private requestState(gen: number): void {
    if (this.stateInFlight) {
      this.statePending = true
      return
    }
    this.stateInFlight = true
    void this.fetchState(gen, true).then(() => {
      if (gen !== this.generation) {
        return
      }
      this.stateInFlight = false
      if (this.statePending) {
        this.statePending = false
        this.requestState(gen)
      }
    })
  }

  private retryStateLater(gen: number): void {
    if (this.stateTimer !== null) {
      clearTimeout(this.stateTimer)
    }
    const delay = backoffMs(this.stateAttempt)
    this.stateAttempt += 1
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null
      if (gen === this.generation) {
        this.requestState(gen)
      }
    }, delay)
  }

  private connectFeed(gen: number, confirmed = false): void {
    const base = this.base
    if (base === null || gen !== this.generation) {
      return
    }
    this.feed?.abort()
    this.feed = null
    const feedGen = ++this.feedGeneration
    const parser = new SseParser()
    const openedAt = this.now()
    let receivedFrame = false
    const live = (): boolean => feedGen === this.feedGeneration && gen === this.generation
    this.feed = this.deps.openFeed(base, sendableEventId(this.resumeId), {
      onResponse: (result) => {
        if (!live() || result.ok) {
          return
        }
        this.feed = null
        if (FATAL.has(result.reason)) {
          this.fail(result.reason)
        } else {
          this.retryLater(gen, result.reason)
        }
      },
      onChunk: (text) => {
        if (!live()) {
          return
        }
        for (const frame of parser.feed(text)) {
          if (!live()) {
            return
          }
          if (!receivedFrame) {
            receivedFrame = true
            this.attempt = 0
          }
          this.handleFrame(gen, frame)
          // 帧事件处理之后才推进续传游标；取解析器的最近事件 id（空 id 行按 SSE 规范清空）。
          this.resumeId = parser.lastEventId
        }
      },
      onEnd: (clean) => {
        if (!live()) {
          return
        }
        this.feed = null
        if (isRotation(parser.rotated, parser.lastEventId, clean, this.now() - openedAt)) {
          this.connectFeed(gen)
          return
        }
        this.retryLater(gen)
      }
    }, confirmed)
  }

  private handleFrame(gen: number, frame: SseFrame): void {
    this.lastEventAt = this.now()
    const data = parseObject(frame.data)
    if (frame.event === 'hello') {
      const boot = typeof data?.['boot'] === 'string' ? data['boot'] : null
      if (shouldReread(this.caps, boot) && this.base !== null) {
        void this.reread(gen, this.base)
      }
      if (this.status !== 'online') {
        this.setStatus('online')
      }
      if (revisionOf(data) !== this.currentRevision()) {
        this.requestState(gen)
      }
    } else if (frame.event === 'revision') {
      const remote = revisionOf(data)
      if (remote === null || remote !== this.currentRevision()) {
        this.requestState(gen)
      }
    } else if (frame.event === 'live') {
      this.requestState(gen)
    } else if (frame.event === 'notice' && data !== null) {
      // 应用内提醒：主进程直接转出单条（字段白名单在 payload 构造处），页面不接触 feed
      this.deps.onNotice?.(data)
    }
    this.emit()
  }

  // team：已合并团队数据的只读访问（渲染页订阅面的唯一数据来源）。
  team(): TeamState | null {
    return this.state
  }

  // refresh：静默补一次 state（单飞）。供白名单调用收到 bot/stale 等已变化信号后使用：
  // 不拆 feed、不改连接状态，失败只按既有退避重试（paused-work-043）。
  refresh(): void {
    if (this.disposed || this.base === null) return
    this.requestState(this.generation)
  }

  // refreshModels：记录 models {} 返回的 modelsKey 并静默补一次带 models 的 state，刷新模型目录。
  refreshModels(modelsKey: string | null): void {
    if (typeof modelsKey === 'string' && modelsKey !== '') {
      this.modelsKey = modelsKey
    }
    this.refresh()
  }

  // base：当前连接所用的干净 harness 地址（不含 token）；未配置为 null。只读访问，
  // 供未读存储按主机隔离取键——页面拿不到该地址，主机键只在主进程内使用。
  baseUrl(): string | null {
    return this.base
  }

  private emitTeam(): void {
    if (!this.disposed && this.state !== null) {
      this.deps.onTeam?.(this.state)
    }
  }

  private async reread(gen: number, base: string): Promise<void> {
    const hello = await this.deps.post(base, 'hello', HELLO_PAYLOAD)
    if (gen !== this.generation) {
      return
    }
    this.caps = capabilitiesFrom(hello)
    await this.readVersions(gen, base)
    if (gen === this.generation) {
      this.emit()
    }
  }

  private currentRevision(): number | string | null {
    return revisionOf(this.state)
  }

  private retryLater(gen: number, reason: FailureReason = 'network'): void {
    if (gen !== this.generation) {
      return
    }
    // 作废当前 feed 的回调（同一连接迟到的结束不得再排重试），只留一个重连定时器。
    this.feedGeneration += 1
    this.feed?.abort()
    this.feed = null
    if (this.timer !== null) {
      clearTimeout(this.timer)
    }
    const delay = backoffMs(this.attempt)
    this.attempt += 1
    this.deps.onError?.(reason)
    this.setStatus('reconnecting')
    this.timer = setTimeout(() => {
      this.timer = null
      if (gen !== this.generation) {
        return
      }
      // 已同步过 state 时只重连 feed；否则重走握手。绑定了家里电脑时先检查，才能得知会话失效或已被吊销。
      if (this.state === null) {
        void this.start(false)
        return
      }
      const preparing = this.deps.prepare?.() ?? null
      if (preparing === null) {
        this.connectFeed(gen)
      } else {
        void this.resumeAfterCheck(gen, preparing)
      }
    }, delay)
  }

  private async resumeAfterCheck(gen: number, preparing: Promise<Prepared>): Promise<void> {
    if (this.settle(gen, await preparing)) {
      this.connectFeed(gen, true)
    } else {
      this.retryLater(gen)
    }
  }

  // settle 按检查结果处置当前连接；返回 true 表示可以照旧继续。需要用户处理或换了地址时本代次就此结束。
  private settle(gen: number, prepared: Prepared): boolean {
    if (gen !== this.generation) {
      return false
    }
    if (prepared.kind === 'problem') {
      this.homeProblem = prepared.problem
      this.fail('auth-expired')
      return false
    }
    if (prepared.kind === 'ready' && this.deps.loadBase() !== this.base) {
      void this.start(false)
      return false
    }
    return prepared.kind === 'ready'
  }

  private fail(reason: FailureReason): void {
    this.halt()
    this.deps.onError?.(reason)
    this.setStatus(reason === 'auth-expired' ? 'auth-expired' : 'forbidden-host')
  }

  private setStatus(status: ConnectionStatus): void {
    this.status = status
    this.emit()
  }

  private emit(): void {
    if (!this.disposed) {
      this.deps.emit(this.snapshot())
    }
  }

  private now(): number {
    return this.deps.now ? this.deps.now() : Date.now()
  }
}

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text)
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
  } catch {
    return null
  }
}

function revisionOf(data: Record<string, unknown> | null): number | string | null {
  const value = data?.['revision']
  return typeof value === 'number' || typeof value === 'string' ? value : null
}
