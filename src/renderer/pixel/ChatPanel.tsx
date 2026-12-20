// 像素办公室聊天骨架组件（electron-office-chat-core）：私聊与房间共用同一套组件。
// 纯文本消息、历史分页、chat-outbox 发送语义、轮次事件系统行、分段切换与新建分段、运行统计与 Bot 间消息。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import {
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
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null)
  const [errorBanner, setErrorBanner] = useState<string | null>(null)
  const [stagedImages, setStagedImages] = useState<readonly string[]>([])
  const [stagedFiles, setStagedFiles] = useState<readonly string[]>([])
  const [items, setItems] = useState<readonly ChatItem[]>([])
  const [richMeta, setRichMeta] = useState<ReadonlyMap<string, RichItemMeta>>(new Map())
  const [loadedImages, setLoadedImages] = useState<ReadonlyMap<string, string>>(new Map())
  const [btwCards, setBtwCards] = useState<readonly BtwCard[]>([])
  const [cursor, setCursor] = useState<unknown | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const errorForReason = (reason?: string): string => (reason && s.reasonLabels[reason]) || s.unknownError
  const [outbox, setOutbox] = useState<readonly OutboxEntry[]>([])
  const [draft, setDraft] = useState('')
  const [atBottom, setAtBottom] = useState(true)
  const atBottomRef = useRef(true)
  atBottomRef.current = atBottom
  const [newBadge, setNewBadge] = useState(0)
  const [drawer, setDrawer] = useState<Drawer>('none')
  const [stats, setStats] = useState<RunStatsSummary | null>(null)
  const [exchanges, setExchanges] = useState<readonly ExchangeRecord[]>([])
  const tipRef = useRef<Record<string, unknown> | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const prevLenRef = useRef(0)
  const sessionKeyRef = useRef(sessionKey)
  sessionKeyRef.current = sessionKey
  const loadGenRef = useRef(0)
  const feedInFlightRef = useRef(false)
  const feedPendingTailRef = useRef(false)
  const lastFeedRefreshAtRef = useRef(0)
  const feedThrottleTimerRef = useRef<number | null>(null)
  const onlineRef = useRef(online)
  onlineRef.current = online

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
  }, [targetId, sessionId, mode])

  const loadLatest = async (useTip: boolean): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call) return
    const capturedKey = sessionKeyRef.current
    const capturedGen = loadGenRef.current
    const capturedViewPart = viewPartRef.current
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
    const res = await call(endpoint, payload)
    if (!res.ok) return
    // 过时响应守卫：会话已切换或已切到其他分段时丢弃晚归结果
    if (sessionKeyRef.current !== capturedKey || loadGenRef.current !== capturedGen || viewPartRef.current !== capturedViewPart) {
      return
    }
    const page = decodeChatPage(res.value)
    const rawVal = res.value as Record<string, unknown> | null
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
      const next = mode === 'room' ? applyRoomRefresh(prev, page) : page.items
      setNewBadge((badge) => computeNewMessageBadge(prevLenRef.current, next.length, atBottomRef.current, badge))
      prevLenRef.current = next.length
      setOutbox((cur) => reconcileOutbox(cur, next, mode))
      return next
    })
  }

  useEffect(() => {
    void loadLatest(false)
  }, [activeSessionId, mode, viewPart])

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

  const loadEarlier = async (): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call || cursor === null) return
    const endpoint = mode === 'room' ? 'room-chat' : 'chat'
    const payload: Record<string, unknown> =
      mode === 'room' ? { roomId: targetId, cursor } : { botId: targetId, cursor }
    const res = await call(endpoint, payload)
    if (!res.ok) return
    const page = decodeChatPage(res.value)
    setCursor(page.cursor)
    setItems((prev) => mergeEarlierPage(prev, page.items))
  }

  const dispatchSend = async (entry: OutboxEntry): Promise<void> => {
    if (!online) {
      await window.dshPixel?.offlineEnqueue?.({
        localId: entry.localId,
        targetId: mode === 'room' ? targetId : activeSessionId,
        mode,
        requestId: entry.requestId,
        text: entry.text
      })
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? { ...e, status: 'queued' } : e)))
      return
    }
    const call = window.dshPixel?.call
    if (!call) {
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
        setErrorBanner(errorForReason(res.reason))
        setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, res.reason ?? 'error') : e)))
        onSendFailure?.()
      }
      return
    }
    const payload: Record<string, unknown> = {
      sessionId: mode === 'room' ? targetId : activeSessionId,
      text: entry.text,
      requestId: entry.requestId
    }
    if (stagedImages.length > 0) {
      payload.images = [...stagedImages]
      setStagedImages([])
    }
    if (stagedFiles.length > 0) {
      payload.files = [...stagedFiles]
      setStagedFiles([])
    }
    const res = await call('send', payload)
    if (res.ok) {
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxAwaiting(e) : e)))
      void loadLatest(mode === 'room')
    } else {
      // 失败原因只存结构化 reason（与 steer 分支一致），不存主进程的固定哨兵文本
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, res.reason) : e)))
      onSendFailure?.()
    }
  }

  const handleSend = (): void => {
    const text = draft.trim()
    if (text.length === 0 || readOnly) return
    // 新消息只进当前段：在旧分段视图里发送时先回到最新段，随后的拉取才能看到这条消息
    if (viewPartRef.current !== null) setViewPart(null)
    // 发送后输入框立即清空（pixel-office-send-failure）
    setDraft('')
    const id = nextRequestId()
    const entry = createOutboxEntry(id, id, text, items)
    setOutbox((prev) => [...prev, entry])
    void dispatchSend(entry)
  }

  const handleRetry = (localId: string): void => {
    let retried: OutboxEntry | null = null
    setOutbox((prev) =>
      prev.map((e) => {
        if (e.localId !== localId) return e
        const next = startOutboxRetry(e)
        if (next !== null) retried = next
        return next ?? e
      })
    )
    if (retried !== null) void dispatchSend(retried)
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

      <div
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

        {items.length === 0 && outbox.length === 0 && <p class="pixel-chat__empty">{s.empty}</p>}

        {items.map((item) => {
          if (item.kind === 'event' || item.kind === 'system') {
            return (
              <div key={item.id} class="pixel-chat__event" data-testid="chat-event-row">
                {formatRoundEvent(item, lang)}
              </div>
            )
          }
          const author = item.kind === 'user' ? s.you : resolveMember(roster, item, lang).name
          const meta = richMeta.get(item.id)
          const firstImage = meta?.imageRefs?.[0]
          const imgUrl = firstImage ? loadedImages.get(firstImage.attachmentId) : undefined
          return (
            <div key={item.id} class={`pixel-chat__row pixel-chat__row--${item.kind}`} data-testid="chat-msg-row">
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
          onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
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
        {stagedImages.length + stagedFiles.length > 0 && (
          <span data-testid="chat-staged-status">{s.stagedCount(stagedImages.length + stagedFiles.length)}</span>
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
