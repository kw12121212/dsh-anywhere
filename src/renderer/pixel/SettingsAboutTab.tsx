import { useEffect, useRef, useState } from 'preact/hooks'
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
  const homeBound = info?.homeBound === true
  const [sourceInput, setSourceInput] = useState('')
  /** 用户已输入 / 保存 / 清除更新源后，晚到的挂载快照不得覆盖它（快照只是初始值）；以后新增改 sourceInput 的入口也要置位 */
  const sourceTouchedRef = useRef(false)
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

  /** 把主进程的进度事件 / 挂载快照落到本页状态：自动流程（自动检查 → 自动下载 → 已校验）靠它驱动，安装仍走二次确认。 */
  const applyUpdate = (ev: OfficeUpdateProgressEvent): void => {
    setProgress(ev)
    switch (ev.phase) {
      case 'checking':
        break
      case 'up-to-date':
        setCheckResult({ ok: true, status: 'up-to-date', currentVersion: info?.version ?? '' })
        setDownloading(false)
        break
      case 'available':
        if (ev.candidate) {
          setCheckResult({ ok: true, status: 'available', currentVersion: info?.version ?? '', candidate: { key: '', ...ev.candidate } })
        }
        break
      case 'downloading':
      case 'verifying':
        setDownloading(true)
        setUpdateError(null)
        break
      case 'retrying':
        // 下载重试期间锁住手动按钮；检查重试（没有 downloadId）是后台在退避，不锁
        setDownloading(Boolean(ev.downloadId))
        setUpdateError(null)
        break
      case 'waiting-network':
        // 静止态：主进程没有在途下载，联网后自动继续，手动检查与手动下载（续传）也都可用
        setDownloading(false)
        setUpdateError(null)
        break
      case 'verified':
        setDownloading(false)
        if (ev.candidate && ev.downloadId && ev.actionKind) {
          setVerified({ ok: true, downloadId: ev.downloadId, version: ev.candidate.version, file: ev.candidate.file, sha256: ev.candidate.sha256, actionKind: ev.actionKind })
        }
        break
      case 'failed':
        setDownloading(false)
        // 没有 downloadId 的是检查失败（下载失败的状态里留着 downloadId）
        setUpdateError(
          ev.code === 'sha256-mismatch'
            ? t.aboutOfficeSha256Mismatch
            : `${ev.downloadId ? t.aboutOfficeDownloadFailed : t.aboutOfficeCheckFailed} (${ev.code ?? ''})`
        )
        break
    }
  }

  useEffect(() => {
    let active = true
    void client.officeAboutInfo().then((data) => {
      if (!active) return
      setInfo(data)
      // 已绑定家里电脑时以快照为准（绑定期间输入本来就不能保存，见规格 old-settings-while-bound）；否则用户已触碰就让路
      if (data.homeBound === true || !sourceTouchedRef.current) setSourceInput(data.updateSource ?? '')
      // 挂载时读快照：设置页随时可能关掉再开，进行中 / 已校验的状态要从主进程恢复
      const u = data.update
      if (u) {
        applyUpdate({
          downloadId: u.downloadId ?? '',
          receivedBytes: u.receivedBytes,
          totalBytes: u.totalBytes,
          percent: u.percent,
          phase: u.phase,
          attempt: u.attempt,
          nextRetryMs: u.nextRetryMs ?? undefined,
          code: u.code,
          candidate: u.candidate,
          actionKind: u.actionKind
        })
      }
    })
    const sub = client.onOfficeUpdateProgress((ev) => {
      if (active) applyUpdate(ev)
    })
    return () => {
      active = false
      sub.close()
    }
  }, [api])

  const handleSaveSource = async (): Promise<void> => {
    // 挂载快照未到、用户也没输入过：输入框还是空串，点保存会把空串发给主进程、清掉已存的更新源；此时不提交，等快照到达或用户输入后再保存
    if (info === null && !sourceTouchedRef.current) return
    sourceTouchedRef.current = true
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
    sourceTouchedRef.current = true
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

  // 进度条只在下载 / 校验 / 重试 / 等待网络且已有进度时显示（已校验后保留 100% 的完成态，与既有手动链路一致）：检查中、已是最新不冒出 0% 进度条
  const showProgress =
    progress !== null &&
    ((progress.phase === 'downloading' || progress.phase === 'verifying' || progress.phase === 'retrying' || progress.phase === 'waiting-network') &&
      (progress.receivedBytes > 0 || progress.percent !== null) ||
      (progress.phase === 'verified' && progress.percent === 100))
  const retrySeconds = progress?.nextRetryMs !== undefined && progress.nextRetryMs !== null ? Math.max(1, Math.ceil(progress.nextRetryMs / 1000)) : 0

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
          readOnly={homeBound}
          onInput={(e) => {
            sourceTouchedRef.current = true
            setSourceInput((e.target as HTMLInputElement).value)
          }}
        />
      </label>
      {homeBound && <p data-testid="about-home-bound">{t.aboutOfficeHomeBound}</p>}
      <div class="pixel-settings-actions">
        <button type="button" disabled={homeBound} onClick={() => void handleSaveSource()} data-testid="about-update-source-save">
          {t.aboutOfficeSourceSave}
        </button>
        <button type="button" disabled={homeBound} onClick={() => void handleClearSource()} data-testid="about-update-source-clear">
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

      {/* 自动流程的状态行：主进程在后台自动检查 / 重试 / 等待网络时可见（手动检查由按钮文案体现） */}
      {!checking && progress?.phase === 'checking' && <p data-testid="about-update-checking">{t.aboutOfficeAutoChecking}</p>}
      {progress?.phase === 'retrying' && (
        <p role="status" data-testid="about-update-retrying">
          {t.aboutOfficeRetrying.replace('{attempt}', String(progress.attempt ?? 1)).replace('{seconds}', String(retrySeconds))}
        </p>
      )}
      {progress?.phase === 'waiting-network' && (
        <p role="status" data-testid="about-update-waiting-network">
          {t.aboutOfficeWaitingNetwork}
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

      {showProgress && progress && (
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
