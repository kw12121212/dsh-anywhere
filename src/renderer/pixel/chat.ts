/**
 * Electron 像素版聊天骨架纯逻辑（electron-office-chat-core）：
 * - 私聊（chat）与群聊（room-chat）消息解码、历史分页与 tip 增量快路径（fail-closed 回退整页）
 * - chat-outbox 发送箱与对账规则（发送中 / 已发送等待确认 / 未发送点按重试 / 预留离线排队接口）
 * - 轮次事件系统行（9 种事件 + failed 四级回退）
 * - 运行统计（run-stats）与 Bot 间消息（exchange）解码
 * - 聊天正文、待办与任务内容绝不写入日志与诊断上报
 */

import { CHAT_STRINGS } from './i18n'
import type { Lang } from './status'

export type ChatMode = 'chat' | 'room'

export interface ChatItem {
  readonly id: string
  readonly kind: 'user' | 'bot' | 'event' | 'system'
  readonly text: string
  readonly seq: number | null
  readonly time: number | null
  readonly sessionId: string | null
  readonly botId: string | null
  readonly name: string | null
  readonly color: string | null
  readonly event: string | null
  readonly code: string | null
}

export interface ChatPage {
  readonly sessionId: string | null
  readonly roomId: string | null
  readonly items: readonly ChatItem[]
  readonly cursor: unknown | null
  readonly tip: Record<string, unknown> | null
  readonly incremental: boolean
  readonly running: boolean
  readonly speaking: string | null
}

export type OutboxStatus = 'sending' | 'awaiting' | 'failed' | 'queued'

export interface OutboxEntry {
  readonly localId: string
  readonly requestId: string
  readonly text: string
  readonly status: OutboxStatus
  /** 发送前服务端已有最大 seq（仅 chat 模式有效），防止早前相同文字被误判为确认。 */
  readonly baselineSeq: number
  /** 发送前服务端已有最大 time（room-chat 无 seq，以 time 为单调顺序值）。 */
  readonly baselineTime: number
  readonly error: string | null
  /** 离线入队时随行的附件名（electron-offline-first）：排队行据此显示附件，纯文字消息没有。 */
  readonly attachmentNames?: readonly string[]
}

/** 预留离线排队接口，存储由 electron-office-offline 落地。 */
export interface OfflineQueueAdapter {
  enqueue(targetId: string, entry: OutboxEntry): Promise<void>
  list(targetId: string): Promise<readonly OutboxEntry[]>
  remove(targetId: string, localId: string): Promise<void>
}

export interface RosterMember {
  readonly name: string
  readonly color: string | null
}

export interface RunStatsSummary {
  readonly turns: number
  readonly steps: number
  readonly llmMs: number
  readonly toolMs: number
  readonly inputTokens: number
  readonly outputTokens: number
  readonly cacheReadTokens: number
  readonly pressureTokens: number | null
  readonly contextWindow: number | null
}

export interface ExchangeRecord {
  readonly id: string
  readonly from: string
  readonly to: string
  readonly text: string
  readonly length: number | null
  readonly at: number | null
}

export const ROUND_EVENTS = ['done', 'stopped', 'working', 'approval', 'failed', 'missed', 'lookup', 'resumed', 'cut'] as const

function asObj(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asStr(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function asNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 兼容布尔/单值/数组三种 running/speaking 形态（degrade-round-shape）。 */
function decodeSpeaking(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value
  if (Array.isArray(value)) {
    const first = value.find((v) => typeof v === 'string' && v.length > 0)
    return typeof first === 'string' ? first : null
  }
  return null
}

function decodeRunning(value: unknown): boolean {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') return value.length > 0
  if (Array.isArray(value)) return value.length > 0
  return false
}

export function decodeChatItem(raw: unknown, index: number, fallbackSessionId: string | null): ChatItem | null {
  const obj = asObj(raw)
  if (obj === null) return null
  const rawKind = asStr(obj.kind) ?? asStr(obj.role) ?? 'bot'
  if (rawKind === 'answer') {
    let answerText =
      (typeof obj.text === 'string' && obj.text.trim().length > 0 ? obj.text : null) ??
      (typeof obj.content === 'string' && obj.content.trim().length > 0 ? obj.content : null) ??
      (typeof obj.answer === 'string' && obj.answer.trim().length > 0 ? obj.answer : null)
    if (answerText === null && Array.isArray(obj.answers)) {
      const parts: string[] = []
      for (const entry of obj.answers) {
        const rec = asObj(entry)
        if (rec === null) continue
        if (Array.isArray(rec.selected)) {
          for (const sel of rec.selected) {
            if (typeof sel === 'string' && sel.trim().length > 0) parts.push(sel.trim())
          }
        }
        if (typeof rec.custom === 'string' && rec.custom.trim().length > 0) {
          parts.push(rec.custom.trim())
        }
      }
      if (parts.length > 0) answerText = parts.join(' / ')
    }
    if (answerText === null) return null
    const seq = asNum(obj.seq)
    const time = asNum(obj.time) ?? asNum(obj.at)
    const sessionId = asStr(obj.sessionId) ?? fallbackSessionId
    const id = asStr(obj.id) ?? asStr(obj.messageId) ?? (seq !== null ? `${sessionId ?? 'chat'}:${seq}` : `row:${index}:${time ?? 0}`)
    return {
      id,
      kind: 'user',
      text: answerText,
      seq,
      time,
      sessionId,
      botId: asStr(obj.botId),
      name: asStr(obj.name),
      color: asStr(obj.color),
      event: asStr(obj.event),
      code: asStr(obj.code)
    }
  }
  const kind: ChatItem['kind'] =
    rawKind === 'user' ? 'user' : rawKind === 'event' ? 'event' : rawKind === 'system' ? 'system' : 'bot'
  const seq = asNum(obj.seq)
  const time = asNum(obj.time) ?? asNum(obj.at)
  const sessionId = asStr(obj.sessionId) ?? fallbackSessionId
  const id = asStr(obj.id) ?? asStr(obj.messageId) ?? (seq !== null ? `${sessionId ?? 'chat'}:${seq}` : `row:${index}:${time ?? 0}`)
  return {
    id,
    kind,
    text: typeof obj.text === 'string' ? obj.text : typeof obj.content === 'string' ? obj.content : '',
    seq,
    time,
    sessionId,
    botId: asStr(obj.botId),
    name: asStr(obj.name),
    color: asStr(obj.color),
    event: asStr(obj.event),
    code: asStr(obj.code)
  }
}

export function decodeChatPage(raw: unknown): ChatPage {
  const obj = asObj(raw) ?? {}
  const sessionId = asStr(obj.sessionId)
  const roomId = asStr(obj.roomId)
  const rawItems = Array.isArray(obj.items) ? obj.items : []
  const items: ChatItem[] = []
  for (let i = 0; i < rawItems.length; i++) {
    const item = decodeChatItem(rawItems[i], i, sessionId)
    if (item !== null) items.push(item)
  }
  return {
    sessionId,
    roomId,
    items,
    cursor: obj.cursor ?? null,
    tip: asObj(obj.tip),
    incremental: obj.incremental === true,
    running: decodeRunning(obj.running),
    speaking: decodeSpeaking(obj.speaking)
  }
}

/** 向上加载更早历史：前置并按 id 去重。 */
export function mergeEarlierPage(current: readonly ChatItem[], earlier: readonly ChatItem[]): readonly ChatItem[] {
  const seen = new Set(current.map((i) => i.id))
  const prefix = earlier.filter((i) => !seen.has(i.id))
  return [...prefix, ...current]
}

/**
 * chat 刷新（electron-offline-first 本地优先）：按消息 id 原地合并——已显示的 id 用新项更新且保持原位置，
 * 新 id 追加到尾部，已显示但新页里没有的项保留（不清空已显示内容与进行中的回复），重复 id 只留一项。
 */
export function applyChatRefresh(prev: readonly ChatItem[], items: readonly ChatItem[]): readonly ChatItem[] {
  const merged = new Map<string, ChatItem>()
  for (const item of prev) {
    if (!merged.has(item.id)) merged.set(item.id, item)
  }
  for (const item of items) {
    merged.set(item.id, item) // Map 对已有键只更新值、不改插入顺序：原位置不变
  }
  return [...merged.values()]
}

/** room-chat 刷新：incremental=true 走增量追加，否则 fail-closed 退回整页替换。 */
export function applyRoomRefresh(current: readonly ChatItem[], page: ChatPage): readonly ChatItem[] {
  if (!page.incremental) return page.items
  const seen = new Set(current.map((i) => i.id))
  const appended = page.items.filter((i) => !seen.has(i.id))
  return appended.length === 0 ? current : [...current, ...appended]
}

/** 成员名与颜色归属：名册 state.bots 为先，条目值为后备，都缺时显示通用称呼（degrade-member-fallback）。 */
export function resolveMember(roster: ReadonlyMap<string, RosterMember>, item: ChatItem, lang: Lang): RosterMember {
  const fromRoster = item.botId !== null ? roster.get(item.botId) : undefined
  return {
    name: fromRoster?.name ?? item.name ?? CHAT_STRINGS[lang].fallbackMember,
    color: fromRoster?.color ?? item.color ?? null
  }
}

/** 失败原因四级回退：failureLabel → text → code → 未知错误。 */
export function formatFailureReason(item: Pick<ChatItem, 'code' | 'text'>, lang: Lang): string {
  const labels = CHAT_STRINGS[lang].failureLabels
  if (item.code !== null && labels[item.code] !== undefined) {
    return labels[item.code]!
  }
  if (item.text.trim().length > 0) return item.text.trim()
  if (item.code !== null) return item.code
  return CHAT_STRINGS[lang].unknownError
}

/** 轮次事件系统行文案。 */
export function formatRoundEvent(item: Pick<ChatItem, 'event' | 'code' | 'text'>, lang: Lang): string {
  const ev = item.event ?? ''
  const s = CHAT_STRINGS[lang]
  const base = s.eventLabels[ev] ?? (item.text.trim() || ev || s.systemEvent)
  if (ev === 'failed') {
    return `${base}: ${formatFailureReason(item, lang)}`
  }
  if (ev === 'lookup' && item.text.trim().length > 0) {
    return `${base}: ${item.text.trim()}`
  }
  return base
}

/** 计算当前服务端列表的基线顺序值，防止早前已有相同文字被误判为确认。 */
export function computeBaseline(items: readonly ChatItem[]): { baselineSeq: number; baselineTime: number } {
  let baselineSeq = -1
  let baselineTime = -1
  for (const item of items) {
    if (item.seq !== null && item.seq > baselineSeq) baselineSeq = item.seq
    if (item.time !== null && item.time > baselineTime) baselineTime = item.time
  }
  return { baselineSeq, baselineTime }
}

export function createOutboxEntry(
  localId: string,
  requestId: string,
  text: string,
  items: readonly ChatItem[],
  status: OutboxStatus = 'sending'
): OutboxEntry {
  const { baselineSeq, baselineTime } = computeBaseline(items)
  return { localId, requestId, text, status, baselineSeq, baselineTime, error: null }
}

export function markOutboxAwaiting(entry: OutboxEntry): OutboxEntry {
  return { ...entry, status: 'awaiting', error: null }
}

export function markOutboxFailed(entry: OutboxEntry, error: string, retryRequestId?: string): OutboxEntry {
  return {
    ...entry,
    requestId: retryRequestId && retryRequestId.length > 0 ? retryRequestId : entry.requestId,
    status: 'failed',
    error
  }
}

/** 手动重试：重试中（sending）不可再点返回 null；否则复用同一 requestId 进入 sending。 */
export function startOutboxRetry(entry: OutboxEntry): OutboxEntry | null {
  if (entry.status === 'sending') return null
  return { ...entry, status: 'sending', error: null }
}

export interface QueuedSendInfo {
  readonly localId: string
  readonly status: string
}

/**
 * 恢复在线后按主进程离线队列对账本地 queued 行（electron-office-chat-ops-wiring）：
 * - 队列里已没有该条：已补发受理，转 awaiting 交服务端回显确认（reconcileOutbox）；
 * - 队列里标为 failed：补发被拒，转 failed 等用户手动重试（在线失败从不自动重发）；
 * - 仍在排队：保持 queued。
 */
export function reconcileQueuedWithQueue(outbox: readonly OutboxEntry[], queue: readonly QueuedSendInfo[]): readonly OutboxEntry[] {
  if (!outbox.some((entry) => entry.status === 'queued')) return outbox
  const statusOf = new Map(queue.map((item) => [item.localId, item.status]))
  return outbox.map((entry) => {
    if (entry.status !== 'queued') return entry
    const status = statusOf.get(entry.localId)
    if (status === undefined) return markOutboxAwaiting(entry)
    if (status === 'failed') return markOutboxFailed(entry, 'offline')
    return entry
  })
}

/**
 * chat-outbox 对账规则：
 * - 私聊（chat）：用户行带 seq，只匹配 seq > baselineSeq（缺 seq 时回退 time > baselineTime）且文本相等的新行。
 * - 群聊（room-chat）：真实 room-chat 用户行无 seq，只匹配 time > baselineTime 且文本相等的新行。
 * - 早前已有的相同文字绝不被误判为确认；每条服务端新行至多确认一条本地行。
 */
export function reconcileOutbox(
  outbox: readonly OutboxEntry[],
  serverItems: readonly ChatItem[],
  mode: ChatMode
): readonly OutboxEntry[] {
  if (outbox.length === 0) return outbox
  const usedServerIndices = new Set<number>()
  return outbox.filter((entry) => {
    if (entry.status === 'failed' || entry.status === 'queued') return true
    const expected = entry.text.trim()
    for (let i = 0; i < serverItems.length; i++) {
      if (usedServerIndices.has(i)) continue
      const item = serverItems[i]!
      if (item.kind !== 'user') continue
      if (item.text.trim() !== expected) continue
      const isNewer =
        mode === 'chat'
          ? item.seq !== null
            ? item.seq > entry.baselineSeq
            : item.time !== null && item.time > entry.baselineTime
          : item.time !== null && item.time > entry.baselineTime
      if (isNewer) {
        usedServerIndices.add(i)
        return false
      }
    }
    return true
  })
}

export function decodeRunStats(raw: unknown): RunStatsSummary | null {
  const obj = asObj(raw)
  if (obj === null) return null
  const session = asObj(obj.sessionStats) ?? {}
  const usage = asObj(obj.tokenUsage) ?? {}
  const pressure = asObj(obj.contextPressure) ?? {}
  return {
    turns: asNum(session.turns) ?? 0,
    steps: asNum(session.steps) ?? 0,
    llmMs: asNum(session.llmMs) ?? 0,
    toolMs: asNum(session.toolMs) ?? 0,
    inputTokens: asNum(usage.uncachedInputTokens) ?? 0,
    outputTokens: asNum(usage.outputTokens) ?? 0,
    cacheReadTokens: asNum(usage.cacheReadTokens) ?? 0,
    pressureTokens: asNum(pressure.pressureTokens),
    contextWindow: asNum(pressure.contextWindow)
  }
}

export function decodeExchanges(raw: unknown): readonly ExchangeRecord[] {
  if (!Array.isArray(raw)) return []
  const result: ExchangeRecord[] = []
  for (let i = 0; i < raw.length; i++) {
    const obj = asObj(raw[i])
    if (obj === null) continue
    result.push({
      id: asStr(obj.id) ?? `ex-${i}`,
      from: asStr(obj.from) ?? asStr(obj.a) ?? '?',
      to: asStr(obj.to) ?? asStr(obj.b) ?? '?',
      text: typeof obj.text === 'string' ? obj.text : '',
      length: asNum(obj.length),
      at: asNum(obj.at) ?? asNum(obj.time)
    })
  }
  return result
}

export function computeNewMessageBadge(prevLen: number, nextLen: number, atBottom: boolean, currentBadge: number): number {
  if (atBottom) return 0
  const delta = Math.max(0, nextLen - prevLen)
  return currentBadge + delta
}
