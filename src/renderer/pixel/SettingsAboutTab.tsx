import { useEffect, useState } from 'preact/hooks'
import type {
  OfficeAboutInfo,
  OfficeCheckUpdateResult,
  OfficeDownloadUpdateResult,
  OfficeInstallUpdateResult,
  OfficeUpdateProgressEvent,
  OfficeUpdateSourceResult
} from '../../main/pixel-channels'
import type { PixelSubscription } from './env'
import { SETTINGS_STRINGS } from './i18n'
import type { Lang } from './status'

export interface OfficeUpdateApi {
  officeAboutInfo(): Promise<OfficeAboutInfo>
  officeSetUpdateSource(sourceUrl: string): Promise<OfficeUpdateSourceResult>
  officeCheckUpdate(): Promise<OfficeCheckUpdateResult>
  officeDownloadUpdate(candidate: {
    version: string
    file: string
    sha256: string
    size?: number
  }): Promise<OfficeDownloadUpdateResult>
  officeInstallUpdate(downloadId: string): Promise<OfficeInstallUpdateResult>
  onOfficeUpdateProgress(listener: (event: OfficeUpdateProgressEvent) => void): PixelSubscription
  openSettings(): Promise<void>
}

export interface SettingsAboutTabProps {
  lang: Lang
  api?: OfficeUpdateApi
}

function defaultApi(): OfficeUpdateApi {
  return {
    officeAboutInfo: () =>
      window.dshPixel.officeAboutInfo?.() ??
      Promise.resolve({ appName: 'DSH Office', version: '', platform: 'linux', updateSource: null, diagEndpoint: '' }),
    officeSetUpdateSource: (s) =>
      window.dshPixel.officeSetUpdateSource?.(s) ?? Promise.resolve({ ok: false, reason: 'write-failed' }),
    officeCheckUpdate: () =>
      window.dshPixel.officeCheckUpdate?.() ?? Promise.resolve({ ok: false, code: 'no-source' }),
    officeDownloadUpdate: (c) =>
      window.dshPixel.officeDownloadUpdate?.(c) ?? Promise.resolve({ ok: false, code: 'no-source' }),
    officeInstallUpdate: (id) =>
      window.dshPixel.officeInstallUpdate?.(id) ?? Promise.resolve({ ok: false, code: 'invalid-download' }),
    onOfficeUpdateProgress: (l) =>
      window.dshPixel.onOfficeUpdateProgress?.(l) ?? { close: () => {} },
    openSettings: () => window.dshPixel.openSettings()
  }
}

export function SettingsAboutTab({ lang, api }: SettingsAboutTabProps): preact.JSX.Element {
  const t = SETTINGS_STRINGS[lang]
  const client = api ?? defaultApi()

  const [info, setInfo] = useState<OfficeAboutInfo | null>(null)
  const [sourceInput, setSourceInput] = useState('')
  const [sourceStatus, setSourceStatus] = useState<string | null>(null)
  const [sourceError, setSourceError] = useState<string | null>(null)

  const [checking, setChecking] = useState(false)
  const [checkResult, setCheckResult] = useState<OfficeCheckUpdateResult | null>(null)

  const [downloading, setDownloading] = useState(false)
  const [progress, setProgress] = useState<OfficeUpdateProgressEvent | null>(null)
  const [verified, setVerified] = useState<Extract<OfficeDownloadUpdateResult, { ok: true }> | null>(null)
  const [updateError, setUpdateError] = useState<string | null>(null)

  const [confirmOpen, setConfirmOpen] = useState(false)
  const [installNote, setInstallNote] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    void client.officeAboutInfo().then((data) => {
      if (!active) return
      setInfo(data)
      setSourceInput(data.updateSource ?? '')
    })
    const sub = client.onOfficeUpdateProgress((ev) => {
      if (active) setProgress(ev)
    })
    return () => {
      active = false
      sub.close()
    }
  }, [api])

  const handleSaveSource = async (): Promise<void> => {
    setSourceError(null)
    setSourceStatus(null)
    const res = await client.officeSetUpdateSource(sourceInput)
    if (!res.ok) {
      if (res.reason === 'https-only') setSourceError(t.aboutOfficeSourceHttpsOnly)
      else if (res.reason === 'has-credentials') setSourceError(t.aboutOfficeSourceCreds)
      else setSourceError(t.aboutOfficeSourceInvalid)
      return
    }
    setSourceInput(res.sourceUrl ?? '')
    setInfo((prev) => (prev ? { ...prev, updateSource: res.sourceUrl } : prev))
    setSourceStatus(res.sourceUrl ? t.aboutOfficeSourceSaved : t.aboutOfficeSourceCleared)
  }

  const handleClearSource = async (): Promise<void> => {
    setSourceError(null)
    setSourceStatus(null)
    const res = await client.officeSetUpdateSource('')
    if (res.ok) {
      setSourceInput('')
      setInfo((prev) => (prev ? { ...prev, updateSource: null } : prev))
      setSourceStatus(t.aboutOfficeSourceCleared)
    }
  }

  const handleCheck = async (): Promise<void> => {
    setChecking(true)
    setUpdateError(null)
    setVerified(null)
    setConfirmOpen(false)
    setInstallNote(null)
    const res = await client.officeCheckUpdate()
    setChecking(false)
    setCheckResult(res)
    if (!res.ok) {
      setUpdateError(`${t.aboutOfficeCheckFailed} (${res.code})`)
    }
  }

  const handleDownload = async (): Promise<void> => {
    if (!checkResult || !checkResult.ok || checkResult.status !== 'available') return
    setDownloading(true)
    setUpdateError(null)
    setVerified(null)
    setConfirmOpen(false)
    setProgress({ downloadId: '', receivedBytes: 0, totalBytes: checkResult.candidate.size ?? null, percent: 0, phase: 'downloading' })
    const res = await client.officeDownloadUpdate(checkResult.candidate)
    setDownloading(false)
    if (!res.ok) {
      if (res.code === 'sha256-mismatch') {
        setUpdateError(t.aboutOfficeSha256Mismatch)
      } else {
        setUpdateError(`${t.aboutOfficeDownloadFailed} (${res.code})`)
      }
      return
    }
    setVerified(res)
  }

  const handleConfirmInstall = async (): Promise<void> => {
    if (!verified) return
    setConfirmOpen(false)
    const res = await client.officeInstallUpdate(verified.downloadId)
    if (!res.ok) {
      setUpdateError(res.code === 'sha256-mismatch' ? t.aboutOfficeSha256Mismatch : `${t.aboutOfficeDownloadFailed} (${res.code})`)
      return
    }
    setInstallNote(t.aboutOfficeInstalled)
  }

  return (
    <div class="pixel-settings-section" data-testid="settings-about-tab" aria-label={t.aboutOfficeHeading}>
      <h3>{t.aboutOfficeHeading}</h3>
      <div class="pixel-settings-row" data-testid="about-office-version">
        <strong>{t.aboutOfficeVersion}: </strong>
        <span>
          {info?.appName ?? 'DSH Office'} v{info?.version ?? '—'}
        </span>
      </div>
      <div class="pixel-settings-row" data-testid="about-office-diag">
        <strong>{t.aboutOfficeDiag}: </strong>
        <span>{info?.diagEndpoint || t.aboutOfficeDiagUnset}</span>{' '}
        <button type="button" onClick={() => void client.openSettings()} data-testid="about-open-diag-settings">
          {t.aboutOfficeDiagOpen}
        </button>
      </div>

      <hr />

      <label class="pixel-settings-field">
        <span>{t.aboutOfficeSourceLabel}</span>
        <input
          type="url"
          value={sourceInput}
          placeholder={t.aboutOfficeSourcePlaceholder}
          aria-label={t.aboutOfficeSourceLabel}
          data-testid="about-update-source-input"
          onInput={(e) => setSourceInput((e.target as HTMLInputElement).value)}
        />
      </label>
      <div class="pixel-settings-actions">
        <button type="button" onClick={() => void handleSaveSource()} data-testid="about-update-source-save">
          {t.aboutOfficeSourceSave}
        </button>
        <button type="button" onClick={() => void handleClearSource()} data-testid="about-update-source-clear">
          {t.aboutOfficeSourceClear}
        </button>
        <button type="button" disabled={checking || downloading} onClick={() => void handleCheck()} data-testid="about-check-update-btn">
          {checking ? t.aboutOfficeChecking : t.aboutOfficeCheck}
        </button>
      </div>
      {sourceStatus && <p data-testid="about-source-status">{sourceStatus}</p>}
      {sourceError && (
        <p class="pixel-settings-error" role="alert" data-testid="about-source-error">
          {sourceError}
        </p>
      )}

      {checkResult?.ok && checkResult.status === 'up-to-date' && (
        <p data-testid="about-update-uptodate">{t.aboutOfficeUpToDate}</p>
      )}

      {checkResult?.ok && checkResult.status === 'available' && (
        <div class="pixel-settings-card" data-testid="about-update-candidate">
          <p>
            <strong>{t.aboutOfficeAvailable}: </strong>v{checkResult.candidate.version} ({checkResult.candidate.file})
          </p>
          <button
            type="button"
            disabled={downloading}
            onClick={() => void handleDownload()}
            data-testid="about-download-btn"
          >
            {downloading ? t.aboutOfficeDownloading : t.aboutOfficeDownload}
          </button>
        </div>
      )}

      {progress && (
        <div class="pixel-settings-progress" data-testid="about-download-progress">
          <progress max={100} value={progress.percent ?? 0} aria-label={t.aboutOfficeDownloading} />{' '}
          <span>
            {progress.phase === 'verifying'
              ? t.aboutOfficeVerifying
              : progress.percent !== null
                ? `${progress.percent}% (${progress.receivedBytes} B)`
                : `${progress.receivedBytes} B`}
          </span>
        </div>
      )}

      {updateError && (
        <p class="pixel-settings-error" role="alert" data-testid="about-update-error">
          {updateError}
        </p>
      )}

      {verified && (
        <div class="pixel-settings-card" data-testid="about-update-verified">
          <p>{t.aboutOfficeVerified}</p>
          <button type="button" onClick={() => setConfirmOpen(true)} data-testid="about-install-btn">
            {t.aboutOfficeInstall}
          </button>
        </div>
      )}

      {confirmOpen && verified && (
        <div
          class="pixel-settings-confirm"
          role="alertdialog"
          aria-modal="true"
          aria-label={t.aboutOfficeConfirmTitle}
          data-testid="about-install-confirm"
          style={{ border: '2px solid #eab308', padding: '10px', marginTop: '8px' }}
        >
          <p>
            <strong>{t.aboutOfficeConfirmTitle}</strong>
          </p>
          <p>{t.aboutOfficeConfirmBody}</p>
          <div class="pixel-settings-actions">
            <button type="button" onClick={() => void handleConfirmInstall()} data-testid="about-install-proceed">
              {t.aboutOfficeConfirmProceed}
            </button>
            <button type="button" onClick={() => setConfirmOpen(false)} data-testid="about-install-cancel">
              {t.aboutOfficeConfirmCancel}
            </button>
          </div>
        </div>
      )}

      {installNote && <p data-testid="about-install-note">{installNote}</p>}
    </div>
  )
}
