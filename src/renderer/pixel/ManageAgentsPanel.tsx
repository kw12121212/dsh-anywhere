// Electron 像素版 Agent 管理面板（electron-office-manage-core-ui）：
// 覆盖成员 Agent、DSH Agent（按 capabilities.agents 门控、兜底轮询重读 agent-chat）与本地 Agent（列表/刷新/模型/自定义增改删）。
import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { PixelCallResult } from '../../main/pixel-channels'
import type { PixelTeamPayload } from './env'
import { formatManageError, MANAGE_STRINGS } from './i18n'
import {
  buildAgentRenamePayload,
  buildAgentSendPayload,
  canAddDshAgent,
  isAgentWorking,
  latestActiveAgentSession,
  LocalAgentGenTracker,
  normalizeAgentSessionTitle,
  requireConfirmAction,
  resolveLocalAgentsPageStatus,
  splitLocalRoute,
  validateCustomLocalAgent,
  type AgentRecord,
  type AgentWorkEntry,
  type CustomLocalAgent,
  type LocalAgentsPageStatus,
  type LocalAgentsResponse
} from './manage-agents'
import type { Lang } from './status'

export type ManageAgentsTab = 'member' | 'dsh' | 'local'

export interface ManageAgentsPanelProps {
  lang: Lang
  team: PixelTeamPayload | null
  capabilities?: readonly string[]
  readOnly: boolean
  /** 连接是否在线（all-platform-chat-cache-first）：仅 online && syncFailed 时显示同步失败提示与重试；默认 true 兼容既有单测。 */
  online?: boolean
  initialTab?: ManageAgentsTab
  pollIntervalMs?: number
  onClose(): void
  call?: (endpoint: string, payload: Record<string, unknown>) => Promise<PixelCallResult>
}

interface ConfirmAction {
  key: string
  message: string
  run: () => Promise<void>
}

function defaultCall(endpoint: string, payload: Record<string, unknown>): Promise<PixelCallResult> {
  return window.dshPixel.call(endpoint, payload)
}

export function ManageAgentsPanel({
  lang,
  team,
  capabilities = [],
  readOnly,
  online = true,
  initialTab = 'dsh',
  pollIntervalMs = 2500,
  onClose,
  call = defaultCall
}: ManageAgentsPanelProps): preact.JSX.Element {
  const m = MANAGE_STRINGS[lang]
  const [tab, setTab] = useState<ManageAgentsTab>(initialTab)
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const [inFlight, setInFlight] = useState<ReadonlySet<string>>(() => new Set())
  const inFlightRef = useRef<Set<string>>(new Set())
  const [errorText, setErrorText] = useState<string | null>(null)
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)

  const effectiveCaps = useMemo(() => {
    if (capabilities.length > 0) return capabilities
    const raw = team?.capabilities
    return Array.isArray(raw) ? (raw as string[]) : []
  }, [capabilities, team])
  const supportsDshAgents = effectiveCaps.includes('agents')

  const agents = useMemo<AgentRecord[]>(() => {
    const raw = (team?.agents ?? []) as AgentRecord[]
    return Array.isArray(raw) ? raw : []
  }, [team])

  const memberAgents = useMemo<{ id: string; name: string; role?: string }[]>(() => {
    const raw = (team?.bots ?? []) as { id: string; name: string; role?: string; engine?: string }[]
    if (!Array.isArray(raw)) return []
    return raw.filter((b) => typeof b.engine === 'string' && b.engine !== '' && b.engine !== 'default')
  }, [team])

  const workAgents = useMemo<Record<string, AgentWorkEntry | undefined>>(() => {
    const work = (team?.work ?? {}) as { agents?: Record<string, AgentWorkEntry | undefined> }
    return work.agents ?? {}
  }, [team])

  // DSH Agent 交互状态
  const [selectedAgentId, setSelectedAgentId] = useState<string>('')
  const activeAgent = useMemo(
    () => agents.find((a) => a.id === selectedAgentId) ?? agents[0] ?? null,
    [agents, selectedAgentId]
  )
  const activeAgentId = activeAgent?.id ?? ''
  const activeAgentIdRef = useRef(activeAgentId)
  activeAgentIdRef.current = activeAgentId
  interface AgentChatState {
    agentId: string
    messages: { id: string; text: string }[]
    loading: boolean
    loadedOnce: boolean
    syncFailed: boolean
  }
  const freshAgentChat = (agentId: string): AgentChatState => ({
    agentId,
    messages: [],
    loading: agentId !== '',
    loadedOnce: false,
    syncFailed: false
  })
  // 按当前 activeAgent.id 作用域的会话状态（all-platform-chat-cache-first）：切 Agent 首帧不显示上一 Agent 消息/空态
  const [agentChat, setAgentChat] = useState<AgentChatState>(() => freshAgentChat(activeAgentId))
  const currentAgentChat = agentChat.agentId === activeAgentId ? agentChat : freshAgentChat(activeAgentId)
  const agentChatRef = useRef(currentAgentChat)
  agentChatRef.current = currentAgentChat
  const agentMessages = currentAgentChat.messages
  const agentLoading = activeAgentId !== '' && currentAgentChat.loading && agentMessages.length === 0
  const agentSyncFailed = currentAgentChat.syncFailed
  const updateAgentChat = (agentId: string, fn: (prev: AgentChatState) => AgentChatState): void => {
    if (activeAgentIdRef.current !== agentId) return
    setAgentChat((prev) => fn(prev.agentId === agentId ? prev : freshAgentChat(agentId)))
  }
  const parseAgentItems = (value: unknown): { id: string; text: string }[] => {
    const items = (value as { items?: { id?: string; text?: string }[] } | null)?.items
    return Array.isArray(items) ? items.map((it, idx) => ({ id: it.id ?? String(idx), text: it.text ?? '' })) : []
  }
  const agentChatGenRef = useRef(0)
  // 请求令牌/代际归属（R2）：agent-chat 单飞按「Agent → 请求令牌」记录，收尾只清仍属于本请求的标记；
  // 离开/返回页签或切 Agent 时旧请求的在途标记不得吞掉新请求或丢已排队的刷新。
  const agentReqTokenRef = useRef(0)
  const agentInFlightRef = useRef<Map<string, number>>(new Map())
  const agentQueuedRef = useRef<Set<string>>(new Set())
  const loadAgentChatRef = useRef<(() => void) | null>(null)
  const [agentDraft, setAgentDraft] = useState('')
  const [renameDraft, setRenameDraft] = useState('')

  // DSH Agent 兜底轮询重读 agent-chat（DSH Agent 会话不推 feed stream/message）：
  // 单飞 + 请求代际（切 Agent/离开即作废旧响应）；仅当前 Agent 尚无内容时先读本地缓存；轮询/重试不重读旧缓存
  useEffect(() => {
    if (tab !== 'dsh' || !supportsDshAgents || !activeAgent) {
      loadAgentChatRef.current = null
      return
    }
    const agentId = activeAgent.id
    let alive = true
    const gen = ++agentChatGenRef.current
    const isCurrent = (): boolean =>
      alive && mountedRef.current && agentChatGenRef.current === gen && activeAgentIdRef.current === agentId
    const loadChat = async (): Promise<void> => {
      if (!isCurrent()) return
      if (agentInFlightRef.current.has(agentId)) {
        // 同 Agent 至多一请求在途；期间的触发排队一次，由在途请求收尾时用当前活动页签的加载函数补发
        agentQueuedRef.current.add(agentId)
        return
      }
      const token = ++agentReqTokenRef.current
      agentQueuedRef.current.delete(agentId)
      agentInFlightRef.current.set(agentId, token)
      try {
        const current = agentChatRef.current.agentId === agentId ? agentChatRef.current : freshAgentChat(agentId)
        // 本地优先：仅当前 Agent 尚无内容时才先读缓存上屏，再刷新；轮询/重试不重读旧缓存。
        // 失败不清空缓存显示，也不把缓存当在线成功（置 syncFailed，仅 online 时显示提示与重试）
        if (current.messages.length === 0) {
          updateAgentChat(agentId, (prev) => ({ ...prev, loading: true }))
          const readCache = window.dshPixel?.offlineReadCache
          if (readCache) {
            try {
              const hit = await readCache('agent-chat', { agentId })
              if (!isCurrent()) return
              if (hit.hit) {
                const cached = parseAgentItems(hit.value)
                if (cached.length > 0) {
                  updateAgentChat(agentId, (prev) => ({ ...prev, messages: cached, loading: false, loadedOnce: true }))
                }
              }
            } catch {
              // 缓存读取异常不影响刷新
            }
          }
        }
        if (!isCurrent()) return
        const res = await call('agent-chat', { agentId })
        if (!isCurrent()) return
        if (!res.ok) {
          updateAgentChat(agentId, (prev) => ({ ...prev, loading: false, loadedOnce: true, syncFailed: true }))
          return
        }
        const fresh = parseAgentItems(res.value)
        updateAgentChat(agentId, (prev) => ({
          ...prev,
          messages: fresh,
          loading: false,
          loadedOnce: true,
          syncFailed: false
        }))
      } finally {
        if (agentInFlightRef.current.get(agentId) === token) {
          agentInFlightRef.current.delete(agentId)
          const queued = agentQueuedRef.current.delete(agentId)
          // 在途请求结束后若仍有排队的刷新且当前页签/Agent 需要它，立即用当前加载函数补发（不等下一次轮询）
          if (queued && mountedRef.current && activeAgentIdRef.current === agentId) {
            loadAgentChatRef.current?.()
          }
        }
      }
    }
    const retry = (): void => {
      void loadChat()
    }
    loadAgentChatRef.current = retry
    void loadChat()
    const timer = setInterval(() => {
      void loadChat()
    }, pollIntervalMs)
    return () => {
      alive = false
      clearInterval(timer)
      if (loadAgentChatRef.current === retry) loadAgentChatRef.current = null
    }
  }, [tab, supportsDshAgents, activeAgent?.id, pollIntervalMs, call])

  // 本地 Agent 状态
  const genTrackerRef = useRef(new LocalAgentGenTracker())
  const [localStatus, setLocalStatus] = useState<LocalAgentsPageStatus | null>(null)
  const [localModelsByRoute, setLocalModelsByRoute] = useState<Record<string, string[]>>({})
  const [customFormOpen, setCustomFormOpen] = useState(false)
  const [editingCustomId, setEditingCustomId] = useState<string | null>(null)
  const [customName, setCustomName] = useState('')
  const [customCommand, setCustomCommand] = useState('')
  const [customArgs, setCustomArgs] = useState('')

  const loadLocalAgents = async (refresh = false): Promise<void> => {
    const gen = genTrackerRef.current.next()
    const res = await call(refresh ? 'local-agent-refresh' : 'local-agents', {})
    if (!mountedRef.current || !genTrackerRef.current.isCurrent(gen)) return
    if (res.ok) {
      setLocalStatus(resolveLocalAgentsPageStatus({ ok: true, value: res.value as LocalAgentsResponse }))
    } else {
      setLocalStatus(resolveLocalAgentsPageStatus({ ok: false, code: res.code, message: formatManageError(lang, res) }))
    }
  }

  useEffect(() => {
    if (tab === 'local') {
      void loadLocalAgents(false)
    }
  }, [tab])

  const runWrite = async (key: string, fn: () => Promise<PixelCallResult>, onSuccess?: (val: unknown) => void): Promise<void> => {
    if (readOnly || inFlightRef.current.has(key)) return
    inFlightRef.current.add(key)
    setInFlight(new Set(inFlightRef.current))
    setErrorText(null)
    try {
      const res = await fn()
      if (!mountedRef.current) return
      if (!res.ok) {
        setErrorText(formatManageError(lang, res))
        return
      }
      onSuccess?.(res.value)
    } finally {
      inFlightRef.current.delete(key)
      if (mountedRef.current) {
        setInFlight(new Set(inFlightRef.current))
      }
    }
  }

  const handleSendAgent = async (): Promise<void> => {
    if (!activeAgent) return
    const built = buildAgentSendPayload(activeAgent, agentDraft)
    if (!built.ok) return
    await runWrite(`agent-send:${activeAgent.id}`, () => call('send', built.payload), () => {
      setAgentDraft('')
    })
  }

  const handleRenameSession = async (): Promise<void> => {
    if (!activeAgent) return
    const session = latestActiveAgentSession(activeAgent)
    if (!session) return
    const norm = normalizeAgentSessionTitle(renameDraft)
    if (!norm.ok) return
    const built = buildAgentRenamePayload(activeAgent.id, session.id, norm.title)
    if (!built.ok) return
    await runWrite(`agent-rename:${session.id}`, () => call('agent-rename', built.payload), () => {
      setRenameDraft('')
    })
  }

  const handleLoadLocalModels = async (route: string): Promise<void> => {
    const res = await call('local-agent-models', { route })
    if (!mountedRef.current) return
    if (!res.ok) {
      setErrorText(formatManageError(lang, res))
      return
    }
    const list = Array.isArray(res.value)
      ? (res.value as { id?: string; name?: string }[]).map((x) => x.name ?? x.id ?? '').filter(Boolean)
      : []
    setLocalModelsByRoute((prev) => ({ ...prev, [route]: list }))
  }

  const openNewCustomForm = (): void => {
    setEditingCustomId(null)
    setCustomName('')
    setCustomCommand('')
    setCustomArgs('')
    setErrorText(null)
    setCustomFormOpen(true)
  }

  const openEditCustomForm = (item: CustomLocalAgent): void => {
    setEditingCustomId(item.id)
    setCustomName(item.name)
    setCustomCommand(item.command)
    setCustomArgs(item.args.join(' '))
    setErrorText(null)
    setCustomFormOpen(true)
  }

  const submitCustomForm = async (): Promise<void> => {
    const argsList = customArgs
      .trim()
      .split(/\s+/)
      .filter((a) => a.length > 0)
    const check = validateCustomLocalAgent({ name: customName, command: customCommand, args: argsList })
    if (!check.ok) {
      setErrorText(check.reason === 'empty-name' ? m.localAgentNameEmpty : m.localAgentCommandEmpty)
      return
    }
    // 写后立即推进代次，防旧列表应答覆盖
    genTrackerRef.current.next()
    if (editingCustomId === null) {
      // local-agent-add 仅 {name, command, args[]}，无 env
      await runWrite('local-agent-add', () => call('local-agent-add', { name: check.value.name, command: check.value.command, args: check.value.args }), () => {
        setCustomFormOpen(false)
        void loadLocalAgents(false)
      })
    } else {
      await runWrite(
        `local-agent-update:${editingCustomId}`,
        () => call('local-agent-update', { id: editingCustomId, name: check.value.name, command: check.value.command, args: check.value.args }),
        () => {
          setCustomFormOpen(false)
          void loadLocalAgents(false)
        }
      )
    }
  }

  const allowAddDsh = canAddDshAgent(effectiveCaps, agents, readOnly)

  return (
    <section class="pixel-manage-panel" role="dialog" aria-modal="true" aria-label={m.manageAgentsTitle} data-testid="manage-agents-panel">
      <header class="pixel-manage-panel__head">
        <h2>{m.manageAgentsTitle}</h2>
        <button type="button" onClick={onClose} aria-label={m.closePanel} data-testid="manage-agents-close">
          ×
        </button>
      </header>

      {readOnly && (
        <p class="pixel-manage-panel__readonly" data-testid="manage-agents-readonly">
          {m.readOnlyHint}
        </p>
      )}
      {errorText && (
        <p class="pixel-manage-panel__error" role="alert" data-testid="manage-agents-error">
          {errorText}
        </p>
      )}

      {confirmAction && (
        <div class="pixel-manage-panel__confirm" role="alertdialog" data-testid="manage-agents-confirm">
          <p>{confirmAction.message}</p>
          <button
            type="button"
            disabled={readOnly || inFlight.has(confirmAction.key)}
            data-testid="manage-agents-confirm-ok"
            onClick={() => {
              const gate = requireConfirmAction(true)
              if (!gate.ok) return
              const act = confirmAction
              setConfirmAction(null)
              void act.run()
            }}
          >
            {m.confirm}
          </button>
          <button
            type="button"
            data-testid="manage-agents-confirm-cancel"
            onClick={() => {
              requireConfirmAction(false)
              setConfirmAction(null)
            }}
          >
            {m.cancel}
          </button>
        </div>
      )}

      <nav class="pixel-manage-panel__tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'member'} aria-controls="manage-agents-body" autoFocus data-testid="tab-member-agents" onClick={() => setTab('member')}>
          {m.tabMemberAgents}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'dsh'} aria-controls="manage-agents-body" data-testid="tab-dsh-agents" onClick={() => setTab('dsh')}>
          {m.tabDshAgents}
        </button>
        <button type="button" role="tab" aria-selected={tab === 'local'} aria-controls="manage-agents-body" data-testid="tab-local-agents" onClick={() => setTab('local')}>
          {m.tabLocalAgents}
        </button>
      </nav>

      {tab === 'member' && (
        <div id="manage-agents-body" class="pixel-manage-panel__body" data-testid="member-agents-view">
          {memberAgents.length === 0 ? (
            <p data-testid="member-agents-empty">{m.memberAgentsEmpty}</p>
          ) : (
            <ul class="pixel-manage-panel__items">
              {memberAgents.map((a) => (
                <li key={a.id} data-testid={`member-agent-${a.id}`}>
                  <span>{a.name}</span>
                  {a.role && <span>{a.role}</span>}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      {tab === 'dsh' && (
        <div id="manage-agents-body" class="pixel-manage-panel__body" data-testid="dsh-agents-view">
          {!supportsDshAgents ? (
            <p data-testid="dsh-agents-unsupported">{m.dshAgentUnsupported}</p>
          ) : (
            <>
              <div class="pixel-manage-panel__toolbar">
                {allowAddDsh && (
                  <button
                    type="button"
                    disabled={readOnly || inFlight.has('add-agent')}
                    data-testid="dsh-agent-add-btn"
                    onClick={() => void runWrite('add-agent', () => call('add-agent', {}))}
                  >
                    {m.dshAgentAdd}
                  </button>
                )}
              </div>

              {agents.length === 0 ? (
                <p data-testid="dsh-agents-empty">{m.dshAgentEmpty}</p>
              ) : (
                <div class="pixel-manage-panel__dsh-content">
                  <ul class="pixel-manage-panel__items">
                    {agents.map((a) => {
                      const working = isAgentWorking(a.id, workAgents)
                      const latest = latestActiveAgentSession(a)
                      return (
                        <li key={a.id} data-testid={`dsh-agent-${a.id}`}>
                          <button type="button" onClick={() => setSelectedAgentId(a.id)}>
                            {a.name} {working ? `(${m.dshAgentWorking})` : ''}
                          </button>
                          <div class="pixel-manage-panel__item-actions">
                            <button
                              type="button"
                              disabled={readOnly || inFlight.has(`agent-session:${a.id}`)}
                              data-testid={`dsh-agent-new-session-${a.id}`}
                              onClick={() => void runWrite(`agent-session:${a.id}`, () => call('agent-session', { agentId: a.id }))}
                            >
                              {m.dshAgentNewSession}
                            </button>
                            {latest && (
                              <>
                                <button
                                  type="button"
                                  disabled={readOnly || inFlight.has(`agent-archive:${latest.id}`)}
                                  data-testid={`dsh-agent-archive-${a.id}`}
                                  onClick={() => void runWrite(`agent-archive:${latest.id}`, () => call('agent-archive', { agentId: a.id, sessionId: latest.id }))}
                                >
                                  {m.dshAgentArchive}
                                </button>
                                <button
                                  type="button"
                                  disabled={readOnly || inFlight.has(`agent-adopt:${latest.id}`)}
                                  data-testid={`dsh-agent-adopt-${a.id}`}
                                  onClick={() => void runWrite(`agent-adopt:${latest.id}`, () => call('agent-adopt', { agentId: a.id, sessionId: latest.id }))}
                                >
                                  {m.dshAgentAdopt}
                                </button>
                              </>
                            )}
                            {working && (
                              <button
                                type="button"
                                disabled={readOnly || inFlight.has(`stop-agent:${a.id}`)}
                                data-testid={`dsh-agent-stop-${a.id}`}
                                onClick={() => void runWrite(`stop-agent:${a.id}`, () => call('stop-agent', { agentId: a.id }))}
                              >
                                {m.dshAgentStop}
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={readOnly}
                              data-testid={`dsh-agent-remove-${a.id}`}
                              onClick={() =>
                                setConfirmAction({
                                  key: `remove-agent:${a.id}`,
                                  message: m.dshAgentRemoveConfirm(a.name),
                                  run: () => runWrite(`remove-agent:${a.id}`, () => call('remove-agent', { agentId: a.id }))
                                })
                              }
                            >
                              {m.dshAgentRemove}
                            </button>
                          </div>
                        </li>
                      )
                    })}
                  </ul>

                  {activeAgent && (
                    <div class="pixel-manage-panel__dsh-chat" data-testid="dsh-agent-chat">
                      <div class="pixel-manage-panel__rename">
                        <input
                          value={renameDraft}
                          onInput={(e) => setRenameDraft((e.target as HTMLInputElement).value)}
                          placeholder={m.dshAgentRename}
                          data-testid="dsh-agent-rename-input"
                        />
                        <button type="button" disabled={readOnly} data-testid="dsh-agent-rename-btn" onClick={() => void handleRenameSession()}>
                          {m.dshAgentRename}
                        </button>
                      </div>
                      {agentLoading && (
                        <p class="pixel-manage-panel__loading" data-testid="chat-loading">
                          {m.loading}
                        </p>
                      )}
                      {online && agentSyncFailed && (
                        <div class="pixel-manage-panel__sync-failed" role="status" data-testid="chat-sync-failed">
                          <span>{agentMessages.length > 0 ? m.syncFailed : m.syncFailedNoCache}</span>
                          <button
                            type="button"
                            data-testid="chat-sync-retry"
                            aria-label={m.syncRetry}
                            onClick={() => loadAgentChatRef.current?.()}
                          >
                            {m.syncRetry}
                          </button>
                        </div>
                      )}
                      <ul data-testid="dsh-agent-messages">
                        {agentMessages.map((msg) => (
                          <li key={msg.id}>{msg.text}</li>
                        ))}
                      </ul>
                      {activeAgentId !== '' && currentAgentChat.loadedOnce && !currentAgentChat.loading && !currentAgentChat.syncFailed && agentMessages.length === 0 && (
                        <p class="pixel-manage-panel__empty" data-testid="dsh-agent-empty">
                          {m.dshAgentChatEmpty}
                        </p>
                      )}
                      <div class="pixel-manage-panel__composer">
                        <input
                          value={agentDraft}
                          placeholder={m.dshAgentInputPlaceholder}
                          disabled={readOnly}
                          onInput={(e) => setAgentDraft((e.target as HTMLInputElement).value)}
                          data-testid="dsh-agent-send-input"
                        />
                        <button
                          type="button"
                          disabled={readOnly || agentDraft.trim() === ''}
                          data-testid="dsh-agent-send-btn"
                          onClick={() => void handleSendAgent()}
                        >
                          {m.dshAgentSend}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {tab === 'local' && (
        <div id="manage-agents-body" class="pixel-manage-panel__body" data-testid="local-agents-view">
          <div class="pixel-manage-panel__toolbar">
            <button type="button" data-testid="local-agents-refresh-btn" onClick={() => void loadLocalAgents(true)}>
              {m.localAgentRefresh}
            </button>
            <button type="button" disabled={readOnly} data-testid="local-agent-add-btn" onClick={openNewCustomForm}>
              {m.localAgentAdd}
            </button>
          </div>

          {localStatus?.kind === 'unsupported' && <p data-testid="local-agents-unsupported">{m.localAgentUnsupported}</p>}
          {localStatus?.kind === 'unavailable' && <p data-testid="local-agents-unavailable">{m.localAgentUnavailable}</p>}
          {localStatus?.kind === 'error' && <p data-testid="local-agents-error">{localStatus.message}</p>}

          {customFormOpen && (
            <div class="pixel-manage-panel__form" data-testid="local-agent-form">
              <label>
                {m.nameLabel}
                <input value={customName} onInput={(e) => setCustomName((e.target as HTMLInputElement).value)} data-testid="local-agent-name-input" />
              </label>
              <label>
                {m.localAgentCommand}
                <input value={customCommand} onInput={(e) => setCustomCommand((e.target as HTMLInputElement).value)} data-testid="local-agent-command-input" />
              </label>
              <label>
                {m.localAgentArgs}
                <input value={customArgs} onInput={(e) => setCustomArgs((e.target as HTMLInputElement).value)} data-testid="local-agent-args-input" />
              </label>
              <div class="pixel-manage-panel__form-actions">
                <button type="button" disabled={readOnly} data-testid="local-agent-form-submit" onClick={() => void submitCustomForm()}>
                  {editingCustomId === null ? m.create : m.save}
                </button>
                <button type="button" onClick={() => setCustomFormOpen(false)} data-testid="local-agent-form-cancel">
                  {m.cancel}
                </button>
              </div>
            </div>
          )}

          {localStatus?.kind === 'ready' && (
            <>
              <h3>{m.localAgentDetected}</h3>
              <ul class="pixel-manage-panel__items" data-testid="local-agents-detected">
                {localStatus.data.detected.map((d) => {
                  const split = splitLocalRoute(d.route)
                  const modelsList = localModelsByRoute[d.route]
                  return (
                    <li key={d.route} data-testid={`local-detected-${d.route}`}>
                      <span>
                        {d.name} ({split.baseRoute}
                        {split.profileId ? `@${split.profileId}` : ''})
                      </span>
                      <button type="button" data-testid={`local-models-btn-${d.route}`} onClick={() => void handleLoadLocalModels(d.route)}>
                        {m.localAgentModels}
                      </button>
                      {modelsList && <span data-testid={`local-models-list-${d.route}`}>{modelsList.join(', ')}</span>}
                    </li>
                  )
                })}
              </ul>

              <h3>{m.localAgentCustom}</h3>
              <ul class="pixel-manage-panel__items" data-testid="local-agents-custom">
                {localStatus.data.custom.map((c) => (
                  <li key={c.id} data-testid={`local-custom-${c.id}`}>
                    <span>
                      {c.name} — {c.command} {c.args.join(' ')}
                    </span>
                    <div class="pixel-manage-panel__item-actions">
                      <button type="button" disabled={readOnly} data-testid={`local-custom-edit-${c.id}`} onClick={() => openEditCustomForm(c)}>
                        {m.localAgentEdit}
                      </button>
                      <button
                        type="button"
                        disabled={readOnly}
                        data-testid={`local-custom-delete-${c.id}`}
                        onClick={() =>
                          setConfirmAction({
                            key: `local-agent-remove:${c.id}`,
                            message: m.localAgentDeleteConfirm(c.name),
                            run: () =>
                              runWrite(`local-agent-remove:${c.id}`, () => {
                                genTrackerRef.current.next()
                                return call('local-agent-remove', { id: c.id })
                              }, () => {
                                void loadLocalAgents(false)
                              })
                          })
                        }
                      >
                        {m.localAgentDelete}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  )
}
