// 像素办公室聊天骨架组件（electron-office-chat-core）：私聊与房间共用同一套组件。
// 纯文本消息、历史分页、chat-outbox 发送语义、轮次事件系统行、分段切换与新建分段、运行统计与 Bot 间消息。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import {
  applyChatRefresh,
  applyRoomRefresh,
  computeNewMessageBadge,
  createOutboxEntry,
  decodeChatPage,
  decodeExchanges,
  decodeRunStats,
  formatRoundEvent,
  markOutboxAwaiting,
  markOutboxFailed,
  mergeEarlierPage,
  reconcileOutbox,
  reconcileQueuedWithQueue,
  resolveMember,
  startOutboxRetry,
  type ChatItem,
  type ChatPage,
  type ChatMode,
  type ExchangeRecord,
  type OutboxEntry,
  type RosterMember,
  type RunStatsSummary
} from './chat'
import { APPROVAL_STRINGS, CHAT_STRINGS, MANAGE_STRINGS, SIDE_CHAT_STRINGS } from './i18n'
import { RichMessage, type ToolStep } from './RichMessage'
import { SideChatPanel } from './SideChatPanel'
import { ViewCard } from './ViewCard'
import {
  decodeImageLimits,
  type ImageLimits,
  type MentionRef
} from './chat-interaction'
import { buildBtwDeletePayload, decodeBtwCard, type BtwCard, type SideChatSession } from './side-chat'
import type { Lang } from './status'
import type { PixelOfflineNewAttachment } from '../../main/pixel-channels'
import {
  chatDraftKey,
  clearChatDraft,
  consumeFailedQueuedTextRows,
  pruneQueuedDraftKeys,
  readChatDraft,
  rememberQueuedDraftKey,
  restoreChatDraft,
  saveChatDraft,
  subscribeChatDraftChanges
} from './chat-drafts'

interface ImageRefItem {
  readonly attachmentId: string
  readonly mime?: string
  readonly name?: string
}

interface FileRefItem {
  readonly name: string
  readonly sessionId: string
  readonly seq: number
  readonly index: number
}

// 阅读锚点（electron-offline-first）：按主机 + 模式 + 会话存渲染层 localStorage，值为 {messageId, cursors}；
// cursors 是本会话已加载过的更早页游标（最近 5 个），恢复时沿其从最近到更早最多水合 3 页缓存。
const ANCHOR_PREFIX = 'dsh-pixel-anchor:'
const ANCHOR_CURSORS_MAX = 5
const ANCHOR_HYDRATE_PAGES = 3

interface ChatAnchor {
  readonly messageId: string
  readonly cursors: readonly unknown[]
}

const EMPTY_ITEMS: readonly ChatItem[] = []
const EMPTY_META: ReadonlyMap<string, RichItemMeta> = new Map()
const EMPTY_IMAGES: ReadonlyMap<string, string> = new Map()
const EMPTY_BTW: readonly BtwCard[] = []
const EMPTY_OUTBOX: readonly OutboxEntry[] = []

/**
 * 按会话键作用域的渲染状态（all-platform-chat-cache-first）：键变化时首帧立即回到初始值，不显示上一会话的状态；
 * 旧键渲染闭包里的异步回调写入会被丢弃（keyRef 已指向新键），不会覆盖当前目标。
 */
function useKeyedState<T>(
  boundKey: string,
  keyRef: { current: string },
  initial: T
): [T, (next: T | ((prev: T) => T)) => void] {
  const [record, setRecord] = useState<{ key: string; value: T }>({ key: boundKey, value: initial })
  const value = record.key === boundKey ? record.value : initial
  const set = (next: T | ((prev: T) => T)): void => {
    if (keyRef.current !== boundKey) return
    setRecord((cur) => {
      const prev = cur.key === boundKey ? cur.value : initial
      const value = typeof next === 'function' ? (next as (p: T) => T)(prev) : next
      return { key: boundKey, value }
    })
  }
  return [value, set]
}

// 最靠近视口顶部的消息行 id（滚动时记录阅读位置）。
function topMessageId(list: HTMLElement): string | null {
  const top = list.getBoundingClientRect().top
  let best: { id: string; distance: number } | null = null
  for (const row of list.querySelectorAll<HTMLElement>('[data-msg-id]')) {
    const id = row.dataset['msgId']
    if (id === undefined || id === '') continue
    const distance = Math.abs(row.getBoundingClientRect().top - top)
    if (best === null || distance < best.distance) best = { id, distance }
  }
  return best?.id ?? null
}

function rowOfMessage(list: HTMLElement, id: string): HTMLElement | null {
  for (const row of list.querySelectorAll<HTMLElement>('[data-msg-id]')) {
    if (row.dataset['msgId'] === id) return row
  }
  return null
}

const nextFrame = (): Promise<void> => new Promise((resolve) => window.setTimeout(resolve, 0))

// 离线待发送附件的单条上限：与主进程 pixel-ipc 的附件 base64 长度上限一致（24 MiB 字符）
const OFFLINE_ATTACHMENT_MAX_B64 = 24 * 1024 * 1024

interface RichItemMeta {
  steps?: readonly ToolStep[]
  imageRefs?: readonly ImageRefItem[]
  files?: readonly FileRefItem[]
  mentionRefs?: readonly MentionRef[]
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

function bytesToBase64(bytes: Uint8Array): string {
  let bin = ''
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i] ?? 0)
  return btoa(bin)
}

function triggerBrowserDownload(bytes: Uint8Array, mime: string, name: string): void {
  if (typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') return
  const blob = new Blob([bytes as BlobPart], { type: mime || 'application/octet-stream' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export interface ChatPanelProps {
  lang: Lang
  mode: ChatMode
  targetId: string
  /** 私聊当前分段的真实会话 id；缺省时沿用 targetId。targetId 始终是 Bot/群 id（new-part、run-stats 的 botId 与 room 负载的 roomId）。 */
  sessionId?: string
  title: string
  readOnly: boolean
  roster: ReadonlyMap<string, RosterMember>
  parts?: readonly string[]
  imageLimits?: ImageLimits | null
  busy?: boolean
  online?: boolean
  /**
   * 发送失败通知（electron-office-sound-engine，规格 send-failure-sound）：send / steer 被拒或没有通道时回调（重试走同一路径），
   * 外壳据此播放发送失败音；离线入队成功与正常发送不回调，既有失败横幅、未发送 / 重试与离线队列行为不变。
   */
  onSendFailure?: () => void
  /** 随主进程 feed 推送的 team 更新递增，驱动打开的 ChatPanel 实时刷新。 */
  feedTick?: number
  /** 阅读锚点存储键的主机部分（electron-offline-first）：按主机隔离锚点；缺省时本组件以 'local' 兜底。 */
  hostId?: string
  sideSessions?: readonly SideChatSession[]
  views?: ReadonlyArray<{ id: string; title?: string; view: unknown }>
  botModel?: string
  botEffort?: string
  models?: readonly { ref: string; name?: string }[]
}

type Drawer = 'none' | 'stats' | 'exchange' | 'side'

let reqSeq = 0
function nextRequestId(): string {
  reqSeq += 1
  return `px-${Date.now()}-${reqSeq}`
}

type OfflineQueueRowState = 'queued' | 'sending' | 'failed' | 'absent'

/**
 * 离线队列里同一 localId 那一行的状态。absent 表示可以放心回退重新入队：
 * 取不到列表、调用抛错、返回非数组、没找到同 localId 的行或状态未知，都按 absent。
 */
async function offlineQueueRowState(localId: string): Promise<OfflineQueueRowState> {
  const list = window.dshPixel?.offlineListQueue?.bind(window.dshPixel)
  if (list === undefined) return 'absent'
  const queue = await list().catch((): null => null)
  if (!Array.isArray(queue)) return 'absent'
  const status = queue.find((row) => row?.localId === localId)?.status
  return status === 'queued' || status === 'sending' || status === 'failed' ? status : 'absent'
}

export function ChatPanel({
  lang,
  mode,
  targetId,
  sessionId,
  title,
  readOnly,
  roster,
  parts = [],
  imageLimits = null,
  busy = false,
  online = true,
  onSendFailure,
  feedTick = 0,
  hostId,
  sideSessions = [],
  views = [],
  botModel = '',
  botEffort = '',
  models = []
}: ChatPanelProps): preact.JSX.Element {
  const s = CHAT_STRINGS[lang]
  const m = MANAGE_STRINGS[lang]
  const sideS = SIDE_CHAT_STRINGS[lang]
  const [effortOptions, setEffortOptions] = useState<{ id: string; name?: string }[]>([])

  useEffect(() => {
    if (mode !== 'chat' || !botModel) {
      setEffortOptions([])
      return
    }
    let alive = true
    void window.dshPixel?.call('efforts', { ref: botModel }).then((res) => {
      if (!alive || !res?.ok) return
      const list = (res.value as { efforts?: { id: string; name?: string }[] } | null)?.efforts
      setEffortOptions(Array.isArray(list) ? list : [])
    })
    return () => {
      alive = false
    }
  }, [mode, botModel])
  // 当前会话 id 在渲染期同步派生：分段切换的本地覆盖与会话键绑定，键一变即自动失效，
  // 避免切会话时靠 effect 重置 state 而让同轮提交的拉取 effect 读到旧 sessionId 发出错误请求。
  const sessionKey = `${mode}:${targetId}:${sessionId ?? ''}`
  // 会话键 ref：目标级状态与异步回调校验用，必须在状态定义前就同步到本次渲染的键
  const sessionKeyRef = useRef(sessionKey)
  sessionKeyRef.current = sessionKey
  const [partOverride, setPartOverride] = useState<{ key: string; sid: string } | null>(null)
  const activeSessionId =
    partOverride !== null && partOverride.key === sessionKey ? partOverride.sid : (sessionId ?? targetId)
  const setActiveSessionId = (sid: string): void => setPartOverride({ key: sessionKey, sid: sid === '' ? (sessionId ?? targetId) : sid })
  // 正在查看的分段号：0.4.7 分段链 = state.bots[].parts（只列旧分段）+ 当前段，chat 以 cursor {part} 选段读取
  // （tech dsbot-api bot-chat-history-047）。null 表示最新段。它只决定读取位置，写操作仍发往 activeSessionId；
  // 与会话键绑定，并同步写入 ref，让同一轮里发出的 loadLatest 读到最新值而不是闭包里的旧值。
  const [viewPartState, setViewPartState] = useState<{ key: string; part: number } | null>(null)
  const viewPart = viewPartState !== null && viewPartState.key === sessionKey ? viewPartState.part : null
  const viewPartRef = useRef<number | null>(null)
  const setViewPart = (part: number | null): void => {
    viewPartRef.current = part
    setViewPartState(part === null ? null : { key: sessionKey, part })
  }
  const earlierParts = useMemo(() => parts.filter((p) => p !== activeSessionId && p !== sessionId), [parts, activeSessionId, sessionId])
  const [downloadStatus, setDownloadStatus] = useKeyedState<string | null>(sessionKey, sessionKeyRef, null)
  const [errorBanner, setErrorBanner] = useKeyedState<string | null>(sessionKey, sessionKeyRef, null)
  const [stagedImages, setStagedImages] = useState<readonly string[]>([])
  const [stagedFiles, setStagedFiles] = useState<readonly string[]>([])
  // 离线选的附件（electron-offline-first）：不上传，转 base64 暂存，随离线入队提交；恢复在线后发送前再上传取附件 id
  const [pendingAttachments, setPendingAttachments] = useState<readonly PixelOfflineNewAttachment[]>([])
  const [items, setItems] = useKeyedState<readonly ChatItem[]>(sessionKey, sessionKeyRef, EMPTY_ITEMS)
  const itemsRef = useRef<readonly ChatItem[]>(items)
  itemsRef.current = items
  // 首屏（缓存查询与首次刷新）是否未落定 / 是否已落定过 / 最近一次刷新是否失败（只在线且有内容时显示内联提示）
  const [loading, setLoading] = useKeyedState<boolean>(sessionKey, sessionKeyRef, true)
  const [loadedOnce, setLoadedOnce] = useKeyedState<boolean>(sessionKey, sessionKeyRef, false)
  const [syncFailed, setSyncFailed] = useKeyedState<boolean>(sessionKey, sessionKeyRef, false)
  const [richMeta, setRichMeta] = useKeyedState<ReadonlyMap<string, RichItemMeta>>(sessionKey, sessionKeyRef, EMPTY_META)
  const [loadedImages, setLoadedImages] = useKeyedState<ReadonlyMap<string, string>>(sessionKey, sessionKeyRef, EMPTY_IMAGES)
  const [btwCards, setBtwCards] = useKeyedState<readonly BtwCard[]>(sessionKey, sessionKeyRef, EMPTY_BTW)
  const [cursor, setCursor] = useKeyedState<unknown | null>(sessionKey, sessionKeyRef, null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const errorForReason = (reason?: string): string => (reason && s.reasonLabels[reason]) || s.unknownError
  const [outbox, setOutbox] = useKeyedState<readonly OutboxEntry[]>(sessionKey, sessionKeyRef, EMPTY_OUTBOX)
  // 输入框草稿（pixel-office-chat-draft）：按 host + mode + targetId 隔离，进入会话即从 localStorage 装载；状态按会话键绑定，
  // 同一组件切换会话时不串稿（键不匹配时直接读该会话的草稿）。每次输入变化立即写入，不依赖连接状态
  const draftKey = chatDraftKey(hostId, mode, targetId)
  const [draftRecord, setDraftRecord] = useState<{ key: string; text: string }>(() => ({ key: draftKey, text: readChatDraft(draftKey).text }))
  const draft = draftRecord.key === draftKey ? draftRecord.text : readChatDraft(draftKey).text
  const setDraft = (text: string): void => {
    setDraftRecord({ key: draftKey, text })
  }
  // 输入即持久化：写内存状态的同时落 localStorage（写文字并清掉待复用 requestId）
  const editDraft = (text: string): void => {
    setDraft(text)
    saveChatDraft(draftKey, text)
  }
  // 发送时是否带附件（staged / 待发送附件任一非空）：发送后 staged 数组会被清空，失败分支只能靠这个锁定值判断能否退回草稿；
  // 按本地行号记一份供手动重试复用
  const attachmentsAtSendRef = useRef<Map<string, boolean>>(new Map())
  // 实现评审 R1（B2）：离线入队在途的会话键——离线发送要等 offlineEnqueue 返回才清输入，等待期间按会话防重入（连点 / 连按回车只入队一条）
  const enqueueingRef = useRef<Set<string>>(new Set())
  const [atBottom, setAtBottom] = useKeyedState<boolean>(sessionKey, sessionKeyRef, true)
  const atBottomRef = useRef(true)
  atBottomRef.current = atBottom
  const [newBadge, setNewBadge] = useKeyedState<number>(sessionKey, sessionKeyRef, 0)
  const [drawer, setDrawer] = useState<Drawer>('none')
  const [stats, setStats] = useState<RunStatsSummary | null>(null)
  const [exchanges, setExchanges] = useState<readonly ExchangeRecord[]>([])
  const tipRef = useRef<Record<string, unknown> | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const prevLenRef = useRef(0)
  // 本会话已加载过的更早页游标与锚点恢复标记（electron-offline-first）
  const earlierCursorsRef = useRef<unknown[]>([])
  const anchorRestoredRef = useRef('')
  const loadGenRef = useRef(0)
  const feedInFlightRef = useRef(false)
  const feedPendingTailRef = useRef(false)
  const lastFeedRefreshAtRef = useRef(0)
  const feedThrottleTimerRef = useRef<number | null>(null)
  const onlineRef = useRef(online)
  onlineRef.current = online
  // 换源（hostId）身份：重置后加载 effect 与在途请求校验都按它区分，旧源晚到结果不落屏
  const hostRef = useRef(hostId)
  hostRef.current = hostId

  useEffect(() => {
    loadGenRef.current += 1
    feedInFlightRef.current = false
    feedPendingTailRef.current = false
    if (feedThrottleTimerRef.current !== null) {
      window.clearTimeout(feedThrottleTimerRef.current)
      feedThrottleTimerRef.current = null
    }
    setItems([])
    setCursor(null)
    setOutbox([])
    setNewBadge(0)
    setDrawer('none')
    tipRef.current = null
    viewPartRef.current = null
    prevLenRef.current = 0
    earlierCursorsRef.current = []
    anchorRestoredRef.current = ''
    // 已加载过分段记录随切会话/重进/换源失效（R2：当前分段是否已加载按分段键判断，不看会话整体 items）
    loadedSegmentsRef.current = new Set()
    loadQueuedRef.current = null
  }, [targetId, sessionId, mode, hostId])

  // 页面上屏：rich 元数据、btw 卡、tip、游标与消息列表（chat 按消息 id 原地合并，room 走 applyRoomRefresh）；
  // 缓存页与在线刷新页都经它，不清空已显示内容与进行中回复
  const applyRichPage = (page: ChatPage, rawValue: unknown): void => {
    const rawVal = rawValue as Record<string, unknown> | null
    const rawMsgs = Array.isArray(rawVal?.messages) ? rawVal.messages : Array.isArray(rawVal?.items) ? rawVal.items : []
    const nextMeta = new Map<string, RichItemMeta>()
    const nextBtw: BtwCard[] = []
    for (let i = 0; i < rawMsgs.length; i += 1) {
      const m = rawMsgs[i] as Record<string, unknown> | null
      if (!m) continue
      if (m.kind === 'btw') {
        const card = decodeBtwCard(m)
        if (card) nextBtw.push(card)
        continue
      }
      const id = typeof m.id === 'string' ? m.id : page.items[i]?.id
      if (!id) continue
      const meta: RichItemMeta = {}
      if (Array.isArray(m.steps)) meta.steps = m.steps as ToolStep[]
      if (Array.isArray(m.imageRefs)) meta.imageRefs = m.imageRefs as ImageRefItem[]
      if (Array.isArray(m.files)) meta.files = m.files as FileRefItem[]
      if (Array.isArray(m.mentionRefs)) meta.mentionRefs = m.mentionRefs as MentionRef[]
      if (Object.keys(meta).length > 0) nextMeta.set(id, meta)
    }
    setRichMeta(nextMeta)
    setBtwCards(nextBtw)
    if (page.tip !== null) tipRef.current = page.tip
    if (!page.incremental) setCursor(page.cursor)
    setItems((prev) => {
      const next = mode === 'room' ? applyRoomRefresh(prev, page) : applyChatRefresh(prev, page.items)
      setNewBadge((badge) => computeNewMessageBadge(prevLenRef.current, next.length, atBottomRef.current, badge))
      prevLenRef.current = next.length
      setOutbox((cur) => reconcileOutbox(cur, next, mode))
      return next
    })
    setLoading(false)
    setLoadedOnce(true)
  }

  // 读取单飞（all-platform-chat-cache-first）：同目标至多一个请求在途，期间后续触发合并成排队重跑一次；
  // 当前分段从未加载过时（即使同一会话其他分段已有 items）仍先读本地缓存并上屏，已加载的当前分段 feedTick 刷新与手动重试不重读旧缓存。
  // 同目标单飞：在途请求带递增请求令牌，收尾只清仍属于本请求的标记（A→B→A 旧请求不得清新请求标记/造并发/覆盖新结果）；
  // 目标/分段切换时旧请求仍在途也立即为新目标发请求，旧结果按代际与分段丢弃
  const loadTokenRef = useRef(0)
  const loadInFlightRef = useRef<{ token: number; host: string | undefined; key: string; viewPart: number | null } | null>(null)
  const loadQueuedRef = useRef<{ useTip: boolean; host: string | undefined; key: string; viewPart: number | null } | null>(null)
  // 已加载过的分段（sessionKey + viewPart 键记录；切会话/重进/换源后在重置 effect 里失效）
  const loadedSegmentsRef = useRef<Set<string>>(new Set())
  const segmentKeyOf = (key: string, part: number | null): string => `${key}#${part === null ? 'latest' : `part:${part}`}`
  const runLoadLatest = async (useTip: boolean): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call) return
    const capturedKey = sessionKeyRef.current
    const capturedGen = loadGenRef.current
    const capturedViewPart = viewPartRef.current
    const capturedHost = hostRef.current
    const endpoint = mode === 'room' ? 'room-chat' : 'chat'
    const payload: Record<string, unknown> =
      mode === 'room'
        ? useTip && tipRef.current !== null
          ? { roomId: targetId, after: tipRef.current }
          : { roomId: targetId }
        : // 0.4.7 的 chat 只按 botId 定位并总从最新分段起读，不读 sessionId（tech dsbot-api bot-chat-history-047）
          capturedViewPart === null
          ? { botId: targetId }
          : { botId: targetId, cursor: { part: capturedViewPart } }
    const stale = (): boolean =>
      sessionKeyRef.current !== capturedKey ||
      loadGenRef.current !== capturedGen ||
      viewPartRef.current !== capturedViewPart ||
      hostRef.current !== capturedHost
    const segKey = segmentKeyOf(capturedKey, capturedViewPart)
    const segLoaded = loadedSegmentsRef.current.has(segKey)
    const hadItemsAtStart = itemsRef.current.length > 0
    if (!hadItemsAtStart) setLoading(true)
    // 两阶段读（electron-offline-first 本地优先）：当前分段从未加载过时先取该分段本地缓存页上屏，再照常刷新并按消息 id 原地合并
    const readCache = window.dshPixel?.offlineReadCache
    if (readCache && !segLoaded) {
      try {
        const hit = await readCache(endpoint, payload)
        if (stale()) return
        if (hit.hit) {
          const cached = decodeChatPage(hit.value)
          if (cached.items.length > 0) applyRichPage(cached, hit.value)
        }
      } catch {
        // 缓存读取异常不影响刷新
      }
    }
    if (stale()) return
    const res = await call(endpoint, payload)
    // 过时响应守卫：会话已切换或已切到其他分段时丢弃晚归结果
    if (stale()) return
    // 失败 / 离线：保留已显示的 items 与进行中回复（不清空），恢复后按 id 合并续接；
    // 有内容或无缓存都置同步失败（在线时显示内联「同步失败，正在显示缓存内容」/可读失败 + 重试，离线沿用既有离线徽标）
    if (!res.ok) {
      loadedSegmentsRef.current.add(segKey)
      setLoading(false)
      setLoadedOnce(true)
      setSyncFailed(true)
      return
    }
    loadedSegmentsRef.current.add(segKey)
    setSyncFailed(false)
    setLoading(false)
    setLoadedOnce(true)
    applyRichPage(decodeChatPage(res.value), res.value)
  }

  const loadLatest = (useTip: boolean): Promise<void> => {
    const key = sessionKeyRef.current
    const part = viewPartRef.current
    const host = hostRef.current
    const current = loadInFlightRef.current
    if (current !== null && current.host === host && current.key === key && current.viewPart === part) {
      loadQueuedRef.current = { useTip, host, key, viewPart: part }
      return Promise.resolve()
    }
    const token = ++loadTokenRef.current
    loadInFlightRef.current = { token, host, key, viewPart: part }
    return runLoadLatest(useTip).finally(() => {
      const cur = loadInFlightRef.current
      // 只清仍属于本请求的在途标记：A→B→A 后旧请求完成不得清掉新请求的标记或替它消费排队
      if (cur === null || cur.token !== token) return
      loadInFlightRef.current = null
      const queued = loadQueuedRef.current
      loadQueuedRef.current = null
      if (queued && queued.host === hostRef.current && queued.key === sessionKeyRef.current && queued.viewPart === viewPartRef.current) {
        void loadLatest(queued.useTip)
      }
    })
  }

  // 取一页更早的消息（electron-offline-first）：先读本地缓存，未命中再请求；过时响应丢弃
  const fetchEarlier = async (atCursor: unknown): Promise<boolean> => {
    const capturedKey = sessionKeyRef.current
    const capturedGen = loadGenRef.current
    const capturedViewPart = viewPartRef.current
    const staleEarlier = (): boolean =>
      sessionKeyRef.current !== capturedKey || loadGenRef.current !== capturedGen || viewPartRef.current !== capturedViewPart
    const endpoint = mode === 'room' ? 'room-chat' : 'chat'
    const payload: Record<string, unknown> = mode === 'room' ? { roomId: targetId, cursor: atCursor } : { botId: targetId, cursor: atCursor }
    let page: ChatPage | null = null
    const readCache = window.dshPixel?.offlineReadCache
    if (readCache) {
      try {
        const hit = await readCache(endpoint, payload)
        if (staleEarlier()) return false
        if (hit.hit) page = decodeChatPage(hit.value)
      } catch {
        // 缓存读取异常时退回请求
      }
    }
    if (staleEarlier()) return false
    if (page === null) {
      const call = window.dshPixel?.call
      if (!call) return false
      const res = await call(endpoint, payload)
      if (staleEarlier() || !res.ok) return false
      page = decodeChatPage(res.value)
    }
    if (staleEarlier()) return false
    const loaded = page
    setCursor(loaded.cursor)
    setItems((prev) => mergeEarlierPage(prev, loaded.items))
    return true
  }

  // 阅读锚点（electron-offline-first）：键按主机 + 模式 + 会话；滚动时记录最靠近视口顶部的消息 id 与已加载游标
  const anchorStorageKey = `${ANCHOR_PREFIX}${hostId ?? 'local'}:${mode}:${targetId}:${activeSessionId}`
  const writeAnchor = (): void => {
    const list = listRef.current
    if (list === null || items.length === 0) return
    const id = topMessageId(list)
    if (id === null) return
    try {
      window.localStorage.setItem(anchorStorageKey, JSON.stringify({ messageId: id, cursors: earlierCursorsRef.current }))
    } catch {
      // 存储不可用时静默
    }
  }
  const readAnchor = (): ChatAnchor | null => {
    try {
      const raw = window.localStorage.getItem(anchorStorageKey)
      if (raw === null) return null
      const parsed = JSON.parse(raw) as { messageId?: unknown; cursors?: unknown }
      return typeof parsed.messageId === 'string'
        ? { messageId: parsed.messageId, cursors: Array.isArray(parsed.cursors) ? parsed.cursors : [] }
        : null
    } catch {
      return null
    }
  }
  const scrollToMessage = (id: string): boolean => {
    const list = listRef.current
    if (list === null) return false
    const row = rowOfMessage(list, id)
    if (row === null) return false
    list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top
    return true
  }
  // 进入会话首屏完成后执行一次：锚点在当前页则滚到可视区；否则沿记录的游标从最近到更早最多水合 3 页（先缓存、未命中再请求），
  // 找到即停；仍未找到回落最新底部，不报错、不清空已显示内容。
  const restoreAnchor = async (): Promise<void> => {
    const capturedKey = sessionKeyRef.current
    const anchor = readAnchor()
    if (anchor === null) return
    await nextFrame()
    if (sessionKeyRef.current !== capturedKey) return
    if (scrollToMessage(anchor.messageId)) return
    const cursors = anchor.cursors.slice(-ANCHOR_HYDRATE_PAGES).reverse()
    for (const atCursor of cursors) {
      // 未命中（且离线不可请求）的游标跳过，继续试更早的一页；尝试页数以上面的 3 页为限
      await fetchEarlier(atCursor)
      await nextFrame()
      if (sessionKeyRef.current !== capturedKey) return
      if (scrollToMessage(anchor.messageId)) return
    }
    if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
  }

  useEffect(() => {
    void loadLatest(false)
  }, [activeSessionId, mode, viewPart, hostId])

  // 阅读锚点恢复：首屏（缓存或刷新）上屏后执行一次，不把阅读位置强行跳到底部（除非回落分支）
  useEffect(() => {
    if (items.length === 0 || anchorRestoredRef.current === sessionKey) return
    anchorRestoredRef.current = sessionKey
    void restoreAnchor()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, sessionKey])

  // 响应主进程 feed 推送递增的 feedTick：仅在在线且查看最新分段时单飞+尾合并+300ms 节流刷新
  useEffect(() => {
    if (!online || viewPart !== null || feedTick <= 0) return
    const FEED_THROTTLE_MS = 300
    const runFeedRefresh = (): void => {
      if (!onlineRef.current || viewPartRef.current !== null) return
      if (feedInFlightRef.current) {
        feedPendingTailRef.current = true
        return
      }
      feedInFlightRef.current = true
      feedPendingTailRef.current = false
      lastFeedRefreshAtRef.current = Date.now()
      void loadLatest(mode === 'room').finally(() => {
        feedInFlightRef.current = false
        if (feedPendingTailRef.current && onlineRef.current && viewPartRef.current === null) {
          feedPendingTailRef.current = false
          if (feedThrottleTimerRef.current !== null) window.clearTimeout(feedThrottleTimerRef.current)
          feedThrottleTimerRef.current = window.setTimeout(() => {
            feedThrottleTimerRef.current = null
            runFeedRefresh()
          }, FEED_THROTTLE_MS)
        }
      })
    }

    if (feedInFlightRef.current) {
      feedPendingTailRef.current = true
      return
    }
    const elapsed = Date.now() - lastFeedRefreshAtRef.current
    if (elapsed < FEED_THROTTLE_MS) {
      if (feedThrottleTimerRef.current === null) {
        feedThrottleTimerRef.current = window.setTimeout(() => {
          feedThrottleTimerRef.current = null
          runFeedRefresh()
        }, FEED_THROTTLE_MS - elapsed)
      }
      return
    }
    runFeedRefresh()
  }, [feedTick, online, viewPart, activeSessionId, mode])

  // 恢复在线后与主进程离线队列对账：已补发受理的 queued 行转等待确认并拉取回显，补发被拒的转未发送（不自动重发）
  const wasOnlineRef = useRef(online)
  useEffect(() => {
    const wasOnline = wasOnlineRef.current
    wasOnlineRef.current = online
    if (!online || wasOnline) return
    let cancelled = false
    const list = window.dshPixel?.offlineListQueue
    if (!list) return
    const tick = async (): Promise<void> => {
      const queue = await list().catch(() => [])
      if (cancelled) return
      setOutbox((prev) => reconcileQueuedWithQueue(prev, queue))
      void loadLatest(false)
    }
    const timers = [800, 2000, 5000].map((ms) => window.setTimeout(() => void tick(), ms))
    return () => {
      cancelled = true
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [online, targetId, sessionId, mode])

  // 失败回退 / 队列回收回填（pixel-office-chat-draft）：订阅草稿变更，只回填当前会话键与 draftRecord 正记着的那个会话键——
  // 组件不带 key、切会话复用同一实例（PixelShell），切走期间后台失败的回退也要同步到记着的键，否则切回时会被内存里的旧串盖掉；
  // 其它会话的回退不影响本输入框
  useEffect(
    () =>
      subscribeChatDraftChanges((key) => {
        setDraftRecord((prev) => (key === draftKey || prev.key === key ? { key, text: readChatDraft(key).text } : prev))
      }),
    [draftKey]
  )

  // 失败的纯文字排队行回收（pixel-office-chat-draft）：挂载时与在线期间每 1.5 秒读一次离线队列——先清掉队列里已不存在行的映射，
  // 再把 failed 且无附件的纯文字行从队列移除并把文字退回对应会话草稿（offlineRemoveQueueItem 返回 true 才回填，避免与手动重试
  // 并发时把用户刚重试的内容改回草稿）；只复用既有 offlineListQueue / offlineRemoveQueueItem，不新增 IPC；卸载时清理
  useEffect(() => {
    if (!online) return
    const list = window.dshPixel?.offlineListQueue
    if (!list) return
    let cancelled = false
    const tick = async (): Promise<void> => {
      // 实现评审 R1（N1）：读取失败（抛异常 / 返回非数组）跳过本轮——不能当成空队列，否则 prune 会清光 localId→草稿键映射，
      // 之后失败的纯文字行就退不回草稿；下一轮读取成功再继续
      const queue = await list().catch(() => null)
      if (cancelled || !Array.isArray(queue)) return
      pruneQueuedDraftKeys(hostId, queue.map((row) => row.localId))
      const removed = await consumeFailedQueuedTextRows(hostId, queue, (id) => window.dshPixel?.offlineRemoveQueueItem?.(id) ?? Promise.resolve(false))
      if (cancelled || removed.length === 0) return
      setOutbox((prev) => prev.filter((e) => !removed.includes(e.localId)))
      setErrorBanner(s.offlineQueueFailed)
    }
    void tick()
    const timer = window.setInterval(() => void tick(), 1500)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [online, hostId, s])

  const loadEarlier = async (): Promise<void> => {
    if (cursor === null) return
    // 先读缓存再请求；成功加载的游标记入本会话记录（最多 5 个）供锚点水合
    if (await fetchEarlier(cursor)) {
      earlierCursorsRef.current = [...earlierCursorsRef.current, cursor].slice(-ANCHOR_CURSORS_MAX)
    }
  }

  const dispatchSend = async (entry: OutboxEntry, draftKeyForRestore: string, allowDraftRestore: boolean, hasAttachmentsAtSend: boolean): Promise<void> => {
    const pending = pendingAttachments
    // 纯文字失败退回草稿（pixel-office-chat-draft）：允许回退、发送时无附件、行上没有附件名且正文非空——移除本地行（不标未发送）、
    // 文字与待复用 requestId 退回该会话草稿（已打开的会话经订阅立即回填），横幅与失败音照旧；带附件的失败行保持「未发送」可重试
    const returnTextToDraft = (reason?: string): boolean => {
      if (!allowDraftRestore || hasAttachmentsAtSend || (entry.attachmentNames?.length ?? 0) > 0 || entry.text.trim().length === 0) return false
      setOutbox((prev) => prev.filter((e) => e.localId !== entry.localId))
      restoreChatDraft(draftKeyForRestore, entry.text, entry.requestId)
      setErrorBanner(errorForReason(reason))
      onSendFailure?.()
      return true
    }
    if (!online) {
      // 离线（electron-offline-first）：文字与待发送附件（可能为空）一起进本地队列；入队被拒或没有入队通道时移除临时行，
      // 输入文字与草稿（连同待复用 requestId）原样保留、不新增排队行、不写映射，横幅提示（不触发发送失败音）；
      // 不把文字硬写回输入框——它本来就还在输入框 / 草稿里，等待期间用户继续输入的内容也不被覆盖。
      // 实现评审 R1（B2）：入队在途标记在 finally 清（成功 / 被拒 / 通道抛异常都清），之后该会话才能发下一条。
      // 实现评审 R2（NIT3）：通道抛异常按入队失败处理——移除临时行、保留输入与草稿、横幅提示，不留永久「发送中」行
      try {
        let res: Awaited<ReturnType<NonNullable<typeof window.dshPixel.offlineEnqueue>>> | undefined
        try {
          res = await window.dshPixel?.offlineEnqueue?.({
            localId: entry.localId,
            targetId: mode === 'room' ? targetId : activeSessionId,
            mode,
            requestId: entry.requestId,
            text: entry.text,
            ...(pending.length > 0 ? { attachments: pending } : {})
          })
        } catch {
          res = undefined
        }
        if (res === undefined || !res.ok) {
          setOutbox((prev) => prev.filter((e) => e.localId !== entry.localId))
          setErrorBanner(res === undefined ? s.offlineQueueFailed : res.reason === 'limit' ? s.offlineQueueFull : s.offlineQueueFailed)
          return
        }
        // 入队成功：这条文字从此属于队列——该会话草稿仍是刚发出的文字才清掉（用户已另起一段就保留），并记下映射供补发失败时回填
        if (readChatDraft(draftKeyForRestore).text.trim() === entry.text) {
          clearChatDraft(draftKeyForRestore)
          setDraftRecord((prev) => (prev.key === draftKeyForRestore ? { key: prev.key, text: '' } : prev))
        }
        setPendingAttachments([])
        rememberQueuedDraftKey(hostId, entry.localId, draftKeyForRestore)
        setOutbox((prev) =>
          prev.map((e) =>
            e.localId === entry.localId ? { ...e, status: 'queued', attachmentNames: pending.map((a) => a.name) } : e
          )
        )
      } finally {
        enqueueingRef.current.delete(draftKeyForRestore)
      }
      return
    }
    const call = window.dshPixel?.call
    if (!call) {
      if (returnTextToDraft('offline')) return
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, 'offline') : e)))
      onSendFailure?.()
      return
    }
    if (busy) {
      const res = await call('steer', { sessionId: activeSessionId, text: entry.text })
      if (res.ok) {
        setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxAwaiting(e) : e)))
        void loadLatest(mode === 'room')
      } else {
        if (returnTextToDraft(res.reason)) return
        setErrorBanner(errorForReason(res.reason))
        setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, res.reason ?? 'error') : e)))
        onSendFailure?.()
      }
      return
    }
    // 离线选的附件在恢复在线后发送（electron-offline-first）：发送前经 stage-image / stage-file 上传取附件 id，
    // 成功后随 payload.images / files 提交；上传失败则该行标未发送并保留待发送附件栏，可重试
    const pendingImages: string[] = []
    const pendingFiles: string[] = []
    for (const att of pending) {
      const staged =
        att.kind === 'image'
          ? await call('stage-image', { mediaType: att.mediaType ?? 'application/octet-stream', data: att.data, name: att.name })
          : await call('stage-file', { name: att.name, data: att.data })
      if (!staged.ok) {
        setErrorBanner(errorForReason(staged.reason))
        setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, staged.reason ?? 'error') : e)))
        return
      }
      const stagedValue = staged.value as { id?: unknown; attachmentId?: unknown } | null | undefined
      const stagedId = stagedValue?.id ?? stagedValue?.attachmentId
      if (typeof stagedId !== 'string' || stagedId === '') {
        setErrorBanner(s.stageMissingId)
        setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, 'error') : e)))
        return
      }
      ;(att.kind === 'image' ? pendingImages : pendingFiles).push(stagedId)
    }
    const payload: Record<string, unknown> = {
      sessionId: mode === 'room' ? targetId : activeSessionId,
      text: entry.text,
      requestId: entry.requestId
    }
    if (stagedImages.length + pendingImages.length > 0) {
      payload.images = [...pendingImages, ...stagedImages]
      setStagedImages([])
    }
    if (stagedFiles.length + pendingFiles.length > 0) {
      payload.files = [...pendingFiles, ...stagedFiles]
      setStagedFiles([])
    }
    const res = await call('send', payload)
    if (res.ok) {
      setPendingAttachments([])
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxAwaiting(e) : e)))
      void loadLatest(mode === 'room')
    } else {
      if (returnTextToDraft(res.reason)) return
      // 失败原因只存结构化 reason（与 steer 分支一致），不存主进程的固定哨兵文本
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, res.reason) : e)))
      onSendFailure?.()
    }
  }

  const handleSend = (): void => {
    const text = draft.trim()
    if (text.length === 0 || readOnly) return
    // 实现评审 R1（B2）：入队在途时忽略再次发送，必须在创建 outbox 行与 dispatchSend 之前拦截——否则连点会入队两条
    // （requestId 不同，联网后两条都发出）；在途标记在 dispatchSend 离线分支的 finally 里清。
    // 实现评审 R2（NIT2）：不看 online——入队途中恰好恢复在线再点一次，不拦截就会走在线分支再发一份
    if (enqueueingRef.current.has(draftKey)) return
    // 新消息只进当前段：在旧分段视图里发送时先回到最新段，随后的拉取才能看到这条消息
    if (viewPartRef.current !== null) setViewPart(null)
    // 待复用 requestId（pixel-office-chat-draft）：失败退回的草稿没编辑过（当前输入与存下的草稿一致）就重发时复用原值，
    // 否则按新消息生成——未编辑文字只投递一次，编辑过的文字不会被当成同一条
    const stored = readChatDraft(draftKey)
    const requestId = stored.requestId !== undefined && stored.text.trim() === text ? stored.requestId : nextRequestId()
    // 发送前锁定是否带附件：staged / 待发送附件任一非空（发送后 staged 数组会被清空，失败分支只能靠这个锁定值判断能否退回草稿）
    const hasAttachmentsAtSend = stagedImages.length + stagedFiles.length + pendingAttachments.length > 0
    const entry = createOutboxEntry(nextRequestId(), requestId, text, items)
    setOutbox((prev) => [...prev, entry])
    attachmentsAtSendRef.current.set(entry.localId, hasAttachmentsAtSend)
    if (online) {
      // 在线：发送后输入框立即清空（pixel-office-send-failure），该会话草稿一并清除
      clearChatDraft(draftKey)
      setDraft('')
      void dispatchSend(entry, draftKey, true, hasAttachmentsAtSend)
      return
    }
    // 离线：输入与草稿先留着，等 offlineEnqueue 的结果再清（被拒则完整保留，见 dispatchSend）
    enqueueingRef.current.add(draftKey)
    void dispatchSend(entry, draftKey, true, hasAttachmentsAtSend)
  }

  const handleRetry = (localId: string): void => {
    // 重试的行在 setState 回调里取出：用持有对象记下，避开「声明即赋值」被控制流收窄成 null
    const holder: { entry: OutboxEntry | null } = { entry: null }
    setOutbox((prev) =>
      prev.map((e) => {
        if (e.localId !== localId) return e
        const next = startOutboxRetry(e)
        if (next !== null) holder.entry = next
        return next ?? e
      })
    )
    // 手动重试只针对仍保留的失败行（带附件的行）：不退回草稿，按本地记下的附件标记走同一条分发路径
    const retriedEntry = holder.entry
    if (retriedEntry === null) return
    const viaDispatch = (): void => void dispatchSend(retriedEntry, draftKey, false, attachmentsAtSendRef.current.get(retriedEntry.localId) ?? false)
    // R1 返工（铁匠 B1）：离线重试优先复用队列里已有的那一行（主进程把它标回 queued，附件元数据不动）。
    // enqueueSend 改普通 INSERT 后，沿用原 localId 再 offlineEnqueue 会主键冲突必败；接口缺失再回退原分发路径。
    // 返回 false / 抛错：先查 offlineListQueue 里这一行的状态——queued / sending 直接复用，failed 再请主进程重试一次，只有 absent 才回退入队（见下）。在线保持原样。
    const retryQueueItem = online ? undefined : window.dshPixel?.offlineRetryQueueItem?.bind(window.dshPixel)
    if (retryQueueItem === undefined) {
      viaDispatch()
      return
    }
    const markRequeued = (): void =>
      setOutbox((prev) => prev.map((e) => (e.localId === retriedEntry.localId ? { ...e, status: 'queued', error: null } : e)))
    void retryQueueItem(retriedEntry.localId)
      .catch((): boolean => false)
      .then(async (reused) => {
        // R2 返工（铁匠 B2）：主进程对已是 queued / sending 的行同样返回 false（状态灯队列先点过重试就会这样）——
        // 这一行其实还在队列里，直接回退会再去 offlineEnqueue 撞主键；先查 offlineListQueue 里这一行的状态再决定
        // 铁匠 R3 跟进（N1）：false 与查列表之间补发可能恰好失败、把队列行变成 failed——行还在队列里，回退入队同样撞主键；
        // 这时再请主进程重试一次，仍不行且这一行也没回到排队，就把本地行标回未发送（保留行与附件名、不弹横幅），等用户或状态灯再试
        if (reused) {
          markRequeued()
          return
        }
        const state = await offlineQueueRowState(retriedEntry.localId)
        if (state === 'absent') {
          viaDispatch()
          return
        }
        if (state === 'failed' && !(await retryQueueItem(retriedEntry.localId).catch((): boolean => false))) {
          // 查列表与二次重试之间，状态灯可能已把这一行标回 queued：再查一次，还在队列里就按排队显示，不误报未发送
          const after = await offlineQueueRowState(retriedEntry.localId)
          if (after !== 'queued' && after !== 'sending') {
            setOutbox((prev) => prev.map((e) => (e.localId === retriedEntry.localId ? markOutboxFailed(e, 'offline') : e)))
            return
          }
        }
        markRequeued()
      })
  }

  const handleRemoveOutbox = (localId: string): void => {
    setOutbox((prev) => prev.filter((e) => e.localId !== localId))
  }

  const handleNewPart = async (): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call || readOnly || mode !== 'chat') return
    const res = await call('new-part', { botId: targetId, sessionId: activeSessionId })
    const value = (res.ok ? res.value : null) as { sessionId?: string } | null
    if (value?.sessionId) {
      setViewPart(null)
      setActiveSessionId(value.sessionId)
      return
    }
    // 远端不认 new-part 时回退旧端点 bot-new-part。主进程只把「Unknown endpoint」归类为
    // reason 'unsupported' 并返回固定哨兵文本，所以这里只认 reason，不匹配 error 文本。
    if (!res.ok && res.reason === 'unsupported') {
      const legacy = await call('bot-new-part', { botId: targetId })
      const lv = (legacy.ok ? legacy.value : null) as { sessionId?: string } | null
      if (lv?.sessionId) {
        setViewPart(null)
        setActiveSessionId(lv.sessionId)
      }
    }
  }

  const openStats = async (): Promise<void> => {
    setDrawer('stats')
    const res = await window.dshPixel?.call('run-stats', { botId: targetId })
    if (res?.ok) setStats(decodeRunStats(res.value))
  }

  const openExchange = async (): Promise<void> => {
    setDrawer('exchange')
    const res = await window.dshPixel?.call('exchange', {})
    if (res?.ok) setExchanges(decodeExchanges(res.value))
  }

  return (
    <div class="pixel-chat" data-testid="pixel-chat" data-mode={mode}>
      <header class="pixel-chat__header">
        <h2 class="pixel-chat__title">{title}</h2>
        {mode === 'chat' && (
          <div class="pixel-chat__tools">
            {models.length > 0 && (
              <select
                aria-label={m.cmdBarModel}
                value={botModel}
                disabled={readOnly}
                data-testid="chat-cmdbar-model"
                onChange={async (e) => {
                  const nextModel = (e.target as HTMLSelectElement).value
                  if (!nextModel) return
                  const res = await window.dshPixel?.call('update-bot', { id: targetId, model: nextModel })
                  if (res && !res.ok) {
                    setErrorBanner(errorForReason(res.reason))
                  }
                }}
              >
                <option value="">{m.cmdBarModel}</option>
                {models.map((mod) => (
                  <option key={mod.ref} value={mod.ref}>
                    {mod.name ?? mod.ref}
                  </option>
                ))}
              </select>
            )}
            {effortOptions.length > 0 && (
              <select
                aria-label={m.cmdBarEffort}
                value={botEffort}
                disabled={readOnly}
                data-testid="chat-cmdbar-effort"
                onChange={async (e) => {
                  const nextEffort = (e.target as HTMLSelectElement).value
                  const res = await window.dshPixel?.call('update-bot', { id: targetId, effort: nextEffort || null })
                  if (res && !res.ok) {
                    setErrorBanner(errorForReason(res.reason))
                  }
                }}
              >
                <option value="">{m.cmdBarDefaultEffort}</option>
                {effortOptions.map((ef) => (
                  <option key={ef.id} value={ef.id}>
                    {ef.name ?? ef.id}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              aria-label={m.cmdBarRefreshModels}
              data-testid="chat-cmdbar-refresh-models"
              onClick={async () => {
                // 主进程在 models {} 成功后自动记录 modelsKey 并静默补一次带 models 的 state，渲染层不自发 state
                await window.dshPixel?.call('models', {})
              }}
            >
              {m.cmdBarRefreshModels}
            </button>
            {earlierParts.length > 0 && (
              <select
                aria-label={s.partLabel(0)}
                value={String(viewPart ?? earlierParts.length)}
                onChange={(e) => {
                  const idx = Number((e.target as HTMLSelectElement).value)
                  setViewPart(idx >= earlierParts.length ? null : idx)
                }}
                data-testid="chat-part-select"
              >
                {[...earlierParts, activeSessionId].map((sid, idx) => (
                  <option key={sid} value={String(idx)}>
                    {s.partLabel(idx)}
                  </option>
                ))}
              </select>
            )}
            <button type="button" onClick={() => void handleNewPart()} disabled={readOnly} aria-label={s.newPart} data-testid="chat-new-part">
              {s.newPart}
            </button>
            <button type="button" onClick={() => void openStats()} aria-label={s.stats} data-testid="chat-stats-btn">
              {s.stats}
            </button>
            <button type="button" onClick={() => void openExchange()} aria-label={s.exchange} data-testid="chat-exchange-btn">
              {s.exchange}
            </button>
          </div>
        )}
      </header>

      {drawer === 'stats' && (
        <section class="pixel-chat__drawer" data-testid="chat-stats-drawer">
          <div class="pixel-chat__drawer-bar">
            <strong>{s.stats}</strong>
            <button type="button" onClick={() => setDrawer('none')} aria-label={s.close}>
              {s.close}
            </button>
          </div>
          {stats === null ? (
            <p>{s.statsEmpty}</p>
          ) : (
            <p>
              {stats.turns} / {stats.steps} · {stats.inputTokens + stats.outputTokens} tok
            </p>
          )}
        </section>
      )}

      {drawer === 'exchange' && (
        <section class="pixel-chat__drawer" data-testid="chat-exchange-drawer">
          <div class="pixel-chat__drawer-bar">
            <strong>{s.exchange}</strong>
            <button type="button" onClick={() => setDrawer('none')} aria-label={s.close}>
              {s.close}
            </button>
          </div>
          {exchanges.length === 0 ? (
            <p>{s.exchangeEmpty}</p>
          ) : (
            <ul>
              {exchanges.map((ex) => (
                <li key={ex.id}>
                  {ex.from} → {ex.to}: {ex.text}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

      {drawer === 'side' && (
        <SideChatPanel
          lang={lang}
          sessionId={activeSessionId}
          readOnly={readOnly}
          sessions={sideSessions}
          onCloseDrawer={() => setDrawer('none')}
        />
      )}

      {views.map((v) => (
        <ViewCard key={v.id} lang={lang} title={v.title} view={v.view} />
      ))}

      {errorBanner && (
        <div role="alert" class="pixel-chat__error" data-testid="chat-error-banner">
          {errorBanner}
        </div>
      )}

      {btwCards.map((card) => (
        <div key={card.cardId} class="pixel-chat__btw" data-testid="btw-card">
          <strong>{card.question}</strong>
          <p>{card.answer}</p>
          {!readOnly && (
            <button
              type="button"
              data-testid="btw-delete-btn"
              aria-label={s.remove}
              onClick={async () => {
                const res = await window.dshPixel?.call('btw-delete', buildBtwDeletePayload(activeSessionId, card.cardId))
                if (res?.ok) setBtwCards((prev) => prev.filter((c) => c.cardId !== card.cardId))
              }}
            >
              {s.remove}
            </button>
          )}
        </div>
      ))}

      {downloadStatus && (
        <div class="pixel-chat__download-status" data-testid="chat-download-status">
          {downloadStatus}
        </div>
      )}

      {online && syncFailed && (
        <div class="pixel-chat__sync-failed" role="status" data-testid="chat-sync-failed">
          <span>{items.length > 0 ? s.syncFailed : s.syncFailedNoCache}</span>
          <button type="button" data-testid="chat-sync-retry" aria-label={s.syncRetry} onClick={() => void loadLatest(false)}>
            {s.syncRetry}
          </button>
        </div>
      )}

      <div
        key={sessionKey}
        ref={listRef}
        class="pixel-chat__list"
        data-testid="chat-list"
        tabIndex={-1}
        onScroll={() => {
          const el = listRef.current
          if (el === null) return
          const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 24
          setAtBottom(nearBottom)
          if (nearBottom) setNewBadge(0)
          writeAnchor()
        }}
      >
        <div class="pixel-chat__history-bar">
          {cursor !== null ? (
            <button type="button" onClick={() => void loadEarlier()} data-testid="chat-load-earlier">
              {s.loadEarlier}
            </button>
          ) : (
            items.length > 0 && <span class="pixel-chat__earliest">{s.earliest}</span>
          )}
        </div>

        {loading && items.length === 0 && outbox.length === 0 && (
          <p class="pixel-chat__loading" data-testid="chat-loading">
            {s.loading}
          </p>
        )}
        {!loading && loadedOnce && items.length === 0 && outbox.length === 0 && !syncFailed && (
          <p class="pixel-chat__empty">{s.empty}</p>
        )}

        {items.map((item) => {
          if (item.kind === 'event' || item.kind === 'system') {
            return (
              <div key={item.id} class="pixel-chat__event" data-testid="chat-event-row" data-msg-id={item.id}>
                {formatRoundEvent(item, lang)}
              </div>
            )
          }
          const author = item.kind === 'user' ? s.you : resolveMember(roster, item, lang).name
          const meta = richMeta.get(item.id)
          const firstImage = meta?.imageRefs?.[0]
          const imgUrl = firstImage ? loadedImages.get(firstImage.attachmentId) : undefined
          return (
            <div key={item.id} class={`pixel-chat__row pixel-chat__row--${item.kind}`} data-testid="chat-msg-row" data-msg-id={item.id}>
              <span class="pixel-chat__author">{author}</span>
              <div class="pixel-chat__text">
                <RichMessage
                  lang={lang}
                  text={item.text}
                  mentionRefs={meta?.mentionRefs}
                  toolSteps={meta?.steps}
                  imageDataUrl={imgUrl}
                />
                {firstImage && !imgUrl && (
                  <button
                    type="button"
                    data-testid="chat-load-image-btn"
                    aria-label={s.loadImage}
                    onClick={async () => {
                      setErrorBanner(null)
                      const res = await window.dshPixel?.call('image', {
                        sessionId: activeSessionId,
                        attachmentId: firstImage.attachmentId
                      })
                      if (!res?.ok) {
                        setErrorBanner(errorForReason(res?.reason))
                        return
                      }
                      const val = res.value as { mime?: string; data?: string } | undefined
                      if (val?.data) {
                        const url = `data:${val.mime || firstImage.mime || 'image/png'};base64,${val.data}`
                        setLoadedImages((prev) => new Map(prev).set(firstImage.attachmentId, url))
                      } else {
                        setErrorBanner(s.fileErrorLabels['404'])
                      }
                    }}
                  >
                    {s.loadImage}
                  </button>
                )}
                {meta?.files?.map((f) => (
                  <button
                    key={`${f.sessionId}-${f.seq}-${f.index}`}
                    type="button"
                    data-testid="chat-file-download-btn"
                    aria-label={s.downloadFile}
                    onClick={async () => {
                      setErrorBanner(null)
                      const call = window.dshPixel?.call
                      if (!call) {
                        setErrorBanner(s.fileErrorLabels.network)
                        return
                      }
                      const parts: Uint8Array[] = []
                      let offset = 0
                      let version: string | undefined
                      let mime = 'application/octet-stream'
                      let done = false
                      while (!done) {
                        const payload: Record<string, unknown> = {
                          sessionId: f.sessionId,
                          seq: f.seq,
                          index: f.index,
                          offset
                        }
                        if (version !== undefined) payload.version = version
                        const res = await call('file-download', payload)
                        if (!res.ok) {
                          setErrorBanner(errorForReason(res.reason))
                          return
                        }
                        const val = res.value as {
                          bytes?: string
                          mime?: string
                          version?: string
                          nextOffset?: number
                          done?: boolean
                        }
                        if (val.mime) mime = val.mime
                        if (val.version) version = val.version
                        if (val.bytes) parts.push(base64ToBytes(val.bytes))
                        offset = typeof val.nextOffset === 'number' ? val.nextOffset : offset
                        if (val.done === true) {
                          done = true
                        } else if (parts.length >= 256) {
                          setErrorBanner(s.downloadTooLarge)
                          return
                        }
                      }
                      const total = parts.reduce((sum, p) => sum + p.length, 0)
                      const merged = new Uint8Array(total)
                      let pos = 0
                      for (const p of parts) {
                        merged.set(p, pos)
                        pos += p.length
                      }
                      triggerBrowserDownload(merged, mime, f.name)
                      setDownloadStatus(`${f.name}: ${merged.length}B (${parts.length})`)
                    }}
                  >
                    {s.downloadFile}: {f.name}
                  </button>
                ))}
              </div>
            </div>
          )
        })}

        {outbox.map((entry) => (
          <div key={entry.localId} class={`pixel-chat__row pixel-chat__row--outbox pixel-chat__row--${entry.status}`} data-testid="chat-outbox-row">
            <span class="pixel-chat__author">{s.you}</span>
            <span class="pixel-chat__text">{entry.text}</span>
            {entry.attachmentNames !== undefined && entry.attachmentNames.length > 0 && (
              <span class="pixel-chat__meta" data-testid="chat-outbox-attachments">
                {entry.attachmentNames.join(', ')}
              </span>
            )}
            <span class="pixel-chat__meta">
              {entry.status === 'sending' && s.sending}
              {entry.status === 'awaiting' && s.awaiting}
              {entry.status === 'queued' && APPROVAL_STRINGS[lang].offlineQueued}
              {entry.status === 'failed' && s.failed}
              {entry.status === 'failed' && (
                <button type="button" onClick={() => handleRetry(entry.localId)} data-testid="chat-retry-btn">
                  {s.retry}
                </button>
              )}
              {(entry.status === 'failed' || entry.status === 'awaiting') && (
                <button type="button" onClick={() => handleRemoveOutbox(entry.localId)} data-testid="chat-remove-btn">
                  {s.remove}
                </button>
              )}
            </span>
          </div>
        ))}
      </div>

      {!atBottom && newBadge > 0 && (
        <button
          type="button"
          class="pixel-chat__jump"
          data-testid="chat-jump-bottom"
          onClick={() => {
            if (listRef.current) listRef.current.scrollTop = listRef.current.scrollHeight
            setAtBottom(true)
            setNewBadge(0)
          }}
        >
          {s.newMessages(newBadge)} · {s.jumpBottom}
        </button>
      )}

      <form
        class="pixel-chat__composer"
        onSubmit={(e) => {
          e.preventDefault()
          handleSend()
        }}
      >
        <input
          type="text"
          value={draft}
          disabled={readOnly}
          placeholder={readOnly ? s.readOnlyHint : s.inputPlaceholder}
          aria-label={s.inputPlaceholder}
          onInput={(e) => editDraft((e.target as HTMLInputElement).value)}
          data-testid="chat-input"
        />
        <button
          type="button"
          onClick={() => setDrawer(drawer === 'side' ? 'none' : 'side')}
          aria-label={sideS.title}
          aria-expanded={drawer === 'side'}
          data-testid="chat-side-btn"
        >
          {sideS.title}
        </button>
        {decodeImageLimits(imageLimits ? { imageLimits } : null) !== null && !readOnly && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              style={{ display: 'none' }}
              data-testid="chat-file-input"
              onChange={async (e) => {
                const input = e.target as HTMLInputElement
                const file = input.files?.[0]
                input.value = ''
                if (!file) return
                setErrorBanner(null)
                const call = window.dshPixel?.call
                if (!call) {
                  setErrorBanner(s.fileErrorLabels.network)
                  return
                }
                const bytes = new Uint8Array(await file.arrayBuffer())
                const b64 = bytesToBase64(bytes)
                const isImg = file.type.startsWith('image/')
                if (!online) {
                  // 离线（electron-offline-first）：不上传，转 base64 放入本地待发送列表；
                  // 取消选择（无文件）在上面已返回，不产生任何暂存；单条超过主进程上限即拒绝
                  if (b64.length > OFFLINE_ATTACHMENT_MAX_B64) {
                    setErrorBanner(s.offlineAttachmentTooLarge)
                    return
                  }
                  setPendingAttachments((prev) => [
                    ...prev,
                    { kind: isImg ? 'image' : 'file', name: file.name, ...(isImg ? { mediaType: file.type } : {}), data: b64 }
                  ])
                  return
                }
                const res = isImg
                  ? await call('stage-image', { mediaType: file.type, data: b64, name: file.name })
                  : await call('stage-file', { name: file.name, data: b64 })
                if (!res.ok) {
                  setErrorBanner(errorForReason(res.reason))
                  return
                }
                const val = res.value as { id?: string; attachmentId?: string } | undefined
                const id = val?.id ?? val?.attachmentId
                if (!id) {
                  setErrorBanner(s.stageMissingId)
                  return
                }
                if (isImg) {
                  setStagedImages((prev) => [...prev, id])
                } else {
                  setStagedFiles((prev) => [...prev, id])
                }
              }}
            />
            <button
              type="button"
              aria-label={s.attachFile}
              data-testid="chat-attach-btn"
              onClick={() => fileInputRef.current?.click()}
            >
              +
            </button>
          </>
        )}
        {stagedImages.length + stagedFiles.length + pendingAttachments.length > 0 && (
          <span data-testid="chat-staged-status">
            {s.stagedCount(stagedImages.length + stagedFiles.length + pendingAttachments.length)}
            {pendingAttachments.length > 0 && (
              <span data-testid="chat-pending-attachments">
                {' · '}
                {s.pendingAttachments}: {pendingAttachments.map((a) => a.name).join(', ')}
              </span>
            )}
          </span>
        )}
        <button
          type="submit"
          disabled={readOnly || draft.trim().length === 0}
          aria-label={busy ? s.steerSend : s.send}
          data-testid="chat-send-btn"
          data-steer={busy && !readOnly ? '1' : '0'}
        >
          {busy ? s.steerSend : s.send}
        </button>
      </form>
    </div>
  )
}
