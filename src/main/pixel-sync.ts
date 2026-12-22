/**
 * 像素版离线优先的主进程同步管线（electron-offline-first）：全部会话预取调度、统一网络 / 电源观察者、
 * 离线队列补发的单条发送、换源跟踪与冷启动缓存团队读取。全部是纯逻辑 / 可注入定时器的模块，
 * 由 index.ts 负责把 connection、离线存储与 Electron 事件接进来。
 *
 * - 预取：按 state 列出全部会话（Bot 私聊、群聊、DSH Agent 会话），并发恒 1、相邻间隔 ≥200ms、退避重试有限次；
 *   媒体按已定口径（桌面联网即按配额预取，不新增移动网络开关）在页目标完成后追加。
 * - 网络 / 电源：把既有每 3 秒 net.isOnline 轮询与 powerMonitor resume/suspend 抽成单一观察者，离线→在线只触发一次。
 * - 补发：对带附件的排队行先逐个 stage-image / stage-file 取附件 id，再以同一 requestId 提交 send（私聊 / 群聊同一路径）。
 * - 不改远程协议：dshPixel.call 的白名单与请求体不受本模块影响。
 */

import type { FlushSendResult, NewQueuedAttachment, QueuedSendItem } from './pixel-offline'

export type PrefetchEndpoint = 'chat' | 'room-chat' | 'agent-chat' | 'image'

export interface PrefetchTarget {
  readonly endpoint: PrefetchEndpoint
  /** 会话 id（botId / roomId / agentId）；image 目标沿用所属会话 id。 */
  readonly key: string
  readonly payload: Record<string, unknown>
}

export type PrefetchOutcome = 'ok' | 'retry' | 'disconnected'

/** run 可只回报结果，也可附带应答值供 onTargetDone 提取媒体目标。 */
export type PrefetchRunResult = PrefetchOutcome | { readonly outcome: PrefetchOutcome; readonly value?: unknown }

type TimerHandle = ReturnType<typeof setTimeout>

const DEFAULT_INTERVAL_MS = 200
const DEFAULT_MAX_ATTEMPTS = 3
const MAX_BACKOFF_MS = 16_000

function defaultBackoff(attempt: number): number {
  return Math.min(1000 * 2 ** (attempt - 1), MAX_BACKOFF_MS)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function listOf(state: Record<string, unknown>, field: string): unknown[] {
  const list = state[field]
  return Array.isArray(list) ? list : []
}

function idOf(item: unknown): string | null {
  if (!isRecord(item)) return null
  const id = item['id']
  return typeof id === 'string' && id !== '' ? id : null
}

/** 目标的去重键：端点 + 会话 + 载荷。 */
export function targetKey(target: PrefetchTarget): string {
  return `${target.endpoint}|${target.key}|${JSON.stringify(target.payload)}`
}

/**
 * 从 state 列出全部会话的首页预取目标：bots → chat {botId}、rooms → room-chat {roomId}、agents → agent-chat {agentId}。
 * 非法项跳过、按目标键去重、保留 state 中的顺序。
 */
export function conversationTargets(team: unknown): PrefetchTarget[] {
  if (!isRecord(team)) return []
  const out: PrefetchTarget[] = []
  const seen = new Set<string>()
  const push = (target: PrefetchTarget): void => {
    const key = targetKey(target)
    if (seen.has(key)) return
    seen.add(key)
    out.push(target)
  }
  for (const item of listOf(team, 'bots')) {
    const id = idOf(item)
    if (id !== null) push({ endpoint: 'chat', key: id, payload: { botId: id } })
  }
  for (const item of listOf(team, 'rooms')) {
    const id = idOf(item)
    if (id !== null) push({ endpoint: 'room-chat', key: id, payload: { roomId: id } })
  }
  for (const item of listOf(team, 'agents')) {
    const id = idOf(item)
    if (id !== null) push({ endpoint: 'agent-chat', key: id, payload: { agentId: id } })
  }
  return out
}

/**
 * 从一页消息里取图片预取目标：items[].imageRefs[].attachmentId（非空字符串、去重、最多 limit 条），
 * payload {sessionId: 所属会话, attachmentId}——sessionId 取消息自带的会话 id（私聊为该 Bot 的当前会话），
 * 缺失时回退目标键（群聊即群 id）；单条大小与配额由离线存储在写入时保证。
 */
export function imageTargetsOf(target: PrefetchTarget, page: unknown, limit = 5): PrefetchTarget[] {
  if (!isRecord(page) || !Array.isArray(page['items'])) return []
  const out: PrefetchTarget[] = []
  const seen = new Set<string>()
  for (const raw of page['items']) {
    if (!isRecord(raw) || !Array.isArray(raw['imageRefs'])) continue
    const ownSession = raw['sessionId']
    const sessionId = typeof ownSession === 'string' && ownSession !== '' ? ownSession : target.key
    for (const ref of raw['imageRefs']) {
      if (out.length >= limit) return out
      if (!isRecord(ref)) continue
      const attachmentId = ref['attachmentId']
      if (typeof attachmentId !== 'string' || attachmentId === '' || seen.has(attachmentId)) continue
      seen.add(attachmentId)
      out.push({ endpoint: 'image', key: target.key, payload: { sessionId, attachmentId } })
    }
  }
  return out
}

export interface PrefetchSchedulerOptions {
  run: (target: PrefetchTarget) => Promise<PrefetchRunResult>
  /** 相邻两次启动的最小间隔（默认 200ms）。 */
  intervalMs?: number
  /** 同一目标最多尝试次数（默认 3），超过即丢弃。 */
  maxAttempts?: number
  /** 第 attempt 次重试前的退避（默认 1s × 2^(attempt-1)，上限 16s）。 */
  backoffMs?: (attempt: number) => number
  now?: () => number
  setTimeout?: (fn: () => void, ms: number) => TimerHandle
  clearTimeout?: (handle: TimerHandle) => void
  /** 目标成功完成后的回调：调用方据此对页目标追加媒体目标（可再调 schedule）。 */
  onTargetDone?: (target: PrefetchTarget, value: unknown) => void
}

interface QueueEntry {
  readonly target: PrefetchTarget
  attempts: number
  notBefore: number
}

/**
 * 全部会话预取调度器：并发恒 1、相邻启动间隔 ≥intervalMs；'retry' 重新排队并按退避延迟，同一目标最多尝试 maxAttempts 次；
 * 'disconnected' 立即暂停并保留剩余队列（含当前目标），resume 后继续；schedule 只追加新目标、不清空已有。
 */
export class PrefetchScheduler {
  private readonly run: PrefetchSchedulerOptions['run']
  private readonly intervalMs: number
  private readonly maxAttempts: number
  private readonly backoffMs: (attempt: number) => number
  private readonly now: () => number
  private readonly setTimer: (fn: () => void, ms: number) => TimerHandle
  private readonly clearTimer: (handle: TimerHandle) => void
  private readonly onTargetDone?: (target: PrefetchTarget, value: unknown) => void
  private readonly queue: QueueEntry[] = []
  private readonly known = new Set<string>()
  private inFlight = false
  private paused = false
  private stopped = false
  private timer: TimerHandle | null = null
  private lastStartAt = Number.NEGATIVE_INFINITY

  constructor(options: PrefetchSchedulerOptions) {
    this.run = options.run
    this.intervalMs = options.intervalMs ?? DEFAULT_INTERVAL_MS
    this.maxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS
    this.backoffMs = options.backoffMs ?? defaultBackoff
    this.now = options.now ?? (() => Date.now())
    this.setTimer = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
    this.clearTimer = options.clearTimeout ?? ((handle) => clearTimeout(handle))
    this.onTargetDone = options.onTargetDone
  }

  /** 追加目标（按端点 + 会话 + 载荷去重），不清空已有队列。 */
  schedule(targets: readonly PrefetchTarget[]): void {
    for (const target of targets) {
      const key = targetKey(target)
      if (this.known.has(key)) continue
      this.known.add(key)
      this.queue.push({ target, attempts: 0, notBefore: 0 })
    }
    this.kick()
  }

  /** 暂停：保留队列，在途目标完成后不再启动下一个。 */
  pause(): void {
    this.paused = true
    this.cancelTimer()
  }

  /** 恢复：继续处理剩余队列。 */
  resume(): void {
    this.paused = false
    this.kick()
  }

  isIdle(): boolean {
    return this.queue.length === 0 && !this.inFlight
  }

  /** 停止：清定时器与队列（应用退出时）。 */
  stop(): void {
    this.stopped = true
    this.cancelTimer()
    this.queue.length = 0
    this.known.clear()
  }

  private cancelTimer(): void {
    if (this.timer !== null) {
      this.clearTimer(this.timer)
      this.timer = null
    }
  }

  private kick(): void {
    if (this.stopped || this.paused) return
    if (this.inFlight || this.timer !== null) return
    const head = this.queue[0]
    if (head === undefined) return
    const now = this.now()
    const wait = Math.max(head.notBefore - now, this.intervalMs - (now - this.lastStartAt), 0)
    if (wait > 0) {
      this.timer = this.setTimer(() => {
        this.timer = null
        this.kick()
      }, wait)
      return
    }
    this.launch(head)
  }

  private launch(entry: QueueEntry): void {
    this.inFlight = true
    this.lastStartAt = this.now()
    void this.run(entry.target).then(
      (result) => this.settle(entry, result),
      () => this.settle(entry, 'retry')
    )
  }

  private settle(entry: QueueEntry, result: PrefetchRunResult): void {
    this.inFlight = false
    if (this.stopped) return
    const outcome = typeof result === 'string' ? result : result.outcome
    if (outcome === 'disconnected') {
      // 当前目标与剩余队列原样保留，恢复在线后由调用方 resume
      this.paused = true
      return
    }
    if (this.queue[0] === entry) this.queue.shift()
    if (outcome === 'ok') {
      this.known.delete(targetKey(entry.target))
      try {
        this.onTargetDone?.(entry.target, typeof result === 'string' ? undefined : result.value)
      } catch {
        // 回调异常不影响调度
      }
      this.kick()
      return
    }
    entry.attempts += 1
    if (entry.attempts >= this.maxAttempts) {
      this.known.delete(targetKey(entry.target))
      this.kick()
      return
    }
    entry.notBefore = this.now() + Math.min(this.backoffMs(entry.attempts), MAX_BACKOFF_MS)
    this.queue.push(entry)
    this.kick()
  }
}

export interface NetworkPowerObserver {
  start(): void
  stop(): void
  notifySuspend(): void
  notifyResume(): void
}

export interface NetworkPowerObserverOptions {
  isOnline: () => boolean
  /** 轮询间隔（默认 3000ms，沿用既有 net.isOnline 轮询节奏）。 */
  intervalMs?: number
  setTimeout?: (fn: () => void, ms: number) => TimerHandle
  clearTimeout?: (handle: TimerHandle) => void
  /** 网络由离线变为在线（初始在线不触发、持续离线不重复触发、暂停期间不触发）。 */
  onOfflineToOnline: () => void
  /** 每次轮询后报告当前联网状态（供自动更新等服务跟踪离线 / 在线；start 时不触发）。 */
  onPoll?: (online: boolean) => void
  onSuspend: () => void
  onResume: () => void
}

/**
 * 统一的网络 / 电源观察者：一个定时器轮询联网状态（不新增第二套定时器），离线→在线只回调一次；
 * 暂停期间仍记录网络状态但不触发上线回调；唤醒清暂停标志并回调 onResume。
 */
export function createNetworkPowerObserver(options: NetworkPowerObserverOptions): NetworkPowerObserver {
  const intervalMs = options.intervalMs ?? 3000
  const setTimer = options.setTimeout ?? ((fn, ms) => setTimeout(fn, ms))
  const clearTimer = options.clearTimeout ?? ((handle) => clearTimeout(handle))
  let timer: TimerHandle | null = null
  let running = false
  let suspended = false
  let lastOnline: boolean | null = null
  const tick = (): void => {
    timer = null
    if (!running) return
    const online = options.isOnline()
    const was = lastOnline
    lastOnline = online
    options.onPoll?.(online)
    if (was === false && online && !suspended) options.onOfflineToOnline()
    timer = setTimer(tick, intervalMs)
  }
  return {
    start() {
      if (running) return
      running = true
      lastOnline = options.isOnline()
      timer = setTimer(tick, intervalMs)
    },
    stop() {
      running = false
      if (timer !== null) {
        clearTimer(timer)
        timer = null
      }
    },
    notifySuspend() {
      suspended = true
      options.onSuspend()
    },
    notifyResume() {
      suspended = false
      options.onResume()
    }
  }
}

export type QueueSenderCall = (endpoint: string, payload: Record<string, unknown>) => Promise<{
  ok: boolean
  reason?: string
  value?: unknown
}>

/**
 * 补发一条排队消息：按 idx 顺序对每个附件先 stage-image / stage-file 取附件 id，再以同一 requestId 提交 send
 * （私聊与群聊同一路径，images / files 为附件 id 数组，与在线发送一致）。纯文字直接 send。
 * 附件读不出 / 附件 id 缺失 / 业务拒绝 → rejected；网络失败 → disconnected。
 */
export async function sendQueuedItem(
  call: QueueSenderCall,
  item: QueuedSendItem,
  readAttachment: (index: number) => NewQueuedAttachment | null
): Promise<FlushSendResult> {
  const images: string[] = []
  const files: string[] = []
  const count = item.attachments?.length ?? 0
  for (let index = 0; index < count; index += 1) {
    const att = readAttachment(index)
    if (att === null) return 'rejected'
    const data = Buffer.from(att.data).toString('base64')
    const staged =
      att.kind === 'image'
        ? await call('stage-image', { mediaType: att.mediaType ?? 'application/octet-stream', data, name: att.name })
        : await call('stage-file', { name: att.name, data })
    if (!staged.ok) return staged.reason === 'network' ? 'disconnected' : 'rejected'
    const value = staged.value as { id?: unknown; attachmentId?: unknown } | null | undefined
    const id = value?.id ?? value?.attachmentId
    if (typeof id !== 'string' || id === '') return 'rejected'
    ;(att.kind === 'image' ? images : files).push(id)
  }
  const payload: Record<string, unknown> = { sessionId: item.targetId, text: item.text, requestId: item.requestId }
  if (images.length > 0) payload['images'] = images
  if (files.length > 0) payload['files'] = files
  const sent = await call('send', payload)
  if (sent.ok) return 'ok'
  return sent.reason === 'network' ? 'disconnected' : 'rejected'
}

/** 换源跟踪：首次见到某个 origin 只记下；之后观察到不同的非空 origin 时返回旧 origin 并更新。 */
export function createOriginChangeTracker(): { note(origin: string | null): string | null } {
  let current: string | null = null
  return {
    note(origin) {
      if (origin === null) return null
      if (current === null) {
        current = origin
        return null
      }
      if (current === origin) return null
      const previous = current
      current = origin
      return previous
    }
  }
}

/** 冷启动读取缓存团队：该源最近一次写入的 state 缓存（投影后的 payload）；缺失或非法返回 null。 */
export function readCachedTeam(store: { latestReadCache(origin: string, endpoint: string): string | null }, origin: string): unknown {
  const body = store.latestReadCache(origin, 'state')
  if (body === null) return null
  try {
    const parsed: unknown = JSON.parse(body)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}
