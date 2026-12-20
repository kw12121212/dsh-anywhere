// 像素办公室审批与写操作卡片组件（electron-office-write-approvals & electron-office-chat-ops-wiring）：
// 9 类卡片全部按 tech/dsbot-api 登记的端点与负载作答——工具审批、两类提问卡并存（DSH 原生 userQuestions 与
// Bot ask_user 的 state.questions 各自独立解码）、
// 密钥请求（vault 密码框 / ref 与 file 多行原样不带 scope / external 与 allow 不提供值）、管控、电脑操作、
// 模型失败修复、连接器请求取消、学习审批、邮件发送确认。
// 纪律：只读宿主禁用全部写入口；写操作在途禁用（防连点）、失败不自动重试，按 res.reason 展示双语错误并脱敏；
// 收到 bot/stale 只提示「已变化」（state 由主进程静默刷新）；密钥值只进请求体，不回显、不落日志。
import { useEffect, useRef, useState } from 'preact/hooks'
import { APPROVAL_STRINGS, SETTINGS_STRINGS } from './i18n'
import {
  buildAskUserAnswer,
  buildQuestionAnswers,
  checkSecretDraft,
  sanitizeApprovalError,
  type ControlModel,
  type DockModel,
  type QuestionAnswer,
  type QuestionCustoms,
  type QuestionSelections
} from './approvals'
import type { Lang } from './status'

export interface ApprovalDockProps {
  lang: Lang
  readOnly: boolean
  model: DockModel
  /** 当前会话的管控门控结果；不在任何会话内时为 null。 */
  control?: ControlModel | null
  /** 当前会话目标：群 id 或 Bot id，决定 stop-member-work 是否带 roomId。 */
  target?: { readonly kind: 'bot' | 'room'; readonly id: string } | null
  botNames?: ReadonlyMap<string, string>
  /** 会话 id → Bot 名（两类提问卡按会话归属显示）。 */
  sessionNames?: ReadonlyMap<string, string>
  /** 会话 id → Bot id：两类提问卡据此写出 data-bot-id（electron-office-scene-hit-targets 的待处理卡聚焦契约）。 */
  sessionBots?: ReadonlyMap<string, string>
  /**
   * 聚焦请求：点击场景里的小人热区时请求把焦点落到该 Bot 在停靠区里的首张待处理卡（design 决策 approval-dock-focus-contract）。
   * 每次请求换一个新的 seq；该 Bot 没有待处理卡时不聚焦任何别的卡。
   * 请求只在停靠区挂载后首次看到它的那次 effect 里消费一次（找没找到卡都算消费），消费后立即回调 onFocusHandled(seq)，
   * 由 PixelShell 清空 dockFocus；卡片后到不补聚焦，停靠区卸载重挂时请求已不在、不再生效。
   */
  focusRequest?: { readonly botId: string; readonly seq: number } | null
  /** 聚焦请求已被消费（恰一次/请求）：PixelShell 据此按 seq 清空 dockFocus，过期语义靠它而不是停靠区实例内的标记。 */
  onFocusHandled?: (seq: number) => void
  onSoundEvent?: (event: 'done' | 'error') => void
  onOpenSettings?: (tab: 'models' | 'integrations', section?: 'connectors') => void
  /** 根节点附加的定位类（electron-office-fullscreen-scene）：外壳把停靠区迁为场景上方的浮层时传入 pixel-floating-panel。 */
  containerClass?: string
}

interface DoneItem {
  readonly key: string
  readonly label: string
}

function toggleSelection(current: readonly string[], label: string, multiSelect: boolean): readonly string[] {
  if (!multiSelect) return current.includes(label) ? [] : [label]
  return current.includes(label) ? current.filter((item) => item !== label) : [...current, label]
}

// 作答成功后的「已完成」行：工具加原因，让用户看得出刚才批准/拒绝了什么。
function approvalDoneLabel(item: { readonly tool: string; readonly reason: string }): string {
  return item.reason === '' ? item.tool : `${item.tool} · ${item.reason}`
}

/**
 * 目标 Bot 在文档顺序里的首张待处理卡（聚焦候选）。管控卡（control-actions-card）与电脑操作中（computer-active-*）
 * 是运行状态/控制卡：保留 data-bot-id 表明归属，但带 data-focus-role="status"，不参与聚焦（design 决策 approval-dock-focus-contract）。
 */
function firstPendingCardOf(root: HTMLElement, botId: string): HTMLElement | undefined {
  return [...root.querySelectorAll<HTMLElement>('article.pixel-approval-card[data-bot-id]')].find((el) => el.dataset.botId === botId && el.dataset.focusRole !== 'status')
}

export function ApprovalDock({
  lang,
  readOnly,
  model,
  control = null,
  target = null,
  botNames,
  sessionNames,
  sessionBots,
  focusRequest = null,
  onFocusHandled,
  onSoundEvent,
  onOpenSettings,
  containerClass
}: ApprovalDockProps): preact.JSX.Element | null {
  const rootRef = useRef<HTMLElement | null>(null)
  // 待处理卡聚焦契约（electron-office-scene-hit-targets）：聚焦请求只在挂载后首次看到它的那次 effect 里消费一次——
  // 找到目标 Bot 的首张待处理卡（tabIndex={-1} 可聚焦、data-bot-id 标明归属）就聚焦，找不到（该 Bot 没有待处理卡，
  // 或停靠区此刻没有卡可渲染）也不等后到的卡、不碰其他 Bot 的卡；消费后立即经 onFocusHandled(seq) 通知 PixelShell 清空请求。
  // 实例内的已处理标记只兜住「父组件没有清空」时的同一次请求：停靠区卸载重挂后实例状态会丢，过期靠父组件清空。
  const handledFocusRef = useRef<number | null>(null)
  // 回调经 ref 取最新值：聚焦 effect 只跟请求与卡片模型走，不因父组件换了回调函数而重跑
  const onFocusHandledRef = useRef(onFocusHandled)
  onFocusHandledRef.current = onFocusHandled
  useEffect(() => {
    if (focusRequest === null || handledFocusRef.current === focusRequest.seq) return
    handledFocusRef.current = focusRequest.seq
    const root = rootRef.current
    const card = root === null ? undefined : firstPendingCardOf(root, focusRequest.botId)
    if (card !== undefined) card.focus()
    onFocusHandledRef.current?.(focusRequest.seq)
  }, [focusRequest, model])
  const s = APPROVAL_STRINGS[lang]
  const st = SETTINGS_STRINGS[lang]
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({})
  const [selections, setSelections] = useState<Record<string, QuestionSelections>>({})
  const [customs, setCustoms] = useState<Record<string, QuestionCustoms>>({})
  // Bot ask_user 卡的草稿：卡片键 → 已选选项 / 自由作答（单选且不可自由作答的卡点选即答，不进草稿）
  const [askSelected, setAskSelected] = useState<Record<string, readonly string[]>>({})
  const [askCustom, setAskCustom] = useState<Record<string, string>>({})
  const [inFlight, setInFlight] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [doneItems, setDoneItems] = useState<readonly DoneItem[]>([])
  const doneSeq = useRef(0)

  // 「已变化」提示只停留片刻：state 已由主进程静默刷新，卡片会随新快照自行消失。
  useEffect(() => {
    if (notice === null) return
    const timer = window.setTimeout(() => setNotice(null), 6000)
    return () => window.clearTimeout(timer)
  }, [notice])

  const fail = (res: { ok: false; reason: string; stale?: true }, secretValue?: string): void => {
    if (res.stale === true) {
      setNotice(s.staleHint)
    } else {
      const msg = (res.reason && s.reasonLabels[res.reason]) || s.reasonLabels['server-error'] || 'error'
      setError(sanitizeApprovalError(msg, secretValue))
    }
    onSoundEvent?.('error')
  }

  // run：单次发出一个白名单调用；在途或只读时不发。失败不重试。
  const run = async (endpoint: string, payload: Record<string, unknown>, secretValue?: string): Promise<{ ok: true; value: unknown } | { ok: false; reason: string; stale?: true } | null> => {
    const call = window.dshPixel?.call
    if (!call || readOnly || inFlight) return null
    setError(null)
    setNotice(null)
    setInFlight(true)
    try {
      const res = await call(endpoint, payload)
      if (!res.ok) fail(res, secretValue)
      return res
    } finally {
      setInFlight(false)
    }
  }

  const markDone = (label: string): void => {
    doneSeq.current += 1
    setDoneItems((prev) => [...prev.slice(-7), { key: `done-${doneSeq.current}`, label }])
    onSoundEvent?.('done')
  }

  const invoke = async (endpoint: string, payload: Record<string, unknown>, doneLabel: string, secretValue?: string): Promise<boolean> => {
    const res = await run(endpoint, payload, secretValue)
    if (res === null || !res.ok) return false
    markDone(doneLabel)
    return true
  }

  // 溢出修复：优先 new-part，仅当远端不认识该端点（reason=unsupported）时降级旧端点 bot-new-part（chat-recovery-043）。
  const startNewPart = async (botId: string, sessionId: string | null): Promise<void> => {
    const first = await run('new-part', sessionId === null ? { botId } : { botId, sessionId })
    if (first === null) return
    if (first.ok) {
      markDone(s.newPart)
      return
    }
    if (first.reason === 'unsupported') {
      const legacy = await run('bot-new-part', { botId })
      if (legacy !== null && legacy.ok) markDone(s.newPart)
    }
  }

  const botName = (botId: string | null): string | null => (botId === null || botId === '' ? null : (botNames?.get(botId) ?? botId))
  const Who = ({ name, testid }: { name: string | null; testid: string }): preact.JSX.Element | null =>
    name === null ? null : (
      <small class="pixel-approval-card__who" data-testid={testid}>
        {name}
      </small>
    )

  const controlVisible = control !== null && (control.memberWorking || control.roomWorking || control.roomPaused || control.pausedWorks.length > 0)
  const hasCards =
    model.pendingCount > 0 ||
    model.approvals.length > 0 ||
    model.askUserQuestions.length > 0 ||
    model.mailConfirms.length > 0 ||
    controlVisible
  if (!readOnly && !hasCards && doneItems.length === 0 && error === null && notice === null) return null
  const disabled = readOnly || inFlight
  const roomId = target !== null && target.kind === 'room' ? target.id : null

  return (
    <section class={containerClass === undefined ? 'pixel-approval-dock' : `pixel-approval-dock ${containerClass}`} data-testid="approval-dock" ref={rootRef}>
      {readOnly && (
        <p class="pixel-approval-dock__readonly" data-testid="approval-readonly-hint">
          {s.readOnlyHint}
        </p>
      )}
      {error !== null && (
        <p class="pixel-approval-dock__error" role="alert" data-testid="approval-error">
          {error}
        </p>
      )}
      {notice !== null && (
        <p class="pixel-approval-dock__notice" role="status" data-testid="approval-notice">
          {notice}
        </p>
      )}

      {model.questionGroups.map((g) => {
        const groupSelections = selections[g.id] ?? {}
        const groupCustoms = customs[g.id] ?? {}
        const answers: readonly QuestionAnswer[] | null = buildQuestionAnswers(g, groupSelections, groupCustoms)
        const setSelection = (questionId: string, label: string, multiSelect: boolean): void =>
          setSelections((prev) => ({
            ...prev,
            [g.id]: { ...(prev[g.id] ?? {}), [questionId]: toggleSelection(prev[g.id]?.[questionId] ?? [], label, multiSelect) }
          }))
        return (
          <article key={g.id} class="pixel-approval-card" data-testid={`question-group-${g.id}`} data-mode={g.mode} data-expired={g.expired ? 'true' : 'false'} data-bot-id={sessionBots?.get(g.sessionId)} tabIndex={-1}>
            <strong>{g.kind === 'plan-review' ? s.planReview : s.questionTitle}</strong>
            <Who name={sessionNames?.get(g.sessionId) ?? null} testid={`question-who-${g.id}`} />
            {g.questions.map((q) => (
              <fieldset key={q.id} class="pixel-approval-card__question" data-testid={`question-part-${g.id}-${q.id}`}>
                <legend>
                  {q.header !== null ? `${q.header}: ` : ''}
                  {q.question}
                </legend>
                {q.detail !== null && <p>{q.detail}</p>}
                {!g.expired && (
                  <div class="pixel-approval-card__options">
                    {q.options.map((opt) => (
                      <button
                        key={opt.label}
                        type="button"
                        aria-pressed={(groupSelections[q.id] ?? []).includes(opt.label)}
                        title={opt.description ?? undefined}
                        disabled={disabled}
                        data-testid={`question-opt-${g.id}-${q.id}-${opt.label}`}
                        onClick={() => setSelection(q.id, opt.label, q.multiSelect)}
                      >
                        {opt.label}
                      </button>
                    ))}
                    {q.options.length === 0 && (
                      <input
                        type="text"
                        value={groupCustoms[q.id] ?? ''}
                        placeholder={s.customAnswerPlaceholder}
                        aria-label={q.question}
                        disabled={disabled}
                        data-testid={`question-custom-${g.id}-${q.id}`}
                        onInput={(e) =>
                          setCustoms((prev) => ({ ...prev, [g.id]: { ...(prev[g.id] ?? {}), [q.id]: (e.target as HTMLInputElement).value } }))
                        }
                      />
                    )}
                  </div>
                )}
              </fieldset>
            ))}
            {g.expired ? (
              <p data-testid={`question-expired-${g.id}`}>{s.expired}</p>
            ) : (
              <div>
                <button
                  type="button"
                  disabled={disabled || answers === null}
                  data-testid={`question-submit-${g.id}`}
                  onClick={() => {
                    if (answers === null) return
                    // answers 是嵌套对象数组，原样经 IPC 送出（主进程按结构校验放行），绝不压成字符串
                    void invoke('session-question-answer', { sessionId: g.sessionId, requestId: g.id, answers }, g.questions[0]?.question ?? g.id)
                  }}
                >
                  {s.submit}
                </button>
                {g.mode === 'blocking' && (
                  <button
                    type="button"
                    disabled={disabled}
                    data-testid={`question-dismiss-${g.id}`}
                    onClick={() => void invoke('session-question-dismiss', { sessionId: g.sessionId, requestId: g.id }, s.dismiss)}
                  >
                    {s.dismiss}
                  </button>
                )}
              </div>
            )}
          </article>
        )
      })}

      {model.askUserQuestions.map((q) => {
        // 卡片键：同一会话先后的提问各自保留草稿
        const cardKey = `${q.sessionId}:${q.id}`
        const picked = askSelected[cardKey] ?? []
        const custom = askCustom[cardKey] ?? ''
        // 单选且不接受自由作答：点选项即作答（既有行为）；多选或可自由作答：先选后提交
        const answerOnPick = !q.multiSelect && !q.allowCustom
        const answer = buildAskUserAnswer(q, picked, custom)
        const toggle = (label: string): void =>
          setAskSelected((prev) => ({ ...prev, [cardKey]: toggleSelection(prev[cardKey] ?? [], label, q.multiSelect) }))
        return (
          <article key={`ask-${cardKey}`} class="pixel-approval-card" data-testid={`ask-question-${q.id}`} data-mode={q.multiSelect ? 'multi' : 'single'} data-bot-id={sessionBots?.get(q.sessionId)} tabIndex={-1}>
            <Who name={sessionNames?.get(q.sessionId) ?? null} testid={`ask-question-who-${q.id}`} />
            <p>{q.question}</p>
            {q.detail !== null && <p>{q.detail}</p>}
            {q.imWithheldReason !== null ? (
              <p data-testid={`ask-question-withheld-${q.id}`}>
                {s.withheldPrefix}
                {q.imWithheldReason}
              </p>
            ) : (
              <div>
                {q.options.map((opt) => (
                  <button
                    key={opt.label}
                    type="button"
                    disabled={disabled}
                    title={opt.description ?? undefined}
                    aria-pressed={picked.includes(opt.label)}
                    data-testid={`ask-question-opt-${q.id}-${opt.label}`}
                    onClick={() => {
                      if (answerOnPick) {
                        // answer 是嵌套对象 {selected, custom?}，原样经 IPC 送出（主进程按结构校验放行）
                        void invoke('answer-question', { sessionId: q.sessionId, questionId: q.id, answer: { selected: [opt.label] } }, q.question)
                        return
                      }
                      toggle(opt.label)
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
                {q.allowCustom && (
                  <input
                    type="text"
                    value={custom}
                    placeholder={s.customAnswerPlaceholder}
                    aria-label={q.question}
                    disabled={disabled}
                    data-testid={`ask-question-custom-${q.id}`}
                    onInput={(e) => setAskCustom((prev) => ({ ...prev, [cardKey]: (e.target as HTMLInputElement).value }))}
                  />
                )}
                {!answerOnPick && (
                  <button
                    type="button"
                    disabled={disabled || answer === null}
                    data-testid={`ask-question-submit-${q.id}`}
                    onClick={() => {
                      if (answer === null) return
                      void invoke('answer-question', { sessionId: q.sessionId, questionId: q.id, answer }, q.question)
                    }}
                  >
                    {s.submit}
                  </button>
                )}
                <button type="button" disabled={disabled} data-testid={`ask-question-dismiss-${q.id}`} onClick={() => void invoke('dismiss-question', { sessionId: q.sessionId }, s.dismiss)}>
                  {s.dismiss}
                </button>
              </div>
            )}
          </article>
        )
      })}

      {model.approvals.map((item) => (
        <article key={item.id} class="pixel-approval-card" data-testid={`approval-${item.id}`} data-answerable={item.answerable ? 'true' : 'false'} data-bot-id={item.botId} tabIndex={-1}>
          <strong>{item.tool}</strong>
          {item.taskTitle !== null && <span class="pixel-approval-card__task">{item.taskTitle}</span>}
          <Who name={botName(item.botId)} testid={`approval-who-${item.id}`} />
          <p>{item.reason}</p>
          {item.detail !== null && <p>{item.detail}</p>}
          {item.reviewing && (
            <p data-testid={`approval-reviewing-${item.id}`}>{s.reviewing}</p>
          )}
          {item.manualReason !== null && (
            <p data-testid={`approval-manual-${item.id}`}>
              {s.reviewReturnedPrefix}
              {item.manualReason}
            </p>
          )}
          {item.answerable && (
            <div>
              <button type="button" disabled={disabled} data-testid={`approval-allow-${item.id}`} onClick={() => void invoke('approval-answer', { id: item.id, choice: 'allow' }, approvalDoneLabel(item))}>
                {s.allow}
              </button>
              <button type="button" disabled={disabled} data-testid={`approval-reject-${item.id}`} onClick={() => void invoke('approval-answer', { id: item.id, choice: 'reject' }, approvalDoneLabel(item))}>
                {s.reject}
              </button>
            </div>
          )}
        </article>
      ))}

      {model.secrets.map((sec) => {
        const draft = secretDrafts[sec.id] ?? ''
        const needsValue = sec.kind === 'fill'
        const check = needsValue ? checkSecretDraft(sec.delivery, draft) : 'ok'
        return (
          <article key={sec.id} class="pixel-approval-card" data-testid={`secret-${sec.id}`} data-kind={sec.kind} data-delivery={sec.delivery} data-bot-id={sec.botId} tabIndex={-1}>
            <strong>{sec.name}</strong>
            <Who name={botName(sec.botId)} testid={`secret-who-${sec.id}`} />
            <p>{sec.purpose}</p>
            {sec.kind === 'external' && (
              <p data-testid={`secret-external-hint-${sec.id}`}>{s.externalSecretHint}</p>
            )}
            {needsValue &&
              (sec.delivery === 'vault' ? (
                <input
                  type="password"
                  autoComplete="off"
                  disabled={disabled}
                  placeholder={s.secretPlaceholder}
                  aria-label={sec.name}
                  value={draft}
                  onInput={(e) => setSecretDrafts((prev) => ({ ...prev, [sec.id]: (e.target as HTMLInputElement).value }))}
                  data-testid={`secret-input-${sec.id}`}
                />
              ) : (
                // delivery: ref|file 用多行输入，原样提交（不 trim）且绝不带 scope
                <textarea
                  disabled={disabled}
                  placeholder={s.secretPlaceholder}
                  aria-label={sec.name}
                  value={draft}
                  onInput={(e) => setSecretDrafts((prev) => ({ ...prev, [sec.id]: (e.target as HTMLTextAreaElement).value }))}
                  data-testid={`secret-input-${sec.id}`}
                />
              ))}
            {needsValue && check !== 'ok' && check !== 'empty' && (
              <p data-testid={`secret-invalid-${sec.id}`}>{check === 'too-long' ? s.fileTooLong : s.fileTooShort}</p>
            )}
            <div>
              {needsValue && (
                <button
                  type="button"
                  disabled={disabled || check !== 'ok'}
                  data-testid={`secret-submit-${sec.id}`}
                  onClick={() => {
                    setSecretDrafts((prev) => ({ ...prev, [sec.id]: '' }))
                    void invoke('secret-set', { requestId: sec.id, value: draft }, sec.name, draft)
                  }}
                >
                  {s.submit}
                </button>
              )}
              {sec.kind !== 'fill' && (
                <button type="button" disabled={disabled} data-testid={`secret-allow-${sec.id}`} onClick={() => void invoke('secret-allow', { requestId: sec.id }, sec.name)}>
                  {s.allow}
                </button>
              )}
              <button type="button" disabled={disabled} data-testid={`secret-cancel-${sec.id}`} onClick={() => void invoke('secret-cancel', { requestId: sec.id }, sec.name)}>
                {s.cancel}
              </button>
            </div>
          </article>
        )
      })}

      {controlVisible && control !== null && (
        <article class="pixel-approval-card" data-testid="control-actions-card" data-focus-role="status" data-bot-id={target !== null && target.kind === 'bot' ? target.id : undefined} tabIndex={-1}>
          <strong>{s.controlTitle}</strong>
          {control.roomWorking && roomId !== null && (
            <button type="button" disabled={disabled} data-testid="control-stop-room" onClick={() => void invoke('stop-room-work', { roomId }, s.stopRoom)}>
              {s.stopRoom}
            </button>
          )}
          {roomId !== null &&
            control.workingMembers.map((botId) => (
              <button
                key={botId}
                type="button"
                disabled={disabled}
                data-testid={`control-stop-member-${botId}`}
                // 群内停止单个成员必须带当前群的真实 id（stop-work-room-id）
                onClick={() => void invoke('stop-member-work', { roomId, botId }, `${s.stopMember}: ${botName(botId) ?? botId}`)}
              >
                {s.stopMember}: {botName(botId) ?? botId}
              </button>
            ))}
          {roomId === null && control.memberWorking && target !== null && (
            <button
              type="button"
              disabled={disabled}
              data-testid="control-stop-member"
              // 私聊停止形态：不带 roomId（或空串），停止的是该 Bot 私聊里的工作
              onClick={() => void invoke('stop-member-work', { botId: target.id }, s.stopMember)}
            >
              {s.stopMember}
            </button>
          )}
          {control.roomPaused && roomId !== null && (
            <button type="button" disabled={disabled} data-testid="control-resume-room-pause" onClick={() => void invoke('resume-room-pause', { roomId }, s.resumeRoomPause)}>
              {s.resumeRoomPause}
            </button>
          )}
        </article>
      )}

      {control?.pausedWorks.map((pw) => (
        <article key={pw.id} class="pixel-approval-card" data-testid={`paused-work-${pw.id}`} data-bot-id={pw.toBotId ?? pw.fromBotId} tabIndex={-1}>
          <strong>{pw.label}</strong>
          <div>
            <button type="button" disabled={disabled} data-testid={`control-resume-work-${pw.id}`} onClick={() => void invoke('resume-work', { id: pw.id }, pw.label)}>
              {s.resumeWork}
            </button>
            <button type="button" disabled={disabled} data-testid={`control-cancel-work-${pw.id}`} onClick={() => void invoke('cancel-work', { id: pw.id }, pw.label)}>
              {s.cancelWork}
            </button>
          </div>
        </article>
      ))}

      {model.computerAsks.map((ask) => (
        <article key={ask.id} class="pixel-approval-card" data-testid={`computer-ask-${ask.id}`} data-bot-id={ask.botId} tabIndex={-1}>
          <strong>{s.computerAsk(ask.appName)}</strong>
          <Who name={botName(ask.botId)} testid={`computer-who-${ask.id}`} />
          <div>
            {(['deny', 'once', 'always'] as const).map((answer) => (
              <button
                key={answer}
                type="button"
                disabled={disabled}
                data-testid={`computer-${answer}-${ask.id}`}
                // 登记的键名是 answer（deny|once|always），不是 choice
                onClick={() => void invoke('computer-app-answer', { id: ask.id, answer }, `${s.computerAsk(ask.appName)}: ${s[answer]}`)}
              >
                {s[answer]}
              </button>
            ))}
            <button type="button" disabled={disabled} data-testid={`computer-stop-${ask.botId}`} onClick={() => void invoke('computer-stop', { botId: ask.botId }, `${s.stopComputer}: ${botName(ask.botId) ?? ask.botId}`)}>
              {s.stopComputer}
            </button>
          </div>
        </article>
      ))}

      {model.computerActive.map((active) => (
        <article key={active.botId} class="pixel-approval-card" data-testid={`computer-active-${active.botId}`} data-focus-role="status" data-bot-id={active.botId} tabIndex={-1}>
          <strong>{s.computerOperating(active.app)}</strong>
          <Who name={botName(active.botId)} testid={`computer-active-who-${active.botId}`} />
          <button type="button" disabled={disabled} data-testid={`computer-stop-${active.botId}`} onClick={() => void invoke('computer-stop', { botId: active.botId }, `${s.stopComputer}: ${botName(active.botId) ?? active.botId}`)}>
            {s.stopComputer}
          </button>
        </article>
      ))}

      {model.modelRecoveries.map((item) => (
        <article key={item.key} class="pixel-approval-card" data-testid={`recovery-${item.key}`} data-kind={item.kind} data-bot-id={item.botId} tabIndex={-1}>
          <strong>{item.kind === 'blocked' ? s.modelBlocked(item.code ?? '') : item.kind === 'overflow' ? s.contextOverflow : s.sessionMissing}</strong>
          <Who name={botName(item.botId)} testid={`recovery-who-${item.key}`} />
          {item.message !== null && <p>{item.message}</p>}
          {item.kind === 'blocked' && (
            <button type="button" disabled={disabled} data-testid={`recovery-resume-${item.botId}`} onClick={() => void invoke('resume', { botId: item.botId }, `${s.resume}: ${botName(item.botId) ?? item.botId}`)}>
              {s.resume}
            </button>
          )}
          {item.kind === 'overflow' && (
            <button type="button" disabled={disabled} data-testid={`recovery-new-part-${item.botId}`} onClick={() => void startNewPart(item.botId, item.sessionId)}>
              {s.newPart}
            </button>
          )}
          {item.kind === 'session-missing' && (
            <button type="button" disabled={disabled} data-testid={`recovery-session-${item.botId}`} onClick={() => void invoke('recover-session', { botId: item.botId }, `${s.recoverSession}: ${botName(item.botId) ?? item.botId}`)}>
              {s.recoverSession}
            </button>
          )}
          {onOpenSettings && (
            <button type="button" data-testid={`recovery-open-models-${item.botId}`} onClick={() => onOpenSettings('models')}>
              {st.openModelsSettings}
            </button>
          )}
        </article>
      ))}

      {model.connectorRequests.map((con) => (
        <article key={con.requestId} class="pixel-approval-card" data-testid={`connector-${con.requestId}`} data-bot-id={con.botId} tabIndex={-1}>
          <strong>{con.name}</strong>
          <Who name={botName(con.botId)} testid={`connector-who-${con.requestId}`} />
          <p>{con.purpose}</p>
          {onOpenSettings && (
            <button type="button" data-testid={`connector-open-settings-${con.requestId}`} onClick={() => onOpenSettings('integrations', 'connectors')}>
              {st.openConnectorsSettings}
            </button>
          )}
          <button type="button" disabled={disabled} data-testid={`connector-cancel-${con.requestId}`} onClick={() => void invoke('connector-request-cancel', { requestId: con.requestId }, con.name)}>
            {s.cancel}
          </button>
        </article>
      ))}

      {model.learningApprovals.map((lr) => (
        <article key={`${lr.botId}-${lr.id}`} class="pixel-approval-card" data-testid={`learning-${lr.id}`} data-kind={lr.kind} data-bot-id={lr.botId} tabIndex={-1}>
          <strong>{lr.kind === 'skill' ? s.learningSkill : s.learningAgents}</strong>
          <Who name={botName(lr.botId)} testid={`learning-who-${lr.id}`} />
          <p>{lr.title}</p>
          {lr.description !== '' && <p>{lr.description}</p>}
          <div>
            <button type="button" disabled={disabled} data-testid={`learning-approve-${lr.id}`} onClick={() => void invoke('learning-answer', { id: lr.id, approve: true }, lr.title)}>
              {s.approveLearning}
            </button>
            <button type="button" disabled={disabled} data-testid={`learning-reject-${lr.id}`} onClick={() => void invoke('learning-answer', { id: lr.id, approve: false }, lr.title)}>
              {s.rejectLearning}
            </button>
          </div>
        </article>
      ))}

      {model.mailConfirms.map((ml) => (
        <article key={ml.requestId} class="pixel-approval-card" data-testid={`mail-${ml.requestId}`} data-pending={ml.pending ? 'true' : 'false'} data-bot-id={ml.botId} tabIndex={-1}>
          <strong>{ml.subject}</strong>
          <Who name={botName(ml.botId)} testid={`mail-who-${ml.requestId}`} />
          <p>{ml.to}</p>
          {ml.pending ? (
            <div>
              <button type="button" disabled={disabled} data-testid={`mail-send-${ml.requestId}`} onClick={() => void invoke('mail-send-answer', { requestId: ml.requestId, choice: 'send' }, ml.subject)}>
                {s.approveMail}
              </button>
              <button type="button" disabled={disabled} data-testid={`mail-cancel-${ml.requestId}`} onClick={() => void invoke('mail-send-answer', { requestId: ml.requestId, choice: 'cancel' }, ml.subject)}>
                {s.rejectMail}
              </button>
            </div>
          ) : (
            ml.status !== null && <p data-testid={`mail-status-${ml.requestId}`}>{ml.status}</p>
          )}
        </article>
      ))}

      {doneItems.length > 0 && (
        <ul class="pixel-approval-dock__done" data-testid="approval-done-list">
          {doneItems.map((item) => (
            <li key={item.key} data-testid="approval-done-item">
              {s.done}: {item.label}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
