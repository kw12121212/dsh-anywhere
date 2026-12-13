// Electron 像素版 Bot 浏览器查看器面板（electron-office-manage-tools-ui）：
// 接入 manage-browser.ts；按 state.browser 门控；仅可见且在线且非只读时以约 2 秒单飞轮询 browser-frame；
// 帧图像/URL/标题仅存内存，停止轮询或卸载时立即清空，绝不写日志/诊断/离线 sqlite；严禁调用 browser-wait/browser-result。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { formatManageError, TOOLS_STRINGS } from './i18n'
import {
  BROWSER_POLL_INTERVAL_MS,
  BrowserPollController,
  classifyBrowserFrameResult,
  deriveBrowserHoldState,
  formatBrowserLogSummary,
  resolveBrowserControls,
  type BrowserFrame,
  type BrowserHold
} from './manage-browser'
import type { Lang } from './status'

export interface ManageBrowserPanelProps {
  lang: Lang
  team: PixelTeamPayload | null
  initialBotId?: string
  online: boolean
  readOnly: boolean
  pollIntervalMs?: number
  onClose(): void
  call?: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
  onLogSummary?(summary: string): void
}

function defaultCall(endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> {
  return window.dshPixel.call(endpoint, payload)
}

export function ManageBrowserPanel({
  lang,
  team,
  initialBotId,
  online,
  readOnly,
  pollIntervalMs = BROWSER_POLL_INTERVAL_MS,
  onClose,
  call = defaultCall,
  onLogSummary
}: ManageBrowserPanelProps): preact.JSX.Element {
  const t = TOOLS_STRINGS[lang]
  const bots = useMemo<{ id: string; name: string }[]>(() => {
    const raw = (team?.bots ?? []) as { id: string; name?: string }[]
    return Array.isArray(raw) ? raw.map((b) => ({ id: b.id, name: b.name ?? b.id })) : []
  }, [team])

  const [selectedBotId, setSelectedBotId] = useState<string>(initialBotId ?? bots[0]?.id ?? '')
  useEffect(() => {
    if (!selectedBotId && bots[0]?.id) {
      setSelectedBotId(bots[0].id)
    }
  }, [bots, selectedBotId])

  const hostBrowserEnabled = Boolean((team as { browser?: unknown } | null)?.browser === true)
  const browserHolds = useMemo<Record<string, BrowserHold | undefined>>(() => {
    const raw = (team as { browserHolds?: Record<string, BrowserHold | undefined> } | null)?.browserHolds
    return raw && typeof raw === 'object' ? raw : {}
  }, [team])

  const currentHold = selectedBotId ? browserHolds[selectedBotId] : undefined
  const holdState = deriveBrowserHoldState(currentHold)
  const controls = resolveBrowserControls(hostBrowserEnabled, holdState, readOnly)

  const controllerRef = useRef(new BrowserPollController())
  const mountedRef = useRef(true)
  const [frame, setFrame] = useState<BrowserFrame | null>(null)
  const [frameHint, setFrameHint] = useState<string | null>(null)
  const [errorText, setErrorText] = useState<string | null>(null)
  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set())
  const inFlightRef = useRef<Set<string>>(new Set())

  const [pageVisible, setPageVisible] = useState<boolean>(
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  )

  useEffect(() => {
    mountedRef.current = true
    const onVis = (): void => {
      const vis = document.visibilityState !== 'hidden'
      setPageVisible(vis)
      if (!vis) {
        controllerRef.current.setVisibility(false)
        setFrame(null)
      }
    }
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVis)
    }
    return () => {
      mountedRef.current = false
      controllerRef.current.setVisibility(false)
      controllerRef.current.setTarget(null)
      setFrame(null)
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVis)
      }
    }
  }, [])

  // 同步轮询状态机目标、可见性与在线状态；不可见/离线/只读/state.browser=false 时立即停轮询并清空帧
  useEffect(() => {
    const ctrl = controllerRef.current
    const active = hostBrowserEnabled && pageVisible && online && !readOnly && selectedBotId !== ''
    ctrl.setTarget(selectedBotId || null)
    ctrl.setOnline(online)
    ctrl.setVisibility(active)
    if (!active) {
      setFrame(null)
      return
    }

    let alive = true
    const tick = async (): Promise<void> => {
      const token = ctrl.beginPoll()
      if (!token) return
      const res = await call('browser-frame', { botId: token.botId })
      if (!alive || !mountedRef.current) return
      const status = res.ok
        ? classifyBrowserFrameResult({ ok: true, value: res.value as BrowserFrame })
        : classifyBrowserFrameResult({ ok: false, code: res.code })
      const accepted = ctrl.finishPoll(token.gen, status)
      if (!accepted) return
      onLogSummary?.(formatBrowserLogSummary('frame', status.kind))
      if (status.kind === 'ok') {
        setFrame(status.frame)
        setFrameHint(null)
        setErrorText(null)
      } else if (status.kind === 'browser-off') {
        setFrame(null)
        setFrameHint(t.browserDisabledHint)
      } else if (status.kind === 'not-open') {
        setFrame(null)
        setFrameHint(t.browserNotOpenHint)
      } else {
        setErrorText(formatManageError(lang, { code: status.code, reason: res.ok ? undefined : res.reason }))
      }
    }

    void tick()
    const timer = setInterval(() => {
      void tick()
    }, pollIntervalMs)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [hostBrowserEnabled, pageVisible, online, readOnly, selectedBotId, pollIntervalMs, call, lang])

  const runAction = async (op: 'takeover' | 'give-back' | 'stop', endpoint: string): Promise<void> => {
    if (readOnly || !selectedBotId || inFlightRef.current.has(op)) return
    inFlightRef.current.add(op)
    setInFlight(new Set(inFlightRef.current))
    setErrorText(null)
    try {
      // 面板交还 browser-give-back {botId} 不带 outcome/callId；严禁调用 browser-wait/browser-result
      const res = await call(endpoint, { botId: selectedBotId })
      if (!mountedRef.current) return
      onLogSummary?.(formatBrowserLogSummary(op, res.ok ? 'ok' : (res.code ?? res.reason)))
      if (!res.ok) {
        setErrorText(formatManageError(lang, res))
      }
    } finally {
      inFlightRef.current.delete(op)
      if (mountedRef.current) setInFlight(new Set(inFlightRef.current))
    }
  }

  const holdLabel =
    holdState === 'handoff'
      ? t.browserStateHandoff
      : holdState === 'user-taken'
        ? t.browserStateUserTaken
        : holdState === 'stopped'
          ? t.browserStateStopped
          : t.browserStateBotUsing

  return (
    <section class="pixel-manage-panel" role="dialog" aria-modal="true" aria-label={t.browserTitle} data-testid="manage-browser-panel">
      <header class="pixel-manage-panel__head">
        <h2>{t.browserTitle}</h2>
        <button type="button" onClick={onClose} aria-label={t.closePanel} data-testid="manage-browser-close">
          ×
        </button>
      </header>

      <div id="manage-browser-body" class="pixel-manage-panel__body">
        <div class="pixel-manage-panel__toolbar">
          <label>
            {t.browserSelectBot}
            <select
              value={selectedBotId}
              autoFocus
              onChange={(e) => setSelectedBotId((e.target as HTMLSelectElement).value)}
              data-testid="browser-bot-select"
            >
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <span data-testid="browser-hold-state" data-hold={holdState}>
            {holdLabel}
          </span>
        </div>

        {!hostBrowserEnabled && (
          <p class="pixel-manage-panel__readonly" data-testid="browser-disabled-hint">
            {t.browserDisabledHint}
          </p>
        )}
        {!online && (
          <p class="pixel-manage-panel__readonly" data-testid="browser-offline-hint">
            {t.browserOfflineHint}
          </p>
        )}
        {errorText && (
          <p class="pixel-manage-panel__error" role="alert" data-testid="browser-error">
            {errorText}
          </p>
        )}

        <div class="pixel-manage-panel__toolbar">
          <button
            type="button"
            disabled={!controls.canTakeover || inFlight.has('takeover')}
            data-testid="browser-takeover-btn"
            onClick={() => void runAction('takeover', 'browser-takeover')}
          >
            {t.browserTakeover}
          </button>
          <button
            type="button"
            disabled={!controls.canGiveBack || inFlight.has('give-back')}
            data-testid="browser-give-back-btn"
            onClick={() => void runAction('give-back', 'browser-give-back')}
          >
            {t.browserGiveBack}
          </button>
          <button
            type="button"
            disabled={!controls.canStop || inFlight.has('stop')}
            data-testid="browser-stop-btn"
            onClick={() => void runAction('stop', 'browser-stop')}
          >
            {t.browserStop}
          </button>
        </div>

        {frame ? (
          <div class="pixel-manage-panel__browser-frame" data-testid="browser-frame-view">
            <p data-testid="browser-frame-meta">
              <strong>{frame.title}</strong> — <span>{frame.url}</span>
            </p>
            <img
              src={`data:${frame.mime || 'image/jpeg'};base64,${frame.data}`}
              alt={frame.title || t.browserTitle}
              data-testid="browser-frame-img"
              style={{ maxWidth: '100%', height: 'auto' }}
            />
          </div>
        ) : (
          frameHint && <p data-testid="browser-frame-hint">{frameHint}</p>
        )}
      </div>
    </section>
  )
}
