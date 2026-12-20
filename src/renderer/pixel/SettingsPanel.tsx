// Electron 像素版系统设置面板容器（electron-office-settings-ui）：
// 聚合「模型与能力库」「集成与用量」「偏好与关于」三页签，支持带初始页签直达；
// 只读宿主下顶部展示只读横幅并禁用所有远端写入口，本机外观与语言仍可切换。
import { useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { SETTINGS_STRINGS } from './i18n'
import { SettingsAboutTab } from './SettingsAboutTab'
import { SettingsIntegrationsTab } from './SettingsIntegrationsTab'
import { SettingsModelsTab } from './SettingsModelsTab'
import { SettingsPrefsTab } from './SettingsPrefsTab'
import type { ClipboardAdapter } from './settings-integrations'
import type { LocalLanguage, StorageAdapter } from './settings-prefs'
import type { Lang } from './status'

export type SettingsTab = 'models' | 'integrations' | 'prefs' | 'about'

export interface SettingsPanelProps {
  lang: Lang
  team: PixelTeamPayload | null
  readOnly: boolean
  initialTab?: SettingsTab
  initialIntegrationSection?: 'im' | 'schedules' | 'usage' | 'secrets' | 'connectors' | 'mail'
  /** 定时日程里要定位并聚焦的目标行（小镇日历点日程跳转时携带）；其它入口不带。 */
  focusScheduleId?: string | null
  onClose(): void
  call?: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
  storage?: StorageAdapter
  clipboard?: ClipboardAdapter
  onLanguageChange?(lang: LocalLanguage): void
  onLogSummary?(summary: string): void
}

function defaultCall(endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> {
  return window.dshPixel.call(endpoint, payload)
}

export function SettingsPanel({
  lang,
  team,
  readOnly,
  initialTab = 'models',
  initialIntegrationSection,
  focusScheduleId,
  onClose,
  call = defaultCall,
  storage,
  clipboard,
  onLanguageChange,
  onLogSummary
}: SettingsPanelProps): preact.JSX.Element {
  const t = SETTINGS_STRINGS[lang]
  const [tab, setTab] = useState<SettingsTab>(initialTab)

  return (
    <section class="pixel-manage-panel" role="dialog" aria-modal="true" aria-label={t.settingsTitle} data-testid="settings-panel">
      <header class="pixel-manage-panel__head">
        <h2>{t.settingsTitle}</h2>
        <button type="button" onClick={onClose} aria-label={t.closePanel} data-testid="settings-panel-close">
          ×
        </button>
      </header>

      {readOnly && (
        <p class="pixel-manage-panel__readonly" data-testid="settings-readonly-banner">
          {t.readOnlyBanner}
        </p>
      )}

      <nav class="pixel-manage-panel__tabs" role="tablist">
        <button
          type="button"
          role="tab"
          autoFocus
          aria-selected={tab === 'models'}
          aria-controls="settings-panel-body"
          data-testid="settings-tab-models"
          onClick={() => setTab('models')}
        >
          {t.tabModels}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'integrations'}
          aria-controls="settings-panel-body"
          data-testid="settings-tab-integrations"
          onClick={() => setTab('integrations')}
        >
          {t.tabIntegrations}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'prefs'}
          aria-controls="settings-panel-body"
          data-testid="settings-tab-prefs"
          onClick={() => setTab('prefs')}
        >
          {t.tabPrefs}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'about'}
          aria-controls="settings-panel-body"
          data-testid="settings-tab-about"
          onClick={() => setTab('about')}
        >
          {t.tabAbout}
        </button>
      </nav>

      <div id="settings-panel-body" class="pixel-manage-panel__body">
        {tab === 'models' && (
          <SettingsModelsTab lang={lang} team={team} readOnly={readOnly} call={call} onLogSummary={onLogSummary} />
        )}
        {tab === 'integrations' && (
          <SettingsIntegrationsTab
            lang={lang}
            team={team}
            readOnly={readOnly}
            initialSection={initialIntegrationSection}
            focusScheduleId={focusScheduleId}
            call={call}
            clipboard={clipboard}
            onLogSummary={onLogSummary}
          />
        )}
        {tab === 'prefs' && (
          <SettingsPrefsTab
            lang={lang}
            team={team}
            readOnly={readOnly}
            call={call}
            storage={storage}
            onLanguageChange={onLanguageChange}
          />
        )}
        {tab === 'about' && <SettingsAboutTab lang={lang} />}
      </div>
    </section>
  )
}
