// 像素办公室 Side chat 旁路面板（electron-office-side-chat）：
// 支持 side-new、side-ask、side-cancel、side-close；只读宿主禁用写入口。
import { useState } from 'preact/hooks'
import { SIDE_CHAT_STRINGS } from './i18n'
import {
  buildSideAskPayload,
  buildSideCancelPayload,
  buildSideClosePayload,
  buildSideNewPayload,
  type SideChatSession
} from './side-chat'
import type { Lang } from './status'

export interface SideChatPanelProps {
  lang: Lang
  sessionId: string
  readOnly: boolean
  sessions: readonly SideChatSession[]
  onCloseDrawer(): void
}

export function SideChatPanel({ lang, sessionId, readOnly, sessions, onCloseDrawer }: SideChatPanelProps): preact.JSX.Element {
  const s = SIDE_CHAT_STRINGS[lang]
  const [localSessions, setLocalSessions] = useState<readonly SideChatSession[]>(sessions)
  const allSessions = localSessions.length > 0 ? localSessions : sessions
  const [activeChatId, setActiveChatId] = useState<string | null>(allSessions[0]?.chatId ?? null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)

  const current = allSessions.find((c) => c.chatId === activeChatId) ?? allSessions[0] ?? null

  const handleNew = async (): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call || readOnly) return
    setError(null)
    const res = await call('side-new', buildSideNewPayload(sessionId))
    if (!res.ok) {
      setError(res.error ?? res.reason ?? 'error')
      return
    }
    const chatId = (res.value as { chatId?: string } | undefined)?.chatId
    if (chatId) {
      setActiveChatId(chatId)
      setLocalSessions((prev) => (prev.some((c) => c.chatId === chatId) ? prev : [...prev, { chatId, sessionId, entries: [] }]))
    }
  }

  const handleAsk = async (): Promise<void> => {
    const call = window.dshPixel?.call
    const text = draft.trim()
    if (!call || readOnly || text.length === 0) return
    setError(null)
    setDraft('')
    const res = await call('side-ask', buildSideAskPayload(sessionId, text, current?.chatId ?? activeChatId))
    if (!res.ok) {
      setError(res.error ?? res.reason ?? 'error')
      return
    }
    const val = res.value as { chatId?: string; entryId?: string; answer?: string } | undefined
    const chatId = val?.chatId ?? current?.chatId ?? activeChatId
    if (chatId) {
      setActiveChatId(chatId)
      const entry = {
        entryId: val?.entryId ?? `e-${Date.now()}`,
        question: text,
        answer: val?.answer ?? null,
        answering: val?.answer === undefined
      }
      setLocalSessions((prev) => {
        const exists = prev.some((c) => c.chatId === chatId)
        if (!exists) return [...prev, { chatId, sessionId, entries: [entry] }]
        return prev.map((c) => (c.chatId === chatId ? { ...c, entries: [...c.entries, entry] } : c))
      })
    }
  }

  const handleCancel = async (chatId: string, entryId: string): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call || readOnly) return
    const res = await call('side-cancel', buildSideCancelPayload(chatId, entryId))
    if (!res.ok) setError(res.error ?? res.reason ?? 'error')
  }

  const handleCloseSide = async (chatId: string): Promise<void> => {
    const call = window.dshPixel?.call
    if (!call || readOnly) return
    const res = await call('side-close', buildSideClosePayload(chatId))
    if (!res.ok) {
      setError(res.error ?? res.reason ?? 'error')
      return
    }
    setLocalSessions((prev) => prev.filter((c) => c.chatId !== chatId))
    setActiveChatId(null)
    onCloseDrawer()
  }

  return (
    <section class="pixel-side-chat" data-testid="side-chat-panel" aria-label={s.title}>
      <header class="pixel-side-chat__bar">
        <strong>{s.title}</strong>
        <button type="button" disabled={readOnly} onClick={() => void handleNew()} data-testid="side-new-btn">
          {s.newBtn}
        </button>
        {current !== null && (
          <button type="button" disabled={readOnly} onClick={() => void handleCloseSide(current.chatId)} data-testid="side-close-btn">
            {s.closeBtn}
          </button>
        )}
      </header>
      {error !== null && (
        <p role="alert" data-testid="side-chat-error">
          {error}
        </p>
      )}
      <div class="pixel-side-chat__entries">
        {current === null || current.entries.length === 0 ? (
          <p>{s.empty}</p>
        ) : (
          <ul>
            {current.entries.map((entry) => (
              <li key={entry.entryId} data-testid="side-entry-row">
                <div>{entry.question}</div>
                <div>{entry.answer ?? s.answering}</div>
                {entry.answering && (
                  <button
                    type="button"
                    disabled={readOnly}
                    onClick={() => void handleCancel(current.chatId, entry.entryId)}
                    data-testid={`side-cancel-${entry.entryId}`}
                  >
                    {s.cancelBtn}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void handleAsk()
        }}
      >
        <input
          type="text"
          disabled={readOnly}
          value={draft}
          placeholder={s.askPlaceholder}
          aria-label={s.askPlaceholder}
          onInput={(e) => setDraft((e.target as HTMLInputElement).value)}
          data-testid="side-ask-input"
        />
        <button type="submit" disabled={readOnly || draft.trim().length === 0} data-testid="side-ask-btn">
          {s.askBtn}
        </button>
      </form>
    </section>
  )
}
