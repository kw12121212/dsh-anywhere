// 系统设置「偏好与关于」页签（electron-office-settings-ui）：
// 消费 settings-prefs.ts 全部导出：团队偏好（diff patch + 范围预校验）、分组（楼层）管理、
// 本机外观与语言（只读宿主下仍可用）、关于 DS Bot（走 update-check 应答比对版本，不读 state.version）与诊断日志。
// 本机音效静音与音量（electron-office-sound-engine）：同为只读宿主下仍可调的本机偏好，改动即时保存并派发 dsh-pixel-sound；
// 连接路线（home-route-manual-selection）：读写主进程里唯一的路线偏好，同样不受只读宿主限制。
// 与顶栏静音按钮是同一偏好的两个入口，监听 dsh-pixel-sound / storage 事件重读存储，面板开着时也不拿旧值（规格 pixel-office-sound-mute）。
import { useEffect, useRef, useState } from 'preact/hooks'
import { routeProblemText, routeTextIn } from '../../main/home/messages'
import { speedText } from '../../main/home/types'
import type { RoutePreference, SpeedTestRouteResult, SpeedTestState } from '../../main/home/types'
import type { PixelCallResult, PixelHomeRoute, PixelSpeedTestAction } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { formatManageError, SETTINGS_STRINGS } from './i18n'
import {
  buildPrefsPatch,
  KNOWN_THEMES,
  loadLocalAppearance,
  loadLocalLanguage,
  loadLocalSoundPrefs,
  requireSystemConfirm,
  resolveThemeId,
  saveLocalAppearance,
  saveLocalLanguage,
  saveLocalSoundPrefs,
  validateBackgroundAfterSec,
  validateMemoryLimit,
  type LocalAppearance,
  type LocalLanguage,
  type LocalSoundPrefs,
  type StorageAdapter,
  type TeamPrefsSnapshot
} from './settings-prefs'
import type { Lang } from './status'

export interface SettingsPrefsTabProps {
  lang: Lang
  team: PixelTeamPayload | null
  readOnly: boolean
  call: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
  storage?: StorageAdapter
  onLanguageChange?(lang: LocalLanguage): void
}

interface ConfirmBox {
  message: string
  run: () => Promise<void>
}

interface UpdateCheckInfo {
  current?: string
  latest?: string
  available?: boolean
  dshCurrent?: string
  dshLatest?: string
}

const defaultStorage: StorageAdapter = {
  getItem(key: string) {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null
    } catch {
      return null
    }
  },
  setItem(key: string, value: string) {
    try {
      if (typeof localStorage !== 'undefined') localStorage.setItem(key, value)
    } catch {
      // ignore storage errors
    }
  }
}

export function SettingsPrefsTab({
  lang,
  team,
  readOnly,
  call,
  storage = defaultStorage,
  onLanguageChange
}: SettingsPrefsTabProps): preact.JSX.Element {
  const t = SETTINGS_STRINGS[lang]
  const rawPrefs = ((team as { prefs?: TeamPrefsSnapshot } | null)?.prefs ?? {}) as TeamPrefsSnapshot

  const [theme, setTheme] = useState(resolveThemeId(rawPrefs.theme))
  const [layout, setLayout] = useState<'bubble' | 'flat'>(rawPrefs.layout === 'flat' ? 'flat' : 'bubble')
  const [motion, setMotion] = useState<'quiet' | 'normal' | 'lively'>(
    rawPrefs.motion === 'quiet' || rawPrefs.motion === 'lively' ? rawPrefs.motion : 'normal'
  )
  const [enterToSend, setEnterToSend] = useState(Boolean(rawPrefs.enterToSend ?? true))
  const [autoRecall, setAutoRecall] = useState(Boolean(rawPrefs.memoryAutoRecall ?? true))
  const [bgSec, setBgSec] = useState(String(rawPrefs.backgroundAfterSec ?? 30))
  const [memGroup, setMemGroup] = useState('12000')
  const [memBot, setMemBot] = useState('8000')
  const [memTeam, setMemTeam] = useState('4000')

  const [sectionName, setSectionName] = useState('')
  const [appearance, setAppearance] = useState<LocalAppearance>(() => loadLocalAppearance(storage))
  const [localLang, setLocalLang] = useState<LocalLanguage>(() => loadLocalLanguage(storage))
  const [sound, setSound] = useState<LocalSoundPrefs>(() => loadLocalSoundPrefs(storage))
  // 音效偏好的 state 与 ref 只从这里写：两次改动落在同一拍（还没重渲染）时，后一次合并看到的也是前一次的结果
  const soundRef = useRef(sound)
  const applySoundPrefs = (next: LocalSoundPrefs): void => {
    soundRef.current = next
    setSound(next)
  }
  const [updateInfo, setUpdateInfo] = useState<UpdateCheckInfo | null>(null)
  const [diagSummary, setDiagSummary] = useState<string>('')
  const [errorText, setErrorText] = useState<string | null>(null)
  const [infoText, setInfoText] = useState<string | null>(null)
  const [confirmBox, setConfirmBox] = useState<ConfirmBox | null>(null)

  const sections = Array.isArray(team?.sections)
    ? (team!.sections as { id?: string; name?: string }[]).map((s, idx) => ({
        id: s.id ?? s.name ?? String(idx),
        name: s.name ?? s.id ?? String(idx)
      }))
    : []

  useEffect(() => {
    void (async () => {
      const res = await call('update-check', {})
      if (res.ok && res.value && typeof res.value === 'object') {
        setUpdateInfo(res.value as UpdateCheckInfo)
      }
    })()
  }, [])

  // 音效偏好有两个入口：顶栏静音按钮（写回本机偏好后派发 dsh-pixel-sound）与别的窗口的改动（storage 事件）。
  // 两种事件都重读存储并同步复选框 / 音量显示，面板开着时点顶栏再回来调音量也不会拿着旧的静音值。
  useEffect(() => {
    const sync = (): void => applySoundPrefs(loadLocalSoundPrefs(storage))
    window.addEventListener('dsh-pixel-sound', sync)
    window.addEventListener('storage', sync)
    return () => {
      window.removeEventListener('dsh-pixel-sound', sync)
      window.removeEventListener('storage', sync)
    }
  }, [storage])

  const handleSavePrefs = async (): Promise<void> => {
    if (readOnly) return
    setErrorText(null)
    setInfoText(null)
    const bgCheck = validateBackgroundAfterSec(Number(bgSec))
    const gCheck = validateMemoryLimit(Number(memGroup))
    const bCheck = validateMemoryLimit(Number(memBot))
    const tCheck = validateMemoryLimit(Number(memTeam))
    if (!bgCheck.ok || !gCheck.ok || !bCheck.ok || !tCheck.ok) {
      setErrorText(t.invalidRangeError)
      return
    }
    const patch = buildPrefsPatch(rawPrefs, {
      theme: resolveThemeId(theme),
      layout,
      motion,
      enterToSend,
      memoryAutoRecall: autoRecall,
      backgroundAfterSec: bgCheck.value
    })
    if (!patch) {
      setInfoText(t.noChangesHint)
      return
    }
    const res = await call('set-prefs', { ...patch })
    if (!res.ok) setErrorText(formatManageError(lang, res))
    else setInfoText(t.save)
  }

  const handleAddSection = async (): Promise<void> => {
    if (readOnly || !sectionName.trim()) return
    const res = await call('section-save', { name: sectionName.trim() })
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    setSectionName('')
  }

  const handleAppearanceChange = (next: LocalAppearance): void => {
    setAppearance(next)
    saveLocalAppearance(storage, next)
    // 同页设置面板里改外观不会触发 storage 事件：显式派发，让 main.tsx 的主题接线立即重算（appearance-precedence-and-events）。
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('dsh-pixel-appearance'))
  }

  const handleLanguageChange = (next: LocalLanguage): void => {
    setLocalLang(next)
    saveLocalLanguage(storage, next)
    onLanguageChange?.(next)
  }

  // 音效是全局本机偏好：不调远端 set-prefs；同页设置面板里改了不会触发 storage 事件，显式派发让外壳的播放器即时同步。
  // 提交前先重读存储：顶栏静音按钮可能刚改过静音（事件还没送达），合并要以存储里的最新值为底，不能把顶栏的改动冲掉。
  const handleSoundChange = (patch: Partial<LocalSoundPrefs>): void => {
    const next: LocalSoundPrefs = { ...loadLocalSoundPrefs(storage), ...patch }
    applySoundPrefs(next)
    saveLocalSoundPrefs(storage, next)
    if (typeof window !== 'undefined') window.dispatchEvent(new Event('dsh-pixel-sound'))
  }

  const handleRefreshDiagnostics = async (): Promise<void> => {
    const res = await call('diagnostics', {})
    if (res.ok) {
      setDiagSummary('ok')
    } else {
      setErrorText(formatManageError(lang, res))
    }
  }

  return (
    <div data-testid="settings-prefs-tab">
      {errorText && (
        <p class="pixel-manage-panel__error" role="alert" data-testid="settings-prefs-error">
          {errorText}
        </p>
      )}
      {infoText && (
        <p class="pixel-manage-panel__info" role="status" data-testid="settings-prefs-info">
          {infoText}
        </p>
      )}
      {confirmBox && (
        <div class="pixel-manage-panel__confirm" role="alertdialog" data-testid="settings-prefs-confirm">
          <p>{confirmBox.message}</p>
          <button
            type="button"
            disabled={readOnly}
            data-testid="settings-prefs-confirm-ok"
            onClick={() => {
              const act = confirmBox
              setConfirmBox(null)
              void act.run()
            }}
          >
            {t.confirm}
          </button>
          <button type="button" data-testid="settings-prefs-confirm-cancel" onClick={() => setConfirmBox(null)}>
            {t.cancel}
          </button>
        </div>
      )}

      {/* 团队偏好 */}
      <section data-testid="settings-team-prefs-section">
        <h3>{t.prefsHeading}</h3>
        <div class="pixel-manage-panel__form">
          <label>
            {t.themeLabel}
            <select value={theme} disabled={readOnly} onChange={(e) => setTheme((e.target as HTMLSelectElement).value)} data-testid="prefs-theme-select">
              {[...KNOWN_THEMES].map((th) => (
                <option key={th} value={th}>
                  {th}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t.layoutLabel}
            <select
              value={layout}
              disabled={readOnly}
              onChange={(e) => setLayout((e.target as HTMLSelectElement).value as 'bubble' | 'flat')}
              data-testid="prefs-layout-select"
            >
              <option value="bubble">bubble</option>
              <option value="flat">flat</option>
            </select>
          </label>
          <label>
            {t.motionLabel}
            <select
              value={motion}
              disabled={readOnly}
              onChange={(e) => setMotion((e.target as HTMLSelectElement).value as 'quiet' | 'normal' | 'lively')}
              data-testid="prefs-motion-select"
            >
              <option value="quiet">quiet</option>
              <option value="normal">normal</option>
              <option value="lively">lively</option>
            </select>
          </label>
          <label>
            <input
              type="checkbox"
              checked={enterToSend}
              disabled={readOnly}
              onChange={(e) => setEnterToSend((e.target as HTMLInputElement).checked)}
              data-testid="prefs-enter-checkbox"
            />
            {t.enterToSendLabel}
          </label>
          <label>
            <input
              type="checkbox"
              checked={autoRecall}
              disabled={readOnly}
              onChange={(e) => setAutoRecall((e.target as HTMLInputElement).checked)}
              data-testid="prefs-recall-checkbox"
            />
            {t.autoRecallLabel}
          </label>
          <label>
            {t.bgAfterSecLabel}
            <input value={bgSec} disabled={readOnly} onInput={(e) => setBgSec((e.target as HTMLInputElement).value)} data-testid="prefs-bgsec-input" />
          </label>
          <label>
            {t.memLimitGroupLabel}
            <input value={memGroup} disabled={readOnly} onInput={(e) => setMemGroup((e.target as HTMLInputElement).value)} data-testid="prefs-mem-group-input" />
          </label>
          <label>
            {t.memLimitBotLabel}
            <input value={memBot} disabled={readOnly} onInput={(e) => setMemBot((e.target as HTMLInputElement).value)} data-testid="prefs-mem-bot-input" />
          </label>
          <label>
            {t.memLimitTeamLabel}
            <input value={memTeam} disabled={readOnly} onInput={(e) => setMemTeam((e.target as HTMLInputElement).value)} data-testid="prefs-mem-team-input" />
          </label>
          <button type="button" disabled={readOnly} data-testid="prefs-save-btn" onClick={() => void handleSavePrefs()}>
            {t.save}
          </button>
        </div>
      </section>

      {/* 分组（楼层）管理 */}
      <section data-testid="settings-sections-section">
        <h3>{t.sectionsHeading}</h3>
        <ul class="pixel-manage-panel__items" data-testid="sections-list">
          {sections.map((sec) => (
            <li key={sec.id} data-testid={`section-row-${sec.id}`}>
              <span>{sec.name}</span>
              <button
                type="button"
                disabled={readOnly}
                data-testid={`section-delete-${sec.id}`}
                onClick={() =>
                  setConfirmBox({
                    message: t.sectionDeleteConfirm,
                    run: async () => {
                      if (!requireSystemConfirm(true).ok) return
                      const res = await call('section-delete', { id: sec.id })
                      if (!res.ok) setErrorText(formatManageError(lang, res))
                    }
                  })
                }
              >
                {t.delete}
              </button>
            </li>
          ))}
        </ul>
        <div class="pixel-manage-panel__form">
          <label>
            {t.sectionNameLabel}
            <input value={sectionName} disabled={readOnly} onInput={(e) => setSectionName((e.target as HTMLInputElement).value)} data-testid="section-name-input" />
          </label>
          <button type="button" disabled={readOnly} data-testid="section-add-btn" onClick={() => void handleAddSection()}>
            {t.sectionAddBtn}
          </button>
        </div>
      </section>

      {/* 本机外观与语言（只读宿主下仍可切换） */}
      <section data-testid="settings-local-section">
        <h3>{t.localHeading}</h3>
        <div class="pixel-manage-panel__form">
          <label>
            {t.appearanceLabel}
            <select
              value={appearance}
              onChange={(e) => handleAppearanceChange((e.target as HTMLSelectElement).value as LocalAppearance)}
              data-testid="local-appearance-select"
            >
              <option value="system">system</option>
              <option value="light">light</option>
              <option value="dark">dark</option>
            </select>
          </label>
          <label>
            {t.languageLabel}
            <select
              value={localLang}
              onChange={(e) => handleLanguageChange((e.target as HTMLSelectElement).value as LocalLanguage)}
              data-testid="local-language-select"
            >
              <option value="system">system</option>
              <option value="zh-CN">zh-CN</option>
            <option value="en">en</option>
          </select>
        </label>
      </div>
    </section>

      {/* 音效：静音与音量是本机偏好，只读宿主下仍可调整（electron-office-sound-engine） */}
      <section data-testid="settings-sound-section">
        <h3>{t.soundHeading}</h3>
        <div class="pixel-manage-panel__form">
          <label>
            <input
              type="checkbox"
              checked={sound.muted}
              onChange={(e) => handleSoundChange({ muted: (e.target as HTMLInputElement).checked })}
              data-testid="prefs-sound-mute-checkbox"
            />
            {t.soundMutedLabel}
          </label>
          <label>
            {t.soundVolumeLabel}
            <input
              type="range"
              min={0}
              max={100}
              step={10}
              value={sound.volume}
              aria-label={t.soundVolumeLabel}
              onInput={(e) => handleSoundChange({ volume: Number((e.target as HTMLInputElement).value) })}
              data-testid="prefs-sound-volume-range"
            />
            <span data-testid="prefs-sound-volume-value">{t.soundVolumeValue(sound.volume)}</span>
          </label>
        </div>
      </section>

      <HomeRouteSection lang={lang} />

      {/* 关于 DS Bot（走 update-check 应答，绝不读 state.version） */}
      <section data-testid="settings-about-section">
        <h3>{t.aboutHeading}</h3>
        <p data-testid="about-version-info">
          {t.aboutCurrentVersion}: {updateInfo?.current ?? '-'} | {t.aboutLatestVersion}: {updateInfo?.latest ?? '-'}
        </p>
        <div class="pixel-manage-panel__toolbar">
          <button
            type="button"
            disabled={readOnly}
            data-testid="about-update-install-btn"
            onClick={() =>
              setConfirmBox({
                message: t.aboutUpdateConfirm,
                run: async () => {
                  if (!requireSystemConfirm(true).ok) return
                  const res = await call('update-install', {})
                  if (!res.ok) setErrorText(formatManageError(lang, res))
                }
              })
            }
          >
            {t.aboutUpdateBtn}
          </button>
        </div>
      </section>

      {/* 诊断日志 */}
      <section data-testid="settings-diagnostics-section">
        <h3>{t.diagnosticsHeading}</h3>
        <div class="pixel-manage-panel__toolbar">
          <button type="button" data-testid="diagnostics-refresh-btn" onClick={() => void handleRefreshDiagnostics()}>
            {t.diagnosticsRefreshBtn}
          </button>
          <button
            type="button"
            disabled={readOnly}
            data-testid="diagnostics-clear-btn"
            onClick={() =>
              setConfirmBox({
                message: t.diagnosticsClearConfirm,
                run: async () => {
                  if (!requireSystemConfirm(true).ok) return
                  const res = await call('diagnostics-clear', {})
                  if (!res.ok) setErrorText(formatManageError(lang, res))
                }
              })
            }
          >
            {t.diagnosticsClearBtn}
          </button>
        </div>
        {diagSummary && <p data-testid="diagnostics-status">{diagSummary}</p>}
      </section>
    </div>
  )
}

const HOME_ROUTES: readonly RoutePreference[] = ['auto', 'lan', 'relay', 'tailscale']
const HOME_ROUTE_REFRESH_MS = 2_000

// 连接路线：选择只保存，对下一次连接生效；要马上使用就点「立即重连」。主进程不推送路线变化，页签开着时定时读取。
function HomeRouteSection({ lang }: { lang: Lang }): preact.JSX.Element {
  const t = SETTINGS_STRINGS[lang]
  const [homeRoute, setHomeRoute] = useState<PixelHomeRoute | null>(null)
  const [speed, setSpeed] = useState<SpeedTestState | null>(null)
  const [notSaved, setNotSaved] = useState(false)
  // 只采用最后一次读取的结果：保存之前发出的读取可能晚到，里面还是旧偏好
  const latest = useRef(0)

  const refresh = async (): Promise<void> => {
    const mine = ++latest.current
    const [next, nextSpeed] = await Promise.all([
      window.dshPixel?.getHomeRoute?.().catch(() => null),
      window.dshPixel?.homeSpeedTest?.('status').catch(() => null)
    ])
    if (mine !== latest.current) return
    setHomeRoute(next ?? null)
    setSpeed(nextSpeed ?? null)
  }

  const testSpeed = async (action: PixelSpeedTestAction): Promise<void> => {
    const mine = ++latest.current
    const next = await window.dshPixel?.homeSpeedTest?.(action).catch(() => null)
    if (next != null && mine === latest.current) setSpeed(next)
  }

  useEffect(() => {
    void refresh()
    const timer = setInterval(() => void refresh(), HOME_ROUTE_REFRESH_MS)
    return () => {
      clearInterval(timer)
      latest.current++
    }
  }, [])

  const choose = async (preference: RoutePreference): Promise<void> => {
    latest.current++
    const saved = (await window.dshPixel?.setHomeRoute?.(preference).catch(() => false)) ?? false
    setNotSaved(!saved)
    await refresh()
  }

  const retry = async (): Promise<void> => {
    await window.dshPixel?.retryHome?.().catch(() => {})
    await refresh()
  }

  const selectable = homeRoute?.routeSelectable === true
  const preference = homeRoute?.preference ?? 'auto'
  return (
    <section data-testid="settings-home-route-section">
      <h3>{t.homeRouteHeading}</h3>
      {homeRoute !== null && homeRoute.route !== '' && (
        <p data-testid="home-route-current">
          {t.homeRouteCurrent}: {routeTextIn(homeRoute.route, lang)}
        </p>
      )}
      {homeRoute?.routeProblem != null && (
        <p class="pixel-manage-panel__error" data-testid="home-route-problem">
          {routeTextIn(homeRoute.routeProblem, lang)}
        </p>
      )}
      {notSaved && (
        <p class="pixel-manage-panel__error" role="alert" data-testid="home-route-not-saved">
          {t.homeRouteNotSaved}
        </p>
      )}
      <div class="pixel-manage-panel__form">
        <label>
          {t.homeRouteHeading}
          <select
            value={preference}
            disabled={!selectable}
            onChange={(e) => {
              const select = e.target as HTMLSelectElement
              const chosen = select.value as RoutePreference
              select.value = preference // 存下之后才显示新的选择
              void choose(chosen)
            }}
            data-testid="home-route-select"
          >
            {HOME_ROUTES.map((value) => (
              <option key={value} value={value}>
                {t.homeRouteOptions[value]}
              </option>
            ))}
          </select>
        </label>
        <p data-testid="home-route-hint">{selectable ? t.homeRouteHint : t.homeRouteDisabled}</p>
      </div>
      {selectable && (
        <div class="pixel-manage-panel__toolbar">
          <button type="button" data-testid="home-route-retry" onClick={() => void retry()}>
            {t.homeRouteRetry}
          </button>
          {preference !== 'auto' && (
            <button type="button" data-testid="home-route-auto" onClick={() => void choose('auto')}>
              {t.homeRouteBackToAuto}
            </button>
          )}
        </div>
      )}
      <HomeSpeedTest lang={lang} registered={selectable} state={speed} act={(action) => void testSpeed(action)} />
    </section>
  )
}

interface HomeSpeedTestProps {
  lang: Lang
  registered: boolean
  state: SpeedTestState | null
  act(action: PixelSpeedTestAction): void
}

// 连接路线测速（route-speed-test）：能不能开始由主进程决定；进度、结果与剩余冷却随上面的定时读取更新。
function HomeSpeedTest({ lang, registered, state, act }: HomeSpeedTestProps): preact.JSX.Element {
  const t = SETTINGS_STRINGS[lang]
  const running = state?.phase === 'running'
  const cooling = !running && state !== null && state.cooldownMs > 0
  const describe = (r: SpeedTestRouteResult): string => {
    if (!r.ok) return routeTextIn(routeProblemText({ failures: { [r.route]: r.reason } })!, lang)
    const marks = [r.route === state?.fastest && t.homeSpeedTestFastest, r.route === state?.fastestTtfb && t.homeSpeedTestFastestTtfb]
    return [t.homeSpeedTestResult(t.homeRouteOptions[r.route], r.connectMs, r.ttfbMs, speedText(r.bytesPerSec)), ...marks.filter((m) => m !== false)].join(' · ')
  }
  return (
    <div data-testid="home-speed-test">
      <div class="pixel-manage-panel__toolbar">
        {running && registered ? (
          <button type="button" data-testid="home-speed-test-cancel" onClick={() => act('cancel')}>
            {t.homeSpeedTestCancel}
          </button>
        ) : (
          <button type="button" disabled={!registered || state === null || running || cooling} data-testid="home-speed-test-start" onClick={() => act('start')}>
            {t.homeSpeedTestStart}
          </button>
        )}
      </div>
      <p role="status" data-testid="home-speed-test-status">
        {!registered ? t.homeSpeedTestDisabled : running ? t.homeSpeedTestRunning : state?.phase === 'cancelled' && t.homeSpeedTestCancelled}
      </p>
      {registered && state !== null && state.results.length > 0 && (
        <ul class="pixel-manage-panel__items" data-testid="home-speed-test-results">
          {state.results.map((r) => (
            <li key={r.route} data-testid={`home-speed-test-${r.route}`}>
              {describe(r)}
            </li>
          ))}
        </ul>
      )}
      {registered && cooling && <p data-testid="home-speed-test-cooldown">{t.homeSpeedTestCooldown(Math.ceil(state.cooldownMs / 1000))}</p>}
      {registered && <p data-testid="home-speed-test-hint">{t.homeSpeedTestHint}</p>}
    </div>
  )
}
