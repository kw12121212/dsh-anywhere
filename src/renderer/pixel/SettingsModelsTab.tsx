// 系统设置「模型与能力库」页签（electron-office-settings-ui）：
// 消费 settings-models.ts 全部导出；API Key 密码框不回显不写日志；
// 0.4.3 仅 Unknown endpoint 时按 shouldFallbackToLegacyModelsSave 回退；
// 编辑已有 MCP 时对 env/headers 仅展示键名、明示整表替换并要求全量重填（绝不提交占位文字或部分键）。
import { useEffect, useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { formatManageError, SETTINGS_STRINGS } from './i18n'
import {
  aggregateCapabilityState,
  formatProviderLogSummary,
  isLocalAgentRoute,
  PROVIDER_ID_RE,
  requireDeleteConfirm,
  shouldFallbackToLegacyModelsSave,
  validateApiKey,
  validateCapabilityName,
  type CapabilityState
} from './settings-models'
import type { Lang } from './status'

const CAPABILITY_PLACEHOLDER = '[SET]'

export interface ProviderSummary {
  id: string
  name?: string
  baseURL?: string
  hasKey?: boolean
  revision?: string | number
  models?: { id: string; name?: string }[]
}

export interface CapabilityItem {
  name: string
  kind: 'mcp' | 'skill' | 'pack'
  description?: string
  transport?: 'stdio' | 'streamable-http'
  command?: string
  args?: string[]
  url?: string
  env?: Record<string, string>
  headers?: Record<string, string>
  content?: string
  items?: string[]
  needsApproval?: boolean
}

export interface SettingsModelsTabProps {
  lang: Lang
  team: PixelTeamPayload | null
  readOnly: boolean
  call: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
  onLogSummary?(summary: string): void
}

interface ConfirmBox {
  message: string
  run: () => Promise<void>
}

function extractCapabilities(team: PixelTeamPayload | null): CapabilityItem[] {
  const raw = (team as { capabilities?: unknown } | null)?.capabilities
  if (Array.isArray(raw)) {
    return raw.filter((x): x is CapabilityItem => typeof x === 'object' && x !== null && typeof (x as { name?: unknown }).name === 'string')
  }
  if (typeof raw === 'object' && raw !== null) {
    const out: CapabilityItem[] = []
    for (const v of Object.values(raw as Record<string, unknown>)) {
      if (Array.isArray(v)) {
        for (const item of v) {
          if (typeof item === 'object' && item !== null && typeof (item as { name?: unknown }).name === 'string') {
            out.push(item as CapabilityItem)
          }
        }
      }
    }
    return out
  }
  return []
}

function extractCapabilityStatuses(team: PixelTeamPayload | null): Record<string, CapabilityState> {
  const raw = (team as { capabilityStatuses?: unknown } | null)?.capabilityStatuses
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, CapabilityState> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const s = typeof v === 'string' ? v : (typeof v === 'object' && v !== null ? String((v as { status?: unknown }).status ?? '') : '')
    if (s === 'ready' || s === 'connecting' || s === 'needs-approval' || s === 'error') {
      out[k] = s
    }
  }
  return out
}

export function SettingsModelsTab({ lang, team, readOnly, call, onLogSummary }: SettingsModelsTabProps): preact.JSX.Element {
  const t = SETTINGS_STRINGS[lang]
  const [providers, setProviders] = useState<ProviderSummary[]>([])
  const [selectedProviderId, setSelectedProviderId] = useState<string>('')
  const [providerRevision, setProviderRevision] = useState<string | number | undefined>(undefined)
  const [fetchedModels, setFetchedModels] = useState<{ id: string; name?: string }[]>([])
  const [errorText, setErrorText] = useState<string | null>(null)
  const [infoText, setInfoText] = useState<string | null>(null)
  const [confirmBox, setConfirmBox] = useState<ConfirmBox | null>(null)

  // 新增服务商表单
  const [newProvId, setNewProvId] = useState('')
  const [newProvName, setNewProvName] = useState('')
  const [newProvBaseUrl, setNewProvBaseUrl] = useState('')
  const [newProvKey, setNewProvKey] = useState('')
  // 更新已有服务商 Key
  const [editProvKey, setEditProvKey] = useState('')

  // 能力库表单（新建或编辑已有 MCP）
  const [editingCapName, setEditingCapName] = useState<string | null>(null)
  const [capName, setCapName] = useState('')
  const [capKind, setCapKind] = useState<'mcp' | 'skill' | 'pack'>('skill')
  const [capDesc, setCapDesc] = useState('')
  const [capTransport, setCapTransport] = useState<'stdio' | 'streamable-http'>('stdio')
  const [capCommand, setCapCommand] = useState('')
  const [capUrl, setCapUrl] = useState('')
  const [capContent, setCapContent] = useState('')
  const [capEnvKeys, setCapEnvKeys] = useState<string[]>([])
  const [capEnvValues, setCapEnvValues] = useState<Record<string, string>>({})
  const [capHeaderKeys, setCapHeaderKeys] = useState<string[]>([])
  const [capHeaderValues, setCapHeaderValues] = useState<Record<string, string>>({})

  const bots = Array.isArray(team?.bots) ? (team!.bots as { id: string; name?: string }[]) : []
  const [attachBotId, setAttachBotId] = useState<string>(bots[0]?.id ?? '')
  useEffect(() => {
    if (!attachBotId && bots[0]?.id) setAttachBotId(bots[0].id)
  }, [bots, attachBotId])

  const capabilities = extractCapabilities(team)
  const capStatuses = extractCapabilityStatuses(team)

  const loadProviders = async (): Promise<void> => {
    const res = await call('providers', {})
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    const val = res.value as { providers?: ProviderSummary[]; list?: ProviderSummary[]; revision?: string | number } | ProviderSummary[] | null
    const list = Array.isArray(val) ? val : (val?.providers ?? val?.list ?? [])
    setProviders(list)
    if (val && !Array.isArray(val) && val.revision !== undefined) {
      setProviderRevision(val.revision)
    }
    if (!selectedProviderId && list[0]?.id) {
      setSelectedProviderId(list[0].id)
    }
  }

  useEffect(() => {
    void loadProviders()
  }, [])

  const handleAddProvider = async (): Promise<void> => {
    if (readOnly) return
    setErrorText(null)
    const id = newProvId.trim()
    if (!PROVIDER_ID_RE.test(id)) {
      setErrorText(t.providerIdLabel)
      return
    }
    const payload: Record<string, unknown> = {
      custom: true,
      provider: id,
      name: newProvName.trim() || id
    }
    if (newProvBaseUrl.trim()) payload.baseURL = newProvBaseUrl.trim()
    if (newProvKey.trim()) {
      const check = validateApiKey(newProvKey)
      if (!check.ok) {
        setErrorText(t.invalidApiKey)
        return
      }
      payload.key = check.value
    }
    const res = await call('provider-add', payload)
    // 提交后立即清空密码框，绝不回显或写日志
    setNewProvKey('')
    onLogSummary?.(formatProviderLogSummary('save', id, res.ok))
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    setNewProvId('')
    setNewProvName('')
    setNewProvBaseUrl('')
    await loadProviders()
  }

  const handleSetKey = async (): Promise<void> => {
    if (readOnly || !selectedProviderId) return
    setErrorText(null)
    const check = validateApiKey(editProvKey)
    if (!check.ok) {
      setErrorText(t.invalidApiKey)
      return
    }
    const res = await call('provider-key', { provider: selectedProviderId, value: check.value })
    setEditProvKey('')
    onLogSummary?.(formatProviderLogSummary('key-set', selectedProviderId, res.ok))
    if (!res.ok) setErrorText(formatManageError(lang, res))
  }

  const handleClearKey = async (): Promise<void> => {
    if (readOnly || !selectedProviderId) return
    const res = await call('provider-key', { provider: selectedProviderId, value: null })
    setEditProvKey('')
    onLogSummary?.(formatProviderLogSummary('key-clear', selectedProviderId, res.ok))
    if (!res.ok) setErrorText(formatManageError(lang, res))
  }

  const handleFetchModels = async (): Promise<void> => {
    if (!selectedProviderId) return
    setErrorText(null)
    const res = await call('provider-models', { provider: selectedProviderId })
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    const val = res.value as { models?: { id: string; name?: string }[] } | { id: string; name?: string }[] | null
    const list = Array.isArray(val) ? val : (val?.models ?? [])
    setFetchedModels(list)
  }

  // 保存模型列表：优先 provider-models-save；仅遇 0.4.3 Unknown endpoint 按 shouldFallbackToLegacyModelsSave 回退 provider-save
  const handleSaveModels = async (): Promise<void> => {
    if (readOnly || !selectedProviderId) return
    setErrorText(null)
    const modelsToSave = fetchedModels.length > 0 ? fetchedModels : [{ id: 'default-model', name: 'Default' }]
    const res = await call('provider-models-save', { provider: selectedProviderId, models: modelsToSave })
    if (res.ok) {
      onLogSummary?.(formatProviderLogSummary('save', selectedProviderId, true))
      return
    }
    const errMsg = res.reason === 'unsupported' ? 'Unknown endpoint' : ((res as { message?: string }).message ?? res.error)
    if (shouldFallbackToLegacyModelsSave({ code: res.code, message: errMsg })) {
      const fb = await call('provider-save', {
        provider: selectedProviderId,
        revision: providerRevision ?? 1,
        patch: { models: modelsToSave }
      })
      onLogSummary?.(formatProviderLogSummary('save', selectedProviderId, fb.ok))
      if (!fb.ok) setErrorText(formatManageError(lang, fb))
      return
    }
    onLogSummary?.(formatProviderLogSummary('save', selectedProviderId, false))
    setErrorText(formatManageError(lang, res))
  }

  const startEditCapability = (cap: CapabilityItem): void => {
    setEditingCapName(cap.name)
    setCapName(cap.name)
    setCapKind(cap.kind)
    setCapDesc(cap.description ?? '')
    setCapTransport(cap.transport ?? 'stdio')
    setCapCommand(cap.command ?? '')
    setCapUrl(cap.url ?? '')
    setCapContent(cap.content ?? '')
    const eKeys = cap.env ? Object.keys(cap.env) : []
    const hKeys = cap.headers ? Object.keys(cap.headers) : []
    setCapEnvKeys(eKeys)
    setCapHeaderKeys(hKeys)
    // 绝不把占位文字填入输入框；置为空字符串强制用户全量重填
    setCapEnvValues(Object.fromEntries(eKeys.map((k) => [k, ''])))
    setCapHeaderValues(Object.fromEntries(hKeys.map((k) => [k, ''])))
    setErrorText(null)
  }

  const handleSaveCapability = async (): Promise<void> => {
    if (readOnly) return
    setErrorText(null)
    const nameCheck = validateCapabilityName(capName)
    if (!nameCheck.ok) {
      setErrorText(t.capInvalidName)
      return
    }
    const payload: Record<string, unknown> = {
      name: nameCheck.name,
      kind: capKind
    }
    if (capDesc.trim()) payload.description = capDesc.trim()
    if (capKind === 'skill') {
      payload.content = capContent
    } else if (capKind === 'mcp') {
      payload.transport = capTransport
      if (capTransport === 'stdio' && capCommand.trim()) payload.command = capCommand.trim()
      if (capTransport === 'streamable-http' && capUrl.trim()) payload.url = capUrl.trim()

      // 编辑已有 MCP 方案 B：要求全量重填所有既有 env / headers 键，绝不提交占位文字或部分键
      if (capEnvKeys.length > 0) {
        const nextEnv: Record<string, string> = {}
        for (const k of capEnvKeys) {
          const v = (capEnvValues[k] ?? '').trim()
          if (v === '') {
            setErrorText(t.capEnvHeadersIncomplete)
            return
          }
          if (v === CAPABILITY_PLACEHOLDER) {
            setErrorText(t.capEnvHeadersPlaceholderError)
            return
          }
          nextEnv[k] = v
        }
        payload.env = nextEnv
      }
      if (capHeaderKeys.length > 0) {
        const nextHeaders: Record<string, string> = {}
        for (const k of capHeaderKeys) {
          const v = (capHeaderValues[k] ?? '').trim()
          if (v === '') {
            setErrorText(t.capEnvHeadersIncomplete)
            return
          }
          if (v === CAPABILITY_PLACEHOLDER) {
            setErrorText(t.capEnvHeadersPlaceholderError)
            return
          }
          nextHeaders[k] = v
        }
        payload.headers = nextHeaders
      }
    }
    const res = await call('capability-save', payload)
    onLogSummary?.(formatProviderLogSummary('capability-save', nameCheck.name, res.ok))
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    setEditingCapName(null)
    setCapName('')
    setCapDesc('')
    setCapContent('')
    setCapEnvKeys([])
    setCapEnvValues({})
    setCapHeaderKeys([])
    setCapHeaderValues({})
    setInfoText(nameCheck.name)
  }

  return (
    <div data-testid="settings-models-tab">
      {errorText && (
        <p class="pixel-manage-panel__error" role="alert" data-testid="settings-models-error">
          {errorText}
        </p>
      )}
      {infoText && (
        <p class="pixel-manage-panel__info" role="status" data-testid="settings-models-info">
          {infoText}
        </p>
      )}
      {confirmBox && (
        <div class="pixel-manage-panel__confirm" role="alertdialog" data-testid="settings-models-confirm">
          <p>{confirmBox.message}</p>
          <button
            type="button"
            disabled={readOnly}
            data-testid="settings-models-confirm-ok"
            onClick={() => {
              const act = confirmBox
              setConfirmBox(null)
              void act.run()
            }}
          >
            {t.confirm}
          </button>
          <button type="button" data-testid="settings-models-confirm-cancel" onClick={() => setConfirmBox(null)}>
            {t.cancel}
          </button>
        </div>
      )}

      <h3>{t.providersHeading}</h3>
      <ul class="pixel-manage-panel__items" data-testid="settings-providers-list">
        {providers.map((p) => (
          <li key={p.id} data-testid={`provider-row-${p.id}`}>
            <span class="pixel-manage-panel__item-name">
              {p.name ?? p.id}
              {isLocalAgentRoute(p.id) && <span class="pixel-manage-panel__item-sub">[{t.localRouteTag}]</span>}
            </span>
            <div class="pixel-manage-panel__item-actions">
              <button type="button" data-testid={`provider-select-${p.id}`} onClick={() => setSelectedProviderId(p.id)}>
                {p.id}
              </button>
              <button
                type="button"
                disabled={readOnly}
                data-testid={`provider-remove-${p.id}`}
                onClick={() =>
                  setConfirmBox({
                    message: t.removeProviderConfirm,
                    run: async () => {
                      if (!requireDeleteConfirm(true).ok) return
                      const res = await call('provider-remove', { provider: p.id })
                      onLogSummary?.(formatProviderLogSummary('remove', p.id, res.ok))
                      if (!res.ok) setErrorText(formatManageError(lang, res))
                      else await loadProviders()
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

      <div class="pixel-manage-panel__form" data-testid="provider-key-section">
        <label>
          {t.providerApiKeyLabel} ({selectedProviderId || '-'})
          <input
            type="password"
            value={editProvKey}
            placeholder={t.providerKeyPlaceholder}
            disabled={readOnly || !selectedProviderId}
            onInput={(e) => setEditProvKey((e.target as HTMLInputElement).value)}
            data-testid="provider-edit-key-input"
          />
        </label>
        <div class="pixel-manage-panel__form-actions">
          <button type="button" disabled={readOnly || !selectedProviderId} data-testid="provider-set-key-btn" onClick={() => void handleSetKey()}>
            {t.setKeyBtn}
          </button>
          <button type="button" disabled={readOnly || !selectedProviderId} data-testid="provider-clear-key-btn" onClick={() => void handleClearKey()}>
            {t.clearKeyBtn}
          </button>
          <button type="button" disabled={!selectedProviderId} data-testid="provider-fetch-models-btn" onClick={() => void handleFetchModels()}>
            {t.fetchModelsBtn}
          </button>
          <button type="button" disabled={readOnly || !selectedProviderId} data-testid="provider-save-models-btn" onClick={() => void handleSaveModels()}>
            {t.saveModelsBtn}
          </button>
        </div>
      </div>

      <div class="pixel-manage-panel__form" data-testid="provider-add-form">
        <label>
          {t.providerIdLabel}
          <input value={newProvId} disabled={readOnly} onInput={(e) => setNewProvId((e.target as HTMLInputElement).value)} data-testid="provider-add-id" />
        </label>
        <label>
          {t.providerNameLabel}
          <input value={newProvName} disabled={readOnly} onInput={(e) => setNewProvName((e.target as HTMLInputElement).value)} data-testid="provider-add-name" />
        </label>
        <label>
          {t.providerBaseUrlLabel}
          <input value={newProvBaseUrl} disabled={readOnly} onInput={(e) => setNewProvBaseUrl((e.target as HTMLInputElement).value)} data-testid="provider-add-baseurl" />
        </label>
        <label>
          {t.providerApiKeyLabel}
          <input
            type="password"
            value={newProvKey}
            disabled={readOnly}
            onInput={(e) => setNewProvKey((e.target as HTMLInputElement).value)}
            data-testid="provider-add-key"
          />
        </label>
        <button type="button" disabled={readOnly} data-testid="provider-add-submit" onClick={() => void handleAddProvider()}>
          {t.addProvider}
        </button>
      </div>

      <h3>{t.capabilitiesHeading}</h3>
      <ul class="pixel-manage-panel__items" data-testid="settings-capabilities-list">
        {capabilities.map((cap) => {
          const agg = aggregateCapabilityState([capStatuses[cap.name] ?? (cap.needsApproval ? 'needs-approval' : 'ready')])
          return (
            <li key={cap.name} data-testid={`capability-row-${cap.name}`}>
              <span class="pixel-manage-panel__item-name">
                [{cap.kind}] {cap.name} <span class="pixel-manage-panel__item-sub">({agg})</span>
              </span>
              <div class="pixel-manage-panel__item-actions">
                <button type="button" disabled={readOnly} data-testid={`capability-edit-${cap.name}`} onClick={() => startEditCapability(cap)}>
                  {t.save}
                </button>
                {agg === 'needs-approval' && (
                  <button
                    type="button"
                    disabled={readOnly}
                    data-testid={`capability-approve-${cap.name}`}
                    onClick={() => void call('capability-approve', { name: cap.name })}
                  >
                    {t.capApproveBtn}
                  </button>
                )}
                {attachBotId && (
                  <button
                    type="button"
                    disabled={readOnly}
                    data-testid={`capability-attach-${cap.name}`}
                    onClick={() => void call('bot-capability', { botId: attachBotId, name: cap.name, attached: true })}
                  >
                    {t.capAttachBtn}
                  </button>
                )}
                <button
                  type="button"
                  disabled={readOnly}
                  data-testid={`capability-delete-${cap.name}`}
                  onClick={() =>
                    setConfirmBox({
                      message: t.capDeleteConfirm,
                      run: async () => {
                        if (!requireDeleteConfirm(true).ok) return
                        const res = await call('capability-delete', { name: cap.name })
                        onLogSummary?.(formatProviderLogSummary('capability-delete', cap.name, res.ok))
                        if (!res.ok) setErrorText(formatManageError(lang, res))
                      }
                    })
                  }
                >
                  {t.delete}
                </button>
              </div>
            </li>
          )
        })}
      </ul>

      <div class="pixel-manage-panel__form" data-testid="capability-save-form">
        <label>
          {t.capNameLabel}
          <input value={capName} disabled={readOnly} onInput={(e) => setCapName((e.target as HTMLInputElement).value)} data-testid="cap-name-input" />
        </label>
        <label>
          {t.capKindLabel}
          <select value={capKind} disabled={readOnly} onChange={(e) => setCapKind((e.target as HTMLSelectElement).value as 'mcp' | 'skill' | 'pack')} data-testid="cap-kind-select">
            <option value="skill">skill</option>
            <option value="mcp">mcp</option>
            <option value="pack">pack</option>
          </select>
        </label>
        <label>
          {t.capDescLabel}
          <input value={capDesc} disabled={readOnly} onInput={(e) => setCapDesc((e.target as HTMLInputElement).value)} data-testid="cap-desc-input" />
        </label>
        {capKind === 'skill' && (
          <label>
            {t.capContentLabel}
            <textarea value={capContent} disabled={readOnly} onInput={(e) => setCapContent((e.target as HTMLTextAreaElement).value)} data-testid="cap-content-input" />
          </label>
        )}
        {capKind === 'mcp' && (
          <>
            <label>
              {t.capTransportLabel}
              <select
                value={capTransport}
                disabled={readOnly}
                onChange={(e) => setCapTransport((e.target as HTMLSelectElement).value as 'stdio' | 'streamable-http')}
                data-testid="cap-transport-select"
              >
                <option value="stdio">stdio</option>
                <option value="streamable-http">streamable-http</option>
              </select>
            </label>
            {capTransport === 'stdio' ? (
              <label>
                {t.capCommandLabel}
                <input value={capCommand} disabled={readOnly} onInput={(e) => setCapCommand((e.target as HTMLInputElement).value)} data-testid="cap-command-input" />
              </label>
            ) : (
              <label>
                {t.capUrlLabel}
                <input value={capUrl} disabled={readOnly} onInput={(e) => setCapUrl((e.target as HTMLInputElement).value)} data-testid="cap-url-input" />
              </label>
            )}
            {(editingCapName !== null || capEnvKeys.length > 0 || capHeaderKeys.length > 0) && (
              <p class="pixel-manage-panel__readonly" data-testid="mcp-env-headers-warning">
                {t.capEnvHeadersWarning}
              </p>
            )}
            {capEnvKeys.map((k) => (
              <label key={`env:${k}`}>
                env.{k}
                <input
                  type="password"
                  value={capEnvValues[k] ?? ''}
                  disabled={readOnly}
                  onInput={(e) => setCapEnvValues((prev) => ({ ...prev, [k]: (e.target as HTMLInputElement).value }))}
                  data-testid={`cap-env-input-${k}`}
                />
              </label>
            ))}
            {capHeaderKeys.map((k) => (
              <label key={`hdr:${k}`}>
                header.{k}
                <input
                  type="password"
                  value={capHeaderValues[k] ?? ''}
                  disabled={readOnly}
                  onInput={(e) => setCapHeaderValues((prev) => ({ ...prev, [k]: (e.target as HTMLInputElement).value }))}
                  data-testid={`cap-header-input-${k}`}
                />
              </label>
            ))}
          </>
        )}
        <button type="button" disabled={readOnly} data-testid="cap-save-submit" onClick={() => void handleSaveCapability()}>
          {t.addCapability}
        </button>
      </div>
    </div>
  )
}
