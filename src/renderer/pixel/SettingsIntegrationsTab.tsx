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
  title?: string
  prompt?: string
  paused?: boolean
}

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
  onLogSummary
}: SettingsIntegrationsTabProps): preact.JSX.Element {
  const t = SETTINGS_STRINGS[lang]
  const [errorText, setErrorText] = useState<string | null>(null)
  const [confirmBox, setConfirmBox] = useState<ConfirmBox | null>(null)

  // IM
  const imState = (team as { im?: { platforms?: string[]; accounts?: { id: string; platform?: string; botId?: string }[] } } | null)?.im
  const imPlatforms = Array.isArray(imState?.platforms) && imState!.platforms!.length > 0 ? imState!.platforms! : ['feishu', 'telegram']
  const imAccounts = Array.isArray(imState?.accounts) ? imState!.accounts! : []
  const bots = Array.isArray(team?.bots) ? (team!.bots as { id: string; name?: string }[]) : []
  const [imPlatform, setImPlatform] = useState(imPlatforms[0] ?? 'feishu')
  const [imBotId, setImBotId] = useState(bots[0]?.id ?? '')
  const [imSecret, setImSecret] = useState('')

  // Schedules
  const [schedules, setSchedules] = useState<ScheduleItem[]>([])
  const [schedTitle, setSchedTitle] = useState('')
  const [schedPrompt, setSchedPrompt] = useState('')

  // Usage
  const [usageTotals, setUsageTotals] = useState<UsageTotals>({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, calls: 0 })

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
      const val = res.value as { schedules?: ScheduleItem[]; items?: ScheduleItem[] } | ScheduleItem[] | null
      setSchedules(Array.isArray(val) ? val : (val?.schedules ?? val?.items ?? []))
    }
  }

  const loadUsage = async (): Promise<void> => {
    const payload = buildUsagePayload()
    const res = await call('usage', payload)
    onLogSummary?.(formatIntegrationLogSummary('usage', 'load', res.ok))
    if (res.ok && res.value && typeof res.value === 'object') {
      const v = res.value as { totals?: Partial<UsageTotals> } & Partial<UsageTotals>
      const src = v.totals ?? v
      setUsageTotals({
        input: safeCount(src.input),
        cacheRead: safeCount(src.cacheRead),
        cacheWrite: safeCount(src.cacheWrite),
        output: safeCount(src.output),
        calls: safeCount(src.calls)
      })
    }
  }

  useEffect(() => {
    void loadSchedules()
    void loadUsage()
  }, [])

  const metrics = computeUsageMetrics(usageTotals)
  const barMax = Math.max(metrics.totalTokens, 1)

  const handleAddIm = async (): Promise<void> => {
    if (readOnly || !imSecret.trim()) return
    const res = await call('im-add', { platform: imPlatform, botId: imBotId || bots[0]?.id || '', fields: { token: imSecret.trim() } })
    setImSecret('')
    onLogSummary?.(formatIntegrationLogSummary('im', 'add', res.ok))
    if (!res.ok) setErrorText(formatManageError(lang, res))
  }

  const handleAddSchedule = async (): Promise<void> => {
    if (readOnly || !schedTitle.trim() || !schedPrompt.trim()) return
    const res = await call('schedule-create', {
      target: imBotId || bots[0]?.id || '',
      title: schedTitle.trim(),
      prompt: schedPrompt.trim(),
      when: { kind: 'daily', hour: 9, minute: 0 }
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
          <label>
            {t.imSecretFieldLabel}
            <input
              type="password"
              value={imSecret}
              disabled={readOnly}
              onInput={(e) => setImSecret((e.target as HTMLInputElement).value)}
              data-testid="im-secret-input"
            />
          </label>
          <button type="button" disabled={readOnly} data-testid="im-add-submit" onClick={() => void handleAddIm()}>
            {t.imAddBtn}
          </button>
        </div>
      </section>

      {/* 定时日程 */}
      <section data-testid="settings-schedules-section">
        <h3>{t.schedulesHeading}</h3>
        <ul class="pixel-manage-panel__items" data-testid="schedules-list">
          {schedules.map((sc) => (
            <li key={sc.id} data-testid={`schedule-row-${sc.id}`}>
              <span>{sc.title ?? sc.id}</span>
              <div class="pixel-manage-panel__item-actions">
                <button
                  type="button"
                  disabled={readOnly}
                  data-testid={`schedule-pause-${sc.id}`}
                  onClick={async () => {
                    await call('schedule-pause', { id: sc.id, paused: !sc.paused })
                    await loadSchedules()
                  }}
                >
                  {sc.paused ? t.scheduleResumeBtn : t.schedulePauseBtn}
                </button>
                <button
                  type="button"
                  disabled={readOnly}
                  data-testid={`schedule-delete-${sc.id}`}
                  onClick={() =>
                    setConfirmBox({
                      message: t.scheduleDeleteConfirm,
                      run: async () => {
                        if (!requireIntegrationConfirm(true).ok) return
                        await call('schedule-delete', { id: sc.id })
                        await loadSchedules()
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
        <div class="pixel-manage-panel__form">
          <label>
            {t.scheduleTitleLabel}
            <input value={schedTitle} disabled={readOnly} onInput={(e) => setSchedTitle((e.target as HTMLInputElement).value)} data-testid="schedule-title-input" />
          </label>
          <label>
            {t.schedulePromptLabel}
            <input value={schedPrompt} disabled={readOnly} onInput={(e) => setSchedPrompt((e.target as HTMLInputElement).value)} data-testid="schedule-prompt-input" />
          </label>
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
