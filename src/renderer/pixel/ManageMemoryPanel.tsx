// Electron 像素版记忆管理面板（electron-office-manage-tools-ui）：
// 接入 manage-memory.ts，按 {botId} 或 {roomId} 打开；写成功后直接以应答视图替换当前视图（不补 state），
// 仅在 NO_MATCH / memory-ask 失败或超时三处重读 memory-view；记忆正文绝不写日志。
import { useEffect, useRef, useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import { formatManageError, TOOLS_STRINGS } from './i18n'
import {
  buildMemoryForgetPayload,
  buildMemoryLayerPayload,
  buildMemoryMovePayload,
  buildMemoryTidyUndoPayload,
  formatMemoryLogSummary,
  validateMemoryAsk,
  validateMemoryText,
  type MemoryEntry,
  type MemoryPanelTarget,
  type MemoryScope
} from './manage-memory'
import type { Lang } from './status'

export type MemoryTab = 'entries' | 'history' | 'ask'

export interface MemoryPlace {
  key: string
  kind?: 'bot' | 'group'
  name?: string
}

export interface MemoryTidyInfo {
  scope: MemoryScope
  batch: string
}

export interface MemoryViewData {
  entries: MemoryEntry[]
  places: MemoryPlace[]
  tidy: MemoryTidyInfo | null
  summary?: string | null
}

export interface MemoryHistoryRow {
  id: string
  time?: number | string
  op: string
  scope: MemoryScope
  text: string
  by?: string
  restored?: boolean
}

export interface ManageMemoryPanelProps {
  lang: Lang
  target: MemoryPanelTarget
  targetName: string
  readOnly: boolean
  initialTab?: MemoryTab
  onClose(): void
  call?: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
  onLogSummary?(summary: string): void
}

interface ConfirmAction {
  key: string
  message: string
  run: () => Promise<void>
}

function defaultCall(endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> {
  return window.dshPixel.call(endpoint, payload)
}

/** 按已实测 memory-view 形态解码视图应答（memory-view / memory-add / memory-edit / pin / forget / move / layer / tidy-undo 共用）。 */
export function decodeMemoryView(raw: unknown): MemoryViewData | null {
  if (typeof raw !== 'object' || raw === null) return null
  const obj = raw as Record<string, unknown>
  if (!Array.isArray(obj['entries'])) return null
  const entries: MemoryEntry[] = (obj['entries'] as unknown[])
    .filter((e): e is Record<string, unknown> => typeof e === 'object' && e !== null)
    .map((e, idx) => ({
      id: typeof e['id'] === 'string' && e['id'] !== '' ? e['id'] : String(idx),
      scope: (e['scope'] === 'team' || e['scope'] === 'group' ? e['scope'] : 'own') as MemoryScope,
      topic: typeof e['topic'] === 'string' ? e['topic'] : null,
      text: typeof e['text'] === 'string' ? e['text'] : '',
      added: typeof e['added'] === 'string' ? e['added'] : undefined,
      by: typeof e['by'] === 'string' ? e['by'] : undefined,
      source: typeof e['source'] === 'string' ? e['source'] : undefined,
      until: typeof e['until'] === 'string' ? e['until'] : null,
      pinned: Boolean(e['pinned']),
      expired: Boolean(e['expired'])
    }))
  const places: MemoryPlace[] = Array.isArray(obj['places'])
    ? (obj['places'] as unknown[])
        .filter((p): p is Record<string, unknown> => typeof p === 'object' && p !== null && typeof (p as Record<string, unknown>)['key'] === 'string')
        .map((p) => ({
          key: String(p['key']),
          kind: p['kind'] === 'bot' || p['kind'] === 'group' ? p['kind'] : undefined,
          name: typeof p['name'] === 'string' && p['name'] !== '' ? p['name'] : undefined
        }))
    : []
  const rawTidy = obj['tidy']
  const tidy: MemoryTidyInfo | null =
    typeof rawTidy === 'object' && rawTidy !== null && !Array.isArray(rawTidy) && typeof (rawTidy as Record<string, unknown>)['batch'] === 'string'
      ? {
          scope: ((rawTidy as Record<string, unknown>)['scope'] === 'team' || (rawTidy as Record<string, unknown>)['scope'] === 'group'
            ? (rawTidy as Record<string, unknown>)['scope']
            : 'own') as MemoryScope,
          batch: String((rawTidy as Record<string, unknown>)['batch'])
        }
      : null
  const summary = typeof obj['summary'] === 'string' ? obj['summary'] : null
  return { entries, places, tidy, summary }
}

export function ManageMemoryPanel({
  lang,
  target,
  targetName,
  readOnly,
  initialTab = 'entries',
  onClose,
  call = defaultCall,
  onLogSummary
}: ManageMemoryPanelProps): preact.JSX.Element {
  const t = TOOLS_STRINGS[lang]
  // 只读宿主下历史与恢复入口一并隐藏
  const [tab, setTab] = useState<MemoryTab>(readOnly && initialTab === 'history' ? 'entries' : initialTab)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const [view, setView] = useState<MemoryViewData>({ entries: [], places: [], tidy: null })
  const [errorText, setErrorText] = useState<string | null>(null)
  const [infoText, setInfoText] = useState<string | null>(null)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set())
  const inFlightRef = useRef<Set<string>>(new Set())

  // 新增/编辑表单
  const [addOpen, setAddOpen] = useState(false)
  const [addScope, setAddScope] = useState<MemoryScope>('botId' in target ? 'own' : 'group')
  const [addTopic, setAddTopic] = useState('')
  const [addText, setAddText] = useState('')
  const [editingKey, setEditingKey] = useState<string | null>(null)
  const [editDraft, setEditDraft] = useState('')
  const [moveTargets, setMoveTargets] = useState<Record<string, string>>({})

  // 历史分页
  const [historyRows, setHistoryRows] = useState<MemoryHistoryRow[]>([])
  const [historyMore, setHistoryMore] = useState<string | number | null>(null)

  // 提问记忆
  const [askText, setAskText] = useState('')
  const [askAnswer, setAskAnswer] = useState<string | null>(null)
  const [askChangesCount, setAskChangesCount] = useState<number>(0)

  const targetKey = 'botId' in target ? `bot:${target.botId}` : `room:${target.roomId}`

  const loadView = async (): Promise<void> => {
    const res = await call('memory-view', { ...target })
    if (!mountedRef.current) return
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      onLogSummary?.(formatMemoryLogSummary('view', target, { ok: false, code: res.code }))
      return
    }
    const decoded = decodeMemoryView(res.value)
    if (decoded) {
      setView(decoded)
      onLogSummary?.(formatMemoryLogSummary('view', target, { ok: true, count: decoded.entries.length }))
    }
  }

  useEffect(() => {
    void loadView()
  }, [targetKey])

  const loadHistory = async (before?: string | number | null): Promise<void> => {
    if (readOnly) return
    const payload: Record<string, unknown> = before !== undefined && before !== null ? { ...target, before } : { ...target }
    const res = await call('memory-history', payload)
    if (!mountedRef.current) return
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    const val = (res.value ?? {}) as { rows?: MemoryHistoryRow[]; more?: string | number | null }
    const rows = Array.isArray(val.rows) ? val.rows : []
    setHistoryRows((prev) => (before ? [...prev, ...rows] : rows))
    setHistoryMore(val.more ?? null)
    onLogSummary?.(formatMemoryLogSummary('history', target, { ok: true, count: rows.length }))
  }

  useEffect(() => {
    if (tab === 'history' && !readOnly) {
      void loadHistory(null)
    }
  }, [tab, readOnly, targetKey])

  const LOCATED_WRITE_OPS = new Set(['pin', 'forget', 'edit', 'move', 'layer'])

  // 通用记忆写包装：写成功后直接以应答视图替换当前视图（不补 state）；
  // 定位类写操作收到 NO_MATCH（服务端对外映射为 bot/refused）时提示条目可能已变并重读 memory-view
  const runMemoryWrite = async (
    key: string,
    op: string,
    fn: () => Promise<PixelCallResult>,
    onDone?: () => void
  ): Promise<void> => {
    if (readOnly || inFlightRef.current.has(key)) return
    inFlightRef.current.add(key)
    setInFlight(new Set(inFlightRef.current))
    setErrorText(null)
    setInfoText(null)
    try {
      const res = await fn()
      if (!mountedRef.current) return
      if (!res.ok) {
        onLogSummary?.(formatMemoryLogSummary(op, target, { ok: false, code: res.code }))
        const isNoMatch =
          (LOCATED_WRITE_OPS.has(op) && res.code === 'bot/refused') ||
          res.code === 'bot/stale' ||
          res.code === 'bot/not-found'
        if (isNoMatch) {
          setInfoText(t.entryChangedHint)
          await loadView()
        } else {
          setErrorText(formatManageError(lang, res))
        }
        return
      }
      const decoded = decodeMemoryView(res.value)
      if (decoded) {
        setView(decoded)
        onLogSummary?.(formatMemoryLogSummary(op, target, { ok: true, count: decoded.entries.length }))
      } else {
        onLogSummary?.(formatMemoryLogSummary(op, target, { ok: true }))
      }
      onDone?.()
    } finally {
      inFlightRef.current.delete(key)
      if (mountedRef.current) setInFlight(new Set(inFlightRef.current))
    }
  }

  const handleAddSubmit = async (): Promise<void> => {
    const check = validateMemoryText(addText)
    if (!check.ok) {
      setErrorText(check.reason === 'empty' ? t.memoryEmptyError : t.memoryTooLongError)
      return
    }
    const payload: Record<string, unknown> = { ...target, scope: addScope, text: check.text }
    if (addTopic.trim()) payload.topic = addTopic.trim()
    await runMemoryWrite('memory-add', 'add', () => call('memory-add', payload), () => {
      setAddText('')
      setAddTopic('')
      setAddOpen(false)
    })
  }

  const handleEditSubmit = async (entry: MemoryEntry): Promise<void> => {
    const check = validateMemoryText(editDraft)
    if (!check.ok) {
      setErrorText(check.reason === 'empty' ? t.memoryEmptyError : t.memoryTooLongError)
      return
    }
    await runMemoryWrite(
      `memory-edit:${entry.scope}:${entry.id}`,
      'edit',
      () => call('memory-edit', { ...target, scope: entry.scope, topic: entry.topic, text: entry.text, next: check.text }),
      () => {
        setEditingKey(null)
        setEditDraft('')
      }
    )
  }

  const handleAskSubmit = async (): Promise<void> => {
    if (readOnly || inFlightRef.current.has('memory-ask')) return
    const check = validateMemoryAsk(askText)
    if (!check.ok) {
      setErrorText(check.reason === 'empty' ? t.memoryEmptyError : t.askTooLongError)
      return
    }
    inFlightRef.current.add('memory-ask')
    setInFlight(new Set(inFlightRef.current))
    setErrorText(null)
    setInfoText(null)
    try {
      const res = await call('memory-ask', { ...target, text: check.text })
      if (!mountedRef.current) return
      if (!res.ok) {
        // 失败或超时：保留原问题供手动重试（绝不自动重发），并重读 memory-view
        onLogSummary?.(formatMemoryLogSummary('ask', target, { ok: false, code: res.code }))
        setErrorText(t.askFailedRetry)
        await loadView()
        return
      }
      const val = (res.value ?? {}) as { reply?: string; changes?: unknown[]; view?: unknown }
      setAskAnswer(typeof val.reply === 'string' ? val.reply : '')
      setAskChangesCount(Array.isArray(val.changes) ? val.changes.length : 0)
      const nextView = decodeMemoryView(val.view ?? res.value)
      if (nextView) setView(nextView)
      onLogSummary?.(formatMemoryLogSummary('ask', target, { ok: true }))
    } finally {
      inFlightRef.current.delete('memory-ask')
      if (mountedRef.current) setInFlight(new Set(inFlightRef.current))
    }
  }

  const asking = inFlight.has('memory-ask')

  return (
    <section class="pixel-manage-panel" role="dialog" aria-modal="true" aria-label={t.memoryTitle} data-testid="manage-memory-panel">
      <header class="pixel-manage-panel__head">
        <h2>
          {t.memoryTitle} — {targetName}
        </h2>
        <button type="button" onClick={onClose} aria-label={t.closePanel} data-testid="manage-memory-close">
          ×
        </button>
      </header>

      {readOnly && (
        <p class="pixel-manage-panel__readonly" data-testid="manage-memory-readonly">
          {t.readOnlyHint}
        </p>
      )}
      {errorText && (
        <p class="pixel-manage-panel__error" role="alert" data-testid="manage-memory-error">
          {errorText}
        </p>
      )}
      {infoText && (
        <p class="pixel-manage-panel__info" role="status" data-testid="manage-memory-info">
          {infoText}
        </p>
      )}

      {confirmAction && (
        <div class="pixel-manage-panel__confirm" role="alertdialog" data-testid="manage-memory-confirm">
          <p>{confirmAction.message}</p>
          <button
            type="button"
            disabled={readOnly || inFlight.has(confirmAction.key)}
            data-testid="manage-memory-confirm-ok"
            onClick={() => {
              const act = confirmAction
              setConfirmAction(null)
              void act.run()
            }}
          >
            {t.confirm}
          </button>
          <button type="button" data-testid="manage-memory-confirm-cancel" onClick={() => setConfirmAction(null)}>
            {t.cancel}
          </button>
        </div>
      )}

      <nav class="pixel-manage-panel__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          autoFocus
          aria-selected={tab === 'entries'}
          aria-controls="manage-memory-body"
          data-testid="memory-tab-entries"
          onClick={() => setTab('entries')}
        >
          {t.tabEntries}
        </button>
        {!readOnly && (
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'history'}
            aria-controls="manage-memory-body"
            data-testid="memory-tab-history"
            onClick={() => setTab('history')}
          >
            {t.tabHistory}
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'ask'}
          aria-controls="manage-memory-body"
          data-testid="memory-tab-ask"
          onClick={() => setTab('ask')}
        >
          {t.tabAsk}
        </button>
      </nav>

      {tab === 'entries' && (
        <div id="manage-memory-body" class="pixel-manage-panel__body" data-testid="memory-entries-view">
          <div class="pixel-manage-panel__toolbar">
            <button type="button" disabled={readOnly} data-testid="memory-add-btn" onClick={() => setAddOpen((v) => !v)}>
              {t.addMemory}
            </button>
            {view.tidy && (
              <button
                key={`${view.tidy.scope}:${view.tidy.batch}`}
                type="button"
                disabled={readOnly}
                data-testid={`memory-tidy-undo-${view.tidy.scope}-${view.tidy.batch}`}
                onClick={() => {
                  const td = view.tidy!
                  setConfirmAction({
                    key: `tidy-undo:${td.scope}:${td.batch}`,
                    message: t.tidyUndoConfirm,
                    run: () => runMemoryWrite(`tidy-undo:${td.scope}:${td.batch}`, 'tidy-undo', () => call('memory-tidy-undo', buildMemoryTidyUndoPayload(target, td.scope, td.batch)))
                  })
                }}
              >
                {t.tidyUndo} ({view.tidy.scope})
              </button>
            )}
          </div>

          {addOpen && (
            <div class="pixel-manage-panel__form" data-testid="memory-add-form">
              <label>
                <select value={addScope} onChange={(e) => setAddScope((e.target as HTMLSelectElement).value as MemoryScope)} data-testid="memory-add-scope">
                  {'botId' in target && <option value="own">{t.scopeOwn}</option>}
                  {'roomId' in target && <option value="group">{t.scopeGroup}</option>}
                  <option value="team">{t.scopeTeam}</option>
                </select>
              </label>
              <label>
                {t.topicLabel}
                <input value={addTopic} onInput={(e) => setAddTopic((e.target as HTMLInputElement).value)} data-testid="memory-add-topic" />
              </label>
              <label>
                {t.textLabel}
                <textarea value={addText} onInput={(e) => setAddText((e.target as HTMLTextAreaElement).value)} data-testid="memory-add-text" />
              </label>
              <div class="pixel-manage-panel__form-actions">
                <button type="button" disabled={readOnly || inFlight.has('memory-add')} data-testid="memory-add-submit" onClick={() => void handleAddSubmit()}>
                  {t.save}
                </button>
                <button type="button" onClick={() => setAddOpen(false)}>
                  {t.cancel}
                </button>
              </div>
            </div>
          )}

          {view.entries.length === 0 ? (
            <p data-testid="memory-entries-empty">{t.entriesEmpty}</p>
          ) : (
            <ul class="pixel-manage-panel__items" data-testid="memory-entries-list">
              {view.entries.map((entry) => {
                // 条目 id 只在同一记忆范围内唯一，列表 key 必须用 scope+id
                const rowKey = `${entry.scope}:${entry.id}`
                const isEditing = editingKey === rowKey
                const moveDest = moveTargets[rowKey] ?? (view.places[0]?.key ?? '')
                return (
                  <li key={rowKey} data-testid={`memory-entry-${entry.scope}-${entry.id}`}>
                    <div class="pixel-manage-panel__item-name">
                      <span>[{entry.scope === 'team' ? t.scopeTeam : entry.scope === 'group' ? t.scopeGroup : t.scopeOwn}]</span>
                      {entry.topic && <span class="pixel-manage-panel__item-sub">#{entry.topic}</span>}
                      {isEditing ? (
                        <input value={editDraft} onInput={(e) => setEditDraft((e.target as HTMLInputElement).value)} data-testid={`memory-edit-input-${entry.scope}-${entry.id}`} />
                      ) : (
                        <span> {entry.text}</span>
                      )}
                    </div>
                    <div class="pixel-manage-panel__item-actions">
                      {isEditing ? (
                        <>
                          <button type="button" disabled={readOnly} data-testid={`memory-edit-save-${entry.scope}-${entry.id}`} onClick={() => void handleEditSubmit(entry)}>
                            {t.save}
                          </button>
                          <button type="button" onClick={() => setEditingKey(null)}>
                            {t.cancel}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={readOnly}
                          data-testid={`memory-edit-btn-${entry.scope}-${entry.id}`}
                          onClick={() => {
                            setEditingKey(rowKey)
                            setEditDraft(entry.text)
                          }}
                        >
                          {t.editMemory}
                        </button>
                      )}
                      <button
                        type="button"
                        aria-pressed={Boolean(entry.pinned)}
                        disabled={readOnly || inFlight.has(`pin:${rowKey}`)}
                        data-testid={`memory-pin-${entry.scope}-${entry.id}`}
                        onClick={() =>
                          void runMemoryWrite(`pin:${rowKey}`, 'pin', () =>
                            call('memory-pin', { ...target, scope: entry.scope, topic: entry.topic, text: entry.text, pin: !entry.pinned })
                          )
                        }
                      >
                        {entry.pinned ? t.unpinMemory : t.pinMemory}
                      </button>
                      {entry.scope === 'team' && (
                        <button
                          type="button"
                          disabled={readOnly || inFlight.has(`layer:${rowKey}`)}
                          data-testid={`memory-layer-${entry.scope}-${entry.id}`}
                          onClick={() => {
                            const built = buildMemoryLayerPayload(target, entry, entry.topic !== null)
                            if (!built.ok) return
                            void runMemoryWrite(`layer:${rowKey}`, 'layer', () => call('memory-layer', built.payload))
                          }}
                        >
                          {entry.topic === null ? t.layerTopic : t.layerAlways}
                        </button>
                      )}
                      {view.places.length > 0 && (
                        <>
                          <select
                            aria-label={t.moveTargetPlaceholder}
                            value={moveDest}
                            disabled={readOnly}
                            data-testid={`memory-move-select-${entry.scope}-${entry.id}`}
                            onChange={(e) => setMoveTargets((prev) => ({ ...prev, [rowKey]: (e.target as HTMLSelectElement).value }))}
                          >
                            {view.places.map((p) => (
                              <option key={p.key} value={p.key}>
                                {p.name ?? p.key}
                              </option>
                            ))}
                          </select>
                          <button
                            type="button"
                            disabled={readOnly || !moveDest || inFlight.has(`move:${rowKey}`)}
                            data-testid={`memory-move-btn-${entry.scope}-${entry.id}`}
                            onClick={() => {
                              const built = buildMemoryMovePayload(target, entry, moveDest)
                              if (!built.ok) return
                              void runMemoryWrite(`move:${rowKey}`, 'move', () => call('memory-move', { ...built.payload }))
                            }}
                          >
                            {t.moveMemory}
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={readOnly}
                        data-testid={`memory-forget-${entry.scope}-${entry.id}`}
                        onClick={() =>
                          setConfirmAction({
                            key: `forget:${rowKey}`,
                            message: t.forgetConfirm,
                            run: async () => {
                              const built = buildMemoryForgetPayload(target, entry, true)
                              if (!built.ok) return
                              await runMemoryWrite(`forget:${rowKey}`, 'forget', () => call('memory-forget', { ...built.payload }))
                            }
                          })
                        }
                      >
                        {t.forgetMemory}
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}

      {tab === 'history' && !readOnly && (
        <div id="manage-memory-body" class="pixel-manage-panel__body" data-testid="memory-history-view">
          {historyRows.length === 0 ? (
            <p data-testid="memory-history-empty">{t.historyEmpty}</p>
          ) : (
            <ul class="pixel-manage-panel__items" data-testid="memory-history-list">
              {historyRows.map((row) => (
                <li key={row.id} data-testid={`memory-history-row-${row.id}`}>
                  <span>
                    [{row.op}/{row.scope}] {row.text}
                  </span>
                  {!row.restored && (
                    <button
                      type="button"
                      disabled={inFlight.has(`restore:${row.id}`)}
                      data-testid={`memory-restore-${row.id}`}
                      onClick={() => void runMemoryWrite(`restore:${row.id}`, 'restore', () => call('memory-restore', { ...target, id: row.id }))}
                    >
                      {t.restoreHistory}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {historyMore !== null && (
            <button type="button" data-testid="memory-history-more" onClick={() => void loadHistory(historyMore)}>
              {t.loadMoreHistory}
            </button>
          )}
        </div>
      )}

      {tab === 'ask' && (
        <div id="manage-memory-body" class="pixel-manage-panel__body" data-testid="memory-ask-view">
          <div class="pixel-manage-panel__composer">
            <input
              value={askText}
              placeholder={t.askPlaceholder}
              disabled={readOnly || asking}
              onInput={(e) => setAskText((e.target as HTMLInputElement).value)}
              data-testid="memory-ask-input"
            />
            <button
              type="button"
              disabled={readOnly || asking || askText.trim() === ''}
              data-testid="memory-ask-submit"
              onClick={() => void handleAskSubmit()}
            >
              {asking ? t.askThinking : t.askSubmit}
            </button>
          </div>
          {askAnswer !== null && (
            <div data-testid="memory-ask-result">
              <p class="pixel-manage-panel__info" data-testid="memory-ask-answer">
                {askAnswer}
              </p>
              {askChangesCount > 0 && (
                <p class="pixel-manage-panel__item-sub" data-testid="memory-ask-changes">
                  {t.askChangesCount}
                  {askChangesCount}
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
