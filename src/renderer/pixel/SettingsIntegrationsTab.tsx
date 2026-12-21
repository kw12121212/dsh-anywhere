// 系统设置「集成与用量」页签（electron-office-settings-ui）：
// 消费 settings-integrations.ts 全部导出：IM 接入、定时日程、矢量 SVG 用量图表（IANA 时区）、
// 密钥管理（外部密钥只读）、连接器（DeviceCodeClipboard 设备码复制与清理）与邮箱管理。
import { useEffect, useRef, useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { formatManageError, SETTINGS_STRINGS } from './i18n'
import {
  buildUsagePayload,
  computeUsageMetrics,
  DeviceCodeClipboard,
  formatIntegrationLogSummary,
  isExternalSecretReadOnly,
  requireIntegrationConfirm,
  safeCount,
  type ClipboardAdapter,
  type SecretItem,
  type UsageTotals
} from './settings-integrations'
import type { Lang } from './status'

export interface SettingsIntegrationsTabProps {
  lang: Lang
  team: PixelTeamPayload | null
  readOnly: boolean
  initialSection?: 'im' | 'schedules' | 'usage' | 'secrets' | 'connectors' | 'mail'
  /** 小镇日历点日程跳转的目标行：该行带 data-target、高亮并在 schedules 加载后滚动到可视区且聚焦一次。 */
  focusScheduleId?: string | null
  call: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
  clipboard?: ClipboardAdapter
  onLogSummary?(summary: string): void
}

interface ConfirmBox {
  message: string
  run: () => Promise<void>
}

interface ScheduleItem {
  id: string
  sessionId?: string
  title?: string
  prompt?: string
  status?: string
  active?: boolean
  paused?: boolean
  canPause?: boolean
}

interface ImFieldDef {
  key: string
  label: string
  secret?: boolean
  options?: readonly (readonly [string, string])[]
}

// 对齐上游 ds-bot src/shared/im-platforms.js 平台目录
const IM_PLATFORM_CATALOG: Record<string, { name: string; fields: readonly ImFieldDef[] }> = {
  telegram: { name: 'Telegram', fields: [{ key: 'token', label: 'Bot token', secret: true }] },
  weixin: { name: 'WeChat', fields: [] },
  feishu: {
    name: 'Feishu / Lark',
    fields: [
      { key: 'domain', label: 'Edition', options: [['feishu', 'Feishu'], ['lark', 'Lark']] },
      { key: 'appId', label: 'App ID' },
      { key: 'appSecret', label: 'App Secret', secret: true }
    ]
  },
  dingtalk: {
    name: 'DingTalk',
    fields: [
      { key: 'clientId', label: 'Client ID' },
      { key: 'clientSecret', label: 'Client Secret', secret: true }
    ]
  },
  wecom: {
    name: 'WeCom',
    fields: [
      { key: 'botId', label: 'Bot ID' },
      { key: 'secret', label: 'Secret', secret: true }
    ]
  },
  qq: {
    name: 'QQ',
    fields: [
      { key: 'appId', label: 'App ID' },
      { key: 'appSecret', label: 'App Secret', secret: true }
    ]
  },
  discord: { name: 'Discord', fields: [{ key: 'token', label: 'Bot token', secret: true }] },
  slack: {
    name: 'Slack',
    fields: [
      { key: 'appToken', label: 'App-Level Token', secret: true },
      { key: 'botToken', label: 'Bot Token', secret: true }
    ]
  }
}

type ScheduleWhenKind = 'at' | 'daily' | 'weekly' | 'every'

const defaultClipboard: ClipboardAdapter = {
  readText() {
    return ''
  },
  writeText(text: string) {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(text)
    }
  }
}

export function SettingsIntegrationsTab({
  lang,
  team,
  readOnly,
  call,
  clipboard = defaultClipboard,
  focusScheduleId = null,
  onLogSummary
}: SettingsIntegrationsTabProps): preact.JSX.Element {
  const t = SETTINGS_STRINGS[lang]
  const [errorText, setErrorText] = useState<string | null>(null)
  const [confirmBox, setConfirmBox] = useState<ConfirmBox | null>(null)

  // IM
  const imState = (team as { im?: { platforms?: string[]; accounts?: { id: string; platform?: string; botId?: string }[] } } | null)?.im
  const imPlatforms = Array.isArray(imState?.platforms) && imState!.platforms!.length > 0 ? imState!.platforms! : ['feishu', 'telegram']
  const imAccounts = Array.isArray(imState?.accounts) ? imState!.accounts! : []
  const bots = Array.isArray(team?.bots) ? (team!.bots as { id: string; name?: string; sessionId?: string }[]) : []
  const [imPlatform, setImPlatform] = useState(imPlatforms[0] ?? 'feishu')
  const [imBotId, setImBotId] = useState(bots[0]?.id ?? '')
  const [imFields, setImFields] = useState<Record<string, string>>({})
  const currentImFields = IM_PLATFORM_CATALOG[imPlatform]?.fields ?? [{ key: 'token', label: 'Token', secret: true }]

  // Schedules（对齐 tech 4 种 when 形态：at / daily / weekly / every）
  const defaultTz = buildUsagePayload().timeZone
  const [schedules, setSchedules] = useState<ScheduleItem[]>([])
  const [schedTitle, setSchedTitle] = useState('')
  const [schedPrompt, setSchedPrompt] = useState('')
  const [schedKind, setSchedKind] = useState<ScheduleWhenKind>('daily')
  const [schedAt, setSchedAt] = useState('2026-12-31T09:00:00Z')
  const [schedTime, setSchedTime] = useState('09:00')
  const [schedTz, setSchedTz] = useState(defaultTz)
  /** 小镇日历点日程跳转的目标行（pixel-town-calendar）：schedules 加载后滚动到可视区并聚焦一次；目标行缺失时面板照常打开。 */
  const targetRowRef = useRef<HTMLLIElement | null>(null)
  const focusedTargetRef = useRef<string | null>(null)
  const [schedWeekdays, setSchedWeekdays] = useState('1,3,5')
  const [schedMinutes, setSchedMinutes] = useState('60')

  // Usage
  const [usageTotals, setUsageTotals] = useState<UsageTotals>({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0 })
  const [usageScanning, setUsageScanning] = useState(false)

  // Secrets
  const secretsRaw = (team as { secrets?: SecretItem[] } | null)?.secrets
  const secrets: SecretItem[] = Array.isArray(secretsRaw) ? secretsRaw : []
  const [secretName, setSecretName] = useState('')
  const [secretPurpose, setSecretPurpose] = useState('')
  const [secretValue, setSecretValue] = useState('')

  // Connectors & Device code
  const connectorsRaw = (team as { connectors?: { id: string; name?: string; connected?: boolean }[] } | null)?.connectors
  const connectors = Array.isArray(connectorsRaw) ? connectorsRaw : []
  const [deviceCode, setDeviceCode] = useState<string | null>(null)
  const deviceClipboardRef = useRef(new DeviceCodeClipboard())

  // Mail
  const [mailAddress, setMailAddress] = useState('')
  const [mailPassword, setMailPassword] = useState('')

  const loadSchedules = async (): Promise<void> => {
    const res = await call('schedules', {})
    if (res.ok) {
      const val = res.value as { tasks?: ScheduleItem[]; schedules?: ScheduleItem[]; items?: ScheduleItem[] } | ScheduleItem[] | null
      setSchedules(Array.isArray(val) ? val : (val?.tasks ?? val?.schedules ?? val?.items ?? []))
    }
  }

  const loadUsage = async (): Promise<void> => {
    const payload = buildUsagePayload()
    const res = await call('usage', payload)
    onLogSummary?.(formatIntegrationLogSummary('usage', 'load', res.ok))
    if (res.ok && res.value && typeof res.value === 'object') {
      // tech 登记形态：{owners[], models[], kinds[], rows[[hour, ownerIdx, modelIdx, kindIdx, input, cacheRead, cacheWrite, output, calls]], now, scanning}
      const v = res.value as { rows?: unknown[]; scanning?: unknown }
      setUsageScanning(v.scanning === true)
      let input = 0
      let cacheRead = 0
      let cacheWrite = 0
      let output = 0
      let calls = 0
      if (Array.isArray(v.rows)) {
        for (const row of v.rows) {
          if (!Array.isArray(row) || row.length < 9) continue
          input += safeCount(row[4])
          cacheRead += safeCount(row[5])
          cacheWrite += safeCount(row[6])
          output += safeCount(row[7])
          calls += safeCount(row[8])
        }
      }
      setUsageTotals({ input, cacheRead, cacheWrite, output, calls })
    }
  }

  useEffect(() => {
    void loadSchedules()
    void loadUsage()
  }, [])

  useEffect(() => {
    if (focusScheduleId === null || focusScheduleId === undefined) return
    if (focusedTargetRef.current === focusScheduleId) return // 只聚焦一次
    const row = targetRowRef.current
    if (row === null) return // 尚未加载到、或目标行不在返回列表里
    row.scrollIntoView?.({ block: 'nearest' })
    row.focus({ preventScroll: true })
    focusedTargetRef.current = focusScheduleId
  }, [focusScheduleId, schedules])

  const metrics = computeUsageMetrics(usageTotals)
  const barMax = Math.max(metrics.totalTokens, 1)

  const handleAddIm = async (): Promise<void> => {
    if (readOnly) return
    const fields: Record<string, string> = {}
    for (const f of currentImFields) {
      const val = (imFields[f.key] ?? (f.options ? f.options[0][0] : '')).trim()
      if (val !== '') fields[f.key] = val
    }
    if (currentImFields.length > 0 && Object.keys(fields).length === 0) return
    const res = await call('im-add', { platform: imPlatform, botId: imBotId || bots[0]?.id || '', fields })
    // 提交后清空全部 IM 字段，绝不回显或写日志
    setImFields({})
    onLogSummary?.(formatIntegrationLogSummary('im', 'add', res.ok))
    if (!res.ok) setErrorText(formatManageError(lang, res))
  }

  const handleAddSchedule = async (): Promise<void> => {
    if (readOnly || !schedTitle.trim() || !schedPrompt.trim()) return
    const tz = schedTz.trim() || defaultTz
    let when: Record<string, unknown>
    if (schedKind === 'at') {
      when = { kind: 'at', at: schedAt.trim() }
    } else if (schedKind === 'weekly') {
      const days = schedWeekdays
        .split(',')
        .map((s) => Number(s.trim()))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 7)
      when = { kind: 'weekly', time: schedTime.trim() || '09:00', timeZone: tz, weekdays: days.length > 0 ? days : [1] }
    } else if (schedKind === 'every') {
      when = { kind: 'every', minutes: Math.max(1, Math.floor(Number(schedMinutes) || 60)) }
    } else {
      when = { kind: 'daily', time: schedTime.trim() || '09:00', timeZone: tz }
    }
    const res = await call('schedule-create', {
      target: imBotId || bots[0]?.id || '',
      title: schedTitle.trim(),
      prompt: schedPrompt.trim(),
      when
    })
    onLogSummary?.(formatIntegrationLogSummary('schedule', 'create', res.ok))
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    setSchedTitle('')
    setSchedPrompt('')
    await loadSchedules()
  }

  const handleAddSecret = async (): Promise<void> => {
    if (readOnly || !secretName.trim() || !secretValue.trim()) return
    const res = await call('secret-set', {
      name: secretName.trim(),
      purpose: secretPurpose.trim() || 'settings',
      value: secretValue
    })
    setSecretValue('')
    onLogSummary?.(formatIntegrationLogSummary('secret', 'set', res.ok))
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    setSecretName('')
    setSecretPurpose('')
  }

  const handleAddMail = async (): Promise<void> => {
    if (readOnly || !mailAddress.trim() || !mailPassword.trim()) return
    const res = await call('mail-account-add', { address: mailAddress.trim(), password: mailPassword })
    setMailPassword('')
    onLogSummary?.(formatIntegrationLogSummary('connector', 'mail-add', res.ok))
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    setMailAddress('')
  }

  return (
    <div data-testid="settings-integrations-tab">
      {errorText && (
        <p class="pixel-manage-panel__error" role="alert" data-testid="settings-integrations-error">
          {errorText}
        </p>
      )}
      {confirmBox && (
        <div class="pixel-manage-panel__confirm" role="alertdialog" data-testid="settings-integrations-confirm">
          <p>{confirmBox.message}</p>
          <button
            type="button"
            disabled={readOnly}
            data-testid="settings-integrations-confirm-ok"
            onClick={() => {
              const act = confirmBox
              setConfirmBox(null)
              void act.run()
            }}
          >
            {t.confirm}
          </button>
          <button type="button" data-testid="settings-integrations-confirm-cancel" onClick={() => setConfirmBox(null)}>
            {t.cancel}
          </button>
        </div>
      )}

      {/* 用量矢量 SVG 图表 */}
      <section data-testid="settings-usage-section">
        <h3>{t.usageHeading}</h3>
        {usageScanning && (
          <p class="pixel-manage-panel__info" data-testid="usage-scanning-hint">
            {t.usageScanning}
          </p>
        )}
        <p data-testid="usage-metrics-summary">
          {t.usageTotalTokens}: {metrics.totalTokens} | {t.usageShownInput}: {metrics.shownInput} | {t.usageCacheHitRate}:{' '}
          {Math.round(metrics.cacheHitRate * 100)}%
        </p>
        <svg width="320" height="56" role="img" aria-label={t.usageHeading} data-testid="usage-chart-svg">
          <rect x="0" y="6" width={Math.max(4, Math.round((usageTotals.input / barMax) * 300))} height="12" fill="#4f8cff" />
          <rect x="0" y="22" width={Math.max(4, Math.round((usageTotals.cacheRead / barMax) * 300))} height="12" fill="#52c41a" />
          <rect x="0" y="38" width={Math.max(4, Math.round((usageTotals.output / barMax) * 300))} height="12" fill="#faad14" />
        </svg>
      </section>

      {/* IM 接入 */}
      <section data-testid="settings-im-section">
        <h3>{t.imHeading}</h3>
        <ul class="pixel-manage-panel__items">
          {imAccounts.map((acc) => (
            <li key={acc.id} data-testid={`im-row-${acc.id}`}>
              <span>
                {acc.platform ?? 'im'} — {acc.id}
              </span>
              <button
                type="button"
                disabled={readOnly}
                data-testid={`im-remove-${acc.id}`}
                onClick={() =>
                  setConfirmBox({
                    message: t.imRemoveConfirm,
                    run: async () => {
                      if (!requireIntegrationConfirm(true).ok) return
                      const res = await call('im-remove', { id: acc.id })
                      onLogSummary?.(formatIntegrationLogSummary('im', 'remove', res.ok))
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
            {t.imPlatformLabel}
            <select value={imPlatform} disabled={readOnly} onChange={(e) => setImPlatform((e.target as HTMLSelectElement).value)} data-testid="im-platform-select">
              {imPlatforms.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t.imBotLabel}
            <select value={imBotId} disabled={readOnly} onChange={(e) => setImBotId((e.target as HTMLSelectElement).value)} data-testid="im-bot-select">
              {bots.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name ?? b.id}
                </option>
              ))}
            </select>
          </label>
          {currentImFields.map((f) => (
            <label key={`${imPlatform}:${f.key}`}>
              {f.label}
              {f.options ? (
                <select
                  value={imFields[f.key] ?? f.options[0][0]}
                  disabled={readOnly}
                  onChange={(e) => setImFields((prev) => ({ ...prev, [f.key]: (e.target as HTMLSelectElement).value }))}
                  data-testid={`im-field-${f.key}`}
                >
                  {f.options.map(([val, lbl]) => (
                    <option key={val} value={val}>
                      {lbl}
                    </option>
                  ))}
                </select>
              ) : f.secret ? (
                <input
                  type="password"
                  value={imFields[f.key] ?? ''}
                  disabled={readOnly}
                  onInput={(e) => setImFields((prev) => ({ ...prev, [f.key]: (e.target as HTMLInputElement).value }))}
                  data-testid={`im-field-${f.key}`}
                />
              ) : (
                <input
                  type="text"
                  value={imFields[f.key] ?? ''}
                  disabled={readOnly}
                  onInput={(e) => setImFields((prev) => ({ ...prev, [f.key]: (e.target as HTMLInputElement).value }))}
                  data-testid={`im-field-${f.key}`}
                />
              )}
            </label>
          ))}
          <button type="button" disabled={readOnly} data-testid="im-add-submit" onClick={() => void handleAddIm()}>
            {t.imAddBtn}
          </button>
        </div>
      </section>

      {/* 定时日程 */}
      <section data-testid="settings-schedules-section">
        <h3>{t.schedulesHeading}</h3>
        <ul class="pixel-manage-panel__items" data-testid="schedules-list">
          {schedules.map((sc) => {
            // 真实应答的 status（active / paused）优先；没有 status 时按旧字段 active、paused 回退
            const isActive = sc.status !== undefined ? sc.status === 'active' : sc.active !== undefined ? sc.active : !sc.paused
            const sessionId = typeof sc.sessionId === 'string' ? sc.sessionId.trim() : ''
            const hasSession = sessionId.length > 0
            const isTarget = focusScheduleId !== null && focusScheduleId !== undefined && sc.id === focusScheduleId
            return (
              <li
                key={sc.id}
                data-testid={`schedule-row-${sc.id}`}
                data-target={isTarget ? 'true' : undefined}
                class={isTarget ? 'pixel-manage-panel__item--target' : undefined}
                tabIndex={isTarget ? -1 : undefined}
                ref={isTarget ? targetRowRef : undefined}
              >
                <span class="pixel-manage-panel__item-name">{sc.title ?? sc.id}</span>
                <div class="pixel-manage-panel__item-actions">
                  {sc.canPause !== false && (
                    <button
                      type="button"
                      disabled={readOnly || !hasSession}
                      data-testid={`schedule-pause-${sc.id}`}
                      onClick={async () => {
                        if (!hasSession) return
                        await call('schedule-pause', { sessionId, id: sc.id, active: !isActive })
                        await loadSchedules()
                      }}
                    >
                      {isActive ? t.schedulePauseBtn : t.scheduleResumeBtn}
                    </button>
                  )}
                  <button
                    type="button"
                    disabled={readOnly || !hasSession}
                    data-testid={`schedule-delete-${sc.id}`}
                    onClick={() => {
                      if (!hasSession) return
                      setConfirmBox({
                        message: t.scheduleDeleteConfirm,
                        run: async () => {
                          if (!requireIntegrationConfirm(true).ok) return
                          await call('schedule-delete', { sessionId, id: sc.id })
                          await loadSchedules()
                        }
                      })
                    }}
                  >
                    {t.delete}
                  </button>
                </div>
              </li>
            )
          })}
        </ul>
        <div class="pixel-manage-panel__form">
          <label>
            {t.scheduleTitleLabel}
            <input value={schedTitle} disabled={readOnly} onInput={(e) => setSchedTitle((e.target as HTMLInputElement).value)} data-testid="schedule-title-input" />
          </label>
          <label>
            {t.schedulePromptLabel}
            <input value={schedPrompt} disabled={readOnly} onInput={(e) => setSchedPrompt((e.target as HTMLInputElement).value)} data-testid="schedule-prompt-input" />
          </label>
          <label>
            kind
            <select
              value={schedKind}
              disabled={readOnly}
              onChange={(e) => setSchedKind((e.target as HTMLSelectElement).value as ScheduleWhenKind)}
              data-testid="schedule-kind-select"
            >
              <option value="daily">daily</option>
              <option value="weekly">weekly</option>
              <option value="at">at</option>
              <option value="every">every</option>
            </select>
          </label>
          {schedKind === 'at' && (
            <label>
              at
              <input value={schedAt} disabled={readOnly} onInput={(e) => setSchedAt((e.target as HTMLInputElement).value)} data-testid="schedule-at-input" />
            </label>
          )}
          {(schedKind === 'daily' || schedKind === 'weekly') && (
            <>
              <label>
                time
                <input value={schedTime} disabled={readOnly} onInput={(e) => setSchedTime((e.target as HTMLInputElement).value)} data-testid="schedule-time-input" />
              </label>
              <label>
                timeZone
                <input value={schedTz} disabled={readOnly} onInput={(e) => setSchedTz((e.target as HTMLInputElement).value)} data-testid="schedule-tz-input" />
              </label>
            </>
          )}
          {schedKind === 'weekly' && (
            <label>
              weekdays
              <input value={schedWeekdays} disabled={readOnly} onInput={(e) => setSchedWeekdays((e.target as HTMLInputElement).value)} data-testid="schedule-weekdays-input" />
            </label>
          )}
          {schedKind === 'every' && (
            <label>
              minutes
              <input value={schedMinutes} disabled={readOnly} onInput={(e) => setSchedMinutes((e.target as HTMLInputElement).value)} data-testid="schedule-minutes-input" />
            </label>
          )}
          <button type="button" disabled={readOnly} data-testid="schedule-add-submit" onClick={() => void handleAddSchedule()}>
            {t.scheduleAddBtn}
          </button>
        </div>
      </section>

      {/* 密钥管理 */}
      <section data-testid="settings-secrets-section">
        <h3>{t.secretsHeading}</h3>
        <ul class="pixel-manage-panel__items" data-testid="secrets-list">
          {secrets.map((sec) => {
            const extRo = isExternalSecretReadOnly(sec)
            return (
              <li key={sec.name} data-testid={`secret-row-${sec.name}`}>
                <span class="pixel-manage-panel__item-name">
                  {sec.name}
                  {extRo && <span class="pixel-manage-panel__item-sub">[{t.secretExternalBadge}]</span>}
                </span>
                {!extRo && (
                  <button
                    type="button"
                    disabled={readOnly}
                    data-testid={`secret-delete-${sec.name}`}
                    onClick={() =>
                      setConfirmBox({
                        message: t.secretDeleteConfirm,
                        run: async () => {
                          if (!requireIntegrationConfirm(true).ok) return
                          const res = await call('secret-delete', { name: sec.name })
                          onLogSummary?.(formatIntegrationLogSummary('secret', 'delete', res.ok))
                          if (!res.ok) setErrorText(formatManageError(lang, res))
                        }
                      })
                    }
                  >
                    {t.delete}
                  </button>
                )}
              </li>
            )
          })}
        </ul>
        <div class="pixel-manage-panel__form">
          <label>
            {t.secretNameLabel}
            <input value={secretName} disabled={readOnly} onInput={(e) => setSecretName((e.target as HTMLInputElement).value)} data-testid="secret-name-input" />
          </label>
          <label>
            {t.secretPurposeLabel}
            <input value={secretPurpose} disabled={readOnly} onInput={(e) => setSecretPurpose((e.target as HTMLInputElement).value)} data-testid="secret-purpose-input" />
          </label>
          <label>
            {t.secretValueLabel}
            <input
              type="password"
              value={secretValue}
              disabled={readOnly}
              onInput={(e) => setSecretValue((e.target as HTMLInputElement).value)}
              data-testid="secret-value-input"
            />
          </label>
          <button type="button" disabled={readOnly} data-testid="secret-add-submit" onClick={() => void handleAddSecret()}>
            {t.secretAddBtn}
          </button>
        </div>
      </section>

      {/* 连接器 */}
      <section data-testid="settings-connectors-section">
        <h3>{t.connectorsHeading}</h3>
        <div class="pixel-manage-panel__toolbar">
          <button
            type="button"
            disabled={readOnly}
            data-testid="connector-import-scan-btn"
            onClick={() => void call('connector-import-scan', {})}
          >
            {t.connectorImportScanBtn}
          </button>
          {deviceCode && (
            <>
              <button
                type="button"
                data-testid="connector-copy-code-btn"
                onClick={() => deviceClipboardRef.current.copy(clipboard, deviceCode)}
              >
                {t.connectorCopyCodeBtn}
              </button>
              <button
                type="button"
                data-testid="connector-clear-code-btn"
                onClick={() => {
                  deviceClipboardRef.current.clearIfUnchanged(clipboard)
                  setDeviceCode(null)
                }}
              >
                {t.connectorClearCodeBtn}
              </button>
            </>
          )}
        </div>
        <ul class="pixel-manage-panel__items" data-testid="connectors-list">
          {connectors.map((c) => (
            <li key={c.id} data-testid={`connector-row-${c.id}`}>
              <span>{c.name ?? c.id}</span>
              <div class="pixel-manage-panel__item-actions">
                <button
                  type="button"
                  disabled={readOnly}
                  data-testid={`connector-connect-${c.id}`}
                  onClick={async () => {
                    const res = await call('connector-connect', { id: c.id })
                    onLogSummary?.(formatIntegrationLogSummary('connector', 'connect', res.ok))
                    if (res.ok && res.value && typeof res.value === 'object' && typeof (res.value as { userCode?: unknown }).userCode === 'string') {
                      setDeviceCode((res.value as { userCode: string }).userCode)
                    }
                  }}
                >
                  {t.connectorConnectBtn}
                </button>
                <button
                  type="button"
                  disabled={readOnly}
                  data-testid={`connector-remove-${c.id}`}
                  onClick={() =>
                    setConfirmBox({
                      message: t.connectorRemoveConfirm,
                      run: async () => {
                        if (!requireIntegrationConfirm(true).ok) return
                        await call('connector-remove', { id: c.id })
                      }
                    })
                  }
                >
                  {t.delete}
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* 邮箱管理 */}
      <section data-testid="settings-mail-section">
        <h3>{t.mailHeading}</h3>
        <div class="pixel-manage-panel__form">
          <label>
            {t.mailAddressLabel}
            <input value={mailAddress} disabled={readOnly} onInput={(e) => setMailAddress((e.target as HTMLInputElement).value)} data-testid="mail-address-input" />
          </label>
          <label>
            {t.mailPasswordLabel}
            <input
              type="password"
              value={mailPassword}
              disabled={readOnly}
              onInput={(e) => setMailPassword((e.target as HTMLInputElement).value)}
              data-testid="mail-password-input"
            />
          </label>
          <button type="button" disabled={readOnly} data-testid="mail-add-submit" onClick={() => void handleAddMail()}>
            {t.mailAddBtn}
          </button>
        </div>
      </section>
    </div>
  )
}
