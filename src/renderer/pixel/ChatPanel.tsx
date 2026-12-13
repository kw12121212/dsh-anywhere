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
  resolveMember,
  startOutboxRetry,
  type ChatItem,
  type ChatMode,
  type ExchangeRecord,
  type OutboxEntry,
  type RosterMember,
  type RunStatsSummary
} from './chat'
import { CHAT_STRINGS, SIDE_CHAT_STRINGS } from './i18n'
import { RichMessage, type ToolStep } from './RichMessage'
import { SideChatPanel } from './SideChatPanel'
import { ViewCard } from './ViewCard'
import {
  canSteerWhenBusy,
  decodeImageLimits,
  splitMentionSegments,
  type ImageLimits,
  type MentionRef
} from './chat-interaction'
import { downloadInChunks } from './chat-rich'
import { buildBtwDeletePayload, decodeBtwCard, type BtwCard, type SideChatSession } from './side-chat'
import type { Lang } from './status'

interface RichItemMeta {
  toolSteps?: readonly ToolStep[]
  imagePath?: string
  fileDownload?: { path: string; name: string; size: number }
  sandboxHtml?: string
  mentions?: readonly MentionRef[]
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64)
  const out = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i)
  return out
}

export interface ChatPanelProps {
  lang: Lang
  mode: ChatMode
  targetId: string
  title: string
  readOnly: boolean
  roster: ReadonlyMap<string, RosterMember>
  parts?: readonly string[]
  imageLimits?: ImageLimits | null
  busy?: boolean
  sideSessions?: readonly SideChatSession[]
  views?: ReadonlyArray<{ id: string; title?: string; view: unknown }>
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
  title,
  readOnly,
  roster,
  parts = [],
  imageLimits = null,
  busy = false,
  sideSessions = [],
  views = []
}: ChatPanelProps): preact.JSX.Element {
  const s = CHAT_STRINGS[lang]
  const sideS = SIDE_CHAT_STRINGS[lang]
  const [activeSessionId, setActiveSessionId] = useState(targetId)
  const [downloadStatus, setDownloadStatus] = useState<string | null>(null)
  const [items, setItems] = useState<readonly ChatItem[]>([])
  const [richMeta, setRichMeta] = useState<ReadonlyMap<string, RichItemMeta>>(new Map())
  const [loadedImages, setLoadedImages] = useState<ReadonlyMap<string, string>>(new Map())
  const [pageViews, setPageViews] = useState<ReadonlyArray<{ id: string; title?: string; view: unknown }>>([])
  const [btwCards, setBtwCards] = useState<readonly BtwCard[]>([])
  const [cursor, setCursor] = useState<unknown | null>(null)
  const [outbox, setOutbox] = useState<readonly OutboxEntry[]>([])
  const [draft, setDraft] = useState('')
  const [atBottom, setAtBottom] = useState(true)
  const [newBadge, setNewBadge] = useState(0)
  const [drawer, setDrawer] = useState<Drawer>('none')
  const [stats, setStats] = useState<RunStatsSummary | null>(null)
  const [exchanges, setExchanges] = useState<readonly ExchangeRecord[]>([])
  const tipRef = useRef<Record<string, unknown> | null>(null)
  const listRef = useRef<HTMLDivElement | null>(null)
  const prevLenRef = useRef(0)

  useEffect(() => {
    setActiveSessionId(targetId)
    setItems([])
    setCursor(null)
    setOutbox([])
    setNewBadge(0)
    setDrawer('none')
    tipRef.current = null
    prevLenRef.current = 0
  }, [targetId, mode])

  const loadLatest = async (useTip: boolean): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call) return
    const endpoint = mode === 'room' ? 'room-chat' : 'chat'
    const payload: Record<string, unknown> =
      mode === 'room'
        ? useTip && tipRef.current !== null
          ? { roomId: targetId, after: tipRef.current }
          : { roomId: targetId }
        : { sessionId: activeSessionId }
    const res = await call(endpoint, payload)
    if (!res.ok) return
    const page = decodeChatPage(res.value)
    const rawVal = res.value as Record<string, unknown> | null
    const rawMsgs = Array.isArray(rawVal?.messages) ? rawVal.messages : Array.isArray(rawVal?.items) ? rawVal.items : []
    const nextMeta = new Map<string, RichItemMeta>()
    for (let i = 0; i < rawMsgs.length; i += 1) {
      const m = rawMsgs[i] as Record<string, unknown> | null
      const id = typeof m?.id === 'string' ? m.id : page.items[i]?.id
      if (!m || !id) continue
      const meta: RichItemMeta = {}
      if (Array.isArray(m.toolSteps)) meta.toolSteps = m.toolSteps as ToolStep[]
      if (typeof m.imagePath === 'string') meta.imagePath = m.imagePath
      if (m.fileDownload && typeof m.fileDownload === 'object') {
        meta.fileDownload = m.fileDownload as { path: string; name: string; size: number }
      }
      if (typeof m.sandboxHtml === 'string') meta.sandboxHtml = m.sandboxHtml
      if (Array.isArray(m.mentions)) meta.mentions = m.mentions as MentionRef[]
      if (Object.keys(meta).length > 0) nextMeta.set(id, meta)
    }
    setRichMeta(nextMeta)
    if (Array.isArray(rawVal?.views)) {
      setPageViews(rawVal.views as ReadonlyArray<{ id: string; title?: string; view: unknown }>)
    }
    if (Array.isArray(rawVal?.btwCards)) {
      const decoded = rawVal.btwCards.map((c) => decodeBtwCard(c)).filter((c): c is BtwCard => c !== null)
      setBtwCards(decoded)
    }
    if (page.tip !== null) tipRef.current = page.tip
    if (!page.incremental) setCursor(page.cursor)
    setItems((prev) => {
      const next = mode === 'room' ? applyRoomRefresh(prev, page) : page.items
      setNewBadge((badge) => computeNewMessageBadge(prevLenRef.current, next.length, atBottom, badge))
      prevLenRef.current = next.length
      setOutbox((cur) => reconcileOutbox(cur, next, mode))
      return next
    })
  }

  useEffect(() => {
    void loadLatest(false)
  }, [activeSessionId, mode])

  const loadEarlier = async (): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call || cursor === null) return
    const endpoint = mode === 'room' ? 'room-chat' : 'chat'
    const payload: Record<string, unknown> =
      mode === 'room' ? { roomId: targetId, cursor } : { sessionId: activeSessionId, cursor }
    const res = await call(endpoint, payload)
    if (!res.ok) return
    const page = decodeChatPage(res.value)
    setCursor(page.cursor)
    setItems((prev) => mergeEarlierPage(prev, page.items))
  }

  const dispatchSend = async (entry: OutboxEntry): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call) {
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, 'offline') : e)))
      return
    }
    const payload: Record<string, unknown> =
      mode === 'room'
        ? { roomId: targetId, text: entry.text, requestId: entry.requestId }
        : { sessionId: activeSessionId, text: entry.text, requestId: entry.requestId }
    const res = await call('send', payload)
    if (res.ok) {
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxAwaiting(e) : e)))
      void loadLatest(mode === 'room')
    } else {
      setOutbox((prev) => prev.map((e) => (e.localId === entry.localId ? markOutboxFailed(e, res.error ?? res.reason ?? 'error') : e)))
    }
  }

  const handleSend = (): void => {
    const text = draft.trim()
    if (text.length === 0 || readOnly) return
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
      setActiveSessionId(value.sessionId)
      return
    }
    if (!res.ok && res.error?.includes('Unknown endpoint')) {
      const legacy = await call('bot-new-part', { botId: targetId })
      const lv = (legacy.ok ? legacy.value : null) as { sessionId?: string } | null
      if (lv?.sessionId) setActiveSessionId(lv.sessionId)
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

  const partOptions = useMemo(() => (parts.length > 0 ? parts : [activeSessionId]), [parts, activeSessionId])

  return (
    <div class="pixel-chat" data-testid="pixel-chat" data-mode={mode}>
      <header class="pixel-chat__header">
        <h2 class="pixel-chat__title">{title}</h2>
        {mode === 'chat' && (
          <div class="pixel-chat__tools">
            {partOptions.length > 1 && (
              <select
                aria-label={s.partLabel(0)}
                value={activeSessionId}
                onChange={(e) => setActiveSessionId((e.target as HTMLSelectElement).value)}
                data-testid="chat-part-select"
              >
                {partOptions.map((sid, idx) => (
                  <option key={sid} value={sid}>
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

      {[...views, ...pageViews].map((v) => (
        <ViewCard key={v.id} lang={lang} title={v.title} view={v.view} />
      ))}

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
          const mentions: readonly MentionRef[] = meta?.mentions ?? []
          const segments = splitMentionSegments(item.text, mentions)
          const hasMentions = segments.some((seg) => seg.mention)
          const imgUrl = meta?.imagePath ? loadedImages.get(meta.imagePath) : undefined
          return (
            <div key={item.id} class={`pixel-chat__row pixel-chat__row--${item.kind}`} data-testid="chat-msg-row">
              <span class="pixel-chat__author">{author}</span>
              <div class="pixel-chat__text">
                {hasMentions && (
                  <div class="pixel-chat__mentions" aria-label={s.mentionsLabel}>
                    {segments
                      .filter((seg) => seg.mention)
                      .map((seg, si) => (
                        <span key={si} class="pixel-chat__mention" data-testid="chat-mention" data-bot-id={seg.botId}>
                          {seg.text}
                        </span>
                      ))}
                  </div>
                )}
                <RichMessage
                  lang={lang}
                  text={item.text}
                  toolSteps={meta?.toolSteps}
                  imageDataUrl={imgUrl}
                  sandboxHtml={meta?.sandboxHtml}
                />
                {meta?.imagePath && !imgUrl && (
                  <button
                    type="button"
                    data-testid="chat-load-image-btn"
                    aria-label={s.loadImage}
                    onClick={async () => {
                      const res = await window.dshPixel?.fetchFile?.(meta.imagePath!)
                      if (res?.ok) {
                        const url = `data:${res.mime || 'image/png'};base64,${res.base64}`
                        setLoadedImages((prev) => new Map(prev).set(meta.imagePath!, url))
                      }
                    }}
                  >
                    {s.loadImage}
                  </button>
                )}
                {meta?.fileDownload && (
                  <button
                    type="button"
                    data-testid="chat-file-download-btn"
                    aria-label={s.downloadFile}
                    onClick={async () => {
                      const fd = meta.fileDownload!
                      const res = await window.dshPixel?.fetchFile?.(fd.path)
                      if (res?.ok) {
                        const raw = base64ToBytes(res.base64)
                        let chunks = 0
                        const merged = await downloadInChunks(raw.length, async (start, end) => {
                          chunks += 1
                          return raw.slice(start, end)
                        })
                        setDownloadStatus(`${fd.name}: ${merged.length}B / ${chunks} chunks`)
                      }
                    }}
                  >
                    {s.downloadFile}: {meta.fileDownload.name}
                  </button>
                )}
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
          <button
            type="button"
            aria-label={s.attachFile}
            data-testid="chat-attach-btn"
            onClick={() => {
              void downloadInChunks(0, async () => new Uint8Array(0)).then(() => setDownloadStatus('ready'))
            }}
          >
            +
          </button>
        )}
        <button
          type="submit"
          disabled={readOnly || draft.trim().length === 0}
          aria-label={s.send}
          data-testid="chat-send-btn"
          data-steer={canSteerWhenBusy(busy ? { work: { bots: { [targetId]: {} } } } : null) && !readOnly ? '1' : '0'}
        >
          {s.send}
        </button>
      </form>
    </div>
  )
}
