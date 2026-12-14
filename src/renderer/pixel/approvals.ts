/**
 * Electron 像素版写操作与审批卡片纯逻辑（electron-office-write-approvals → electron-office-chat-ops-wiring）。
 * 数据源与作答参数逐条取自 tech/dsbot-api.yaml 的登记，不自编键名：
 * - 工具审批：live work.approvals[]（dock-fields-0310、approval-review-043）→ approval-answer {id, choice}
 * - DSH 原生提问（0.4.3+）：顶层 userQuestions[].questions[]（user-questions-043）→ session-question-answer /
 *   session-question-dismiss
 * - Bot ask_user 提问：state.questions{会话id→卡片}（dock-fields-0310）→ answer-question / dismiss-question；
 *   真实 0.4.7 两键并存（团队 Bot 只能用 ask_user），两类卡各自独立解码，严禁互斥降级
 * - 密钥请求：state.secretRequests{botId→[]}（dock-fields-0310、secret-endpoints-0310）
 * - 管控：live.work.paused[]、state.rooms[].idlePaused、bots[].tasks[]、live.work.bots/rooms
 *   （paused-work-043、stop-work-room-id、chat-bars-fields-0310）
 * - 电脑操作：computerLive.asks / computerLive.bots（chat-bars-fields-0310）
 * - 模型修复：state.bots[].blocked / failures[sessionId] / sessionMissing（chat-bars-fields-0310、chat-recovery-043）
 * - 连接器 state.connectorRequests、学习 live.learning、邮件 state.mailRequests（dock-fields-0310、connector-endpoints-0310）
 * 字段缺失或畸形一律降级为不显示（chat-bars-fields-0310）。
 */

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function isNonEmptyStringArray(v: unknown): v is string[] {
  return Array.isArray(v) && v.every((s): s is string => typeof s === 'string')
}

/** botId→[条目] 形态的映射与数组统一成条目列表；其余形态视为无条目。 */
export function listOf(v: unknown): unknown[] {
  if (Array.isArray(v)) return v
  if (typeof v === 'object' && v !== null) {
    return Object.values(v as Record<string, unknown>).flat()
  }
  return []
}

function nonNull<T>(v: T | null): v is T {
  return v !== null
}

// ———————— 1) 工具审批：live work.approvals[] ————————

export interface ToolApprovalItem {
  readonly id: string
  readonly tool: string
  readonly reason: string
  readonly detail: string | null
  readonly taskTitle: string | null
  readonly botId: string | null
  readonly roomId: string | null
  /** 允许/拒绝按钮是否出现：answerable=false 或 review.status=reviewing 时不出现（只读呈现）。 */
  readonly answerable: boolean
  /** review.status=reviewing：模型自动复核中，卡片显示「正在复核」。 */
  readonly reviewing: boolean
  /** review.status=manual：模型退回给用户的原因，此时保留允许/拒绝按钮。 */
  readonly manualReason: string | null
}

// detail 在 0.4.7 实测为 {text, code} 对象（0.3.10 登记只写了 detail、未标类型）：兼容字符串与带 text 的对象。
function detailText(detail: unknown): string | null {
  if (typeof detail === 'string') return detail.length > 0 ? detail : null
  const obj = asObj(detail)
  return obj === null ? null : asStr(obj.text)
}

export function decodeToolApproval(raw: unknown): ToolApprovalItem | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  if (obj === null || id === null) return null
  const review = asObj(obj.review)
  const reviewStatus = asStr(review?.status)
  const reviewing = reviewStatus === 'reviewing'
  return {
    id,
    tool: asStr(obj.tool) ?? 'tool',
    reason: asStr(obj.reason) ?? '',
    detail: detailText(obj.detail),
    taskTitle: asStr(obj.taskTitle),
    botId: asStr(obj.botId),
    roomId: asStr(obj.roomId),
    answerable: obj.answerable !== false && !reviewing,
    reviewing,
    manualReason: reviewStatus === 'manual' ? asStr(review?.reason) : null
  }
}

/** 工具审批取 live work.approvals[]；work 缺失或 approvals 不是数组即无卡片。 */
export function decodeToolApprovals(work: unknown): ToolApprovalItem[] {
  const approvals = asObj(work)?.approvals
  return (Array.isArray(approvals) ? approvals : []).map(decodeToolApproval).filter(nonNull)
}

// ———————— 2) DSH 提问（0.4.3+）：顶层 userQuestions[] ————————

export interface QuestionOption {
  readonly label: string
  readonly description: string | null
}

export interface QuestionPart {
  readonly id: string
  readonly question: string
  readonly header: string | null
  readonly detail: string | null
  readonly options: readonly QuestionOption[]
  readonly multiSelect: boolean
}

export interface QuestionGroupItem {
  /** 即 session-question-answer / session-question-dismiss 的 requestId。 */
  readonly id: string
  readonly sessionId: string
  readonly kind: 'question' | 'plan-review'
  readonly mode: 'blocking' | 'continued'
  readonly timed: boolean
  /** 限时项到达 deadlineAt（epoch 毫秒）后切为只读。 */
  readonly expired: boolean
  readonly questions: readonly QuestionPart[]
}

export interface QuestionAnswer {
  readonly id: string
  readonly selected: readonly string[]
  readonly custom?: string
}

function decodeQuestionPart(raw: unknown): QuestionPart | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  const question = asStr(obj?.question)
  if (obj === null || id === null || question === null) return null
  const options: QuestionOption[] = []
  for (const rawOption of Array.isArray(obj.options) ? obj.options : []) {
    const option = asObj(rawOption)
    const label = asStr(option?.label)
    if (option !== null && label !== null) options.push({ label, description: asStr(option.description) })
  }
  return {
    id,
    question,
    header: asStr(obj.header),
    detail: asStr(obj.detail),
    options,
    multiSelect: obj.multiSelect === true
  }
}

export function decodeQuestionGroup(raw: unknown, now: number = Date.now()): QuestionGroupItem | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  const sessionId = asStr(obj?.sessionId)
  if (obj === null || id === null || sessionId === null) return null
  const questions = listOf(obj.questions).map(decodeQuestionPart).filter(nonNull)
  if (questions.length === 0) return null
  const deadlineAt = obj.deadlineAt
  return {
    id,
    sessionId,
    kind: asStr(obj.kind) === 'plan-review' ? 'plan-review' : 'question',
    mode: asStr(obj.mode) === 'continued' ? 'continued' : 'blocking',
    timed: obj.timed === true,
    expired: typeof deadlineAt === 'number' && Number.isFinite(deadlineAt) && deadlineAt <= now,
    questions
  }
}

export function decodeQuestionGroups(raw: unknown, now: number = Date.now()): QuestionGroupItem[] {
  return listOf(raw).map((item) => decodeQuestionGroup(item, now)).filter(nonNull)
}

/** question.id → 已选选项文字。 */
export type QuestionSelections = Readonly<Record<string, readonly string[]>>
/** question.id → 自由作答文字（无选项的问，或补充说明）。 */
export type QuestionCustoms = Readonly<Record<string, string>>

/**
 * session-question-answer 的 answers：须覆盖全部 question.id 各一次（user-questions-043）。
 * 任何一问既无有效选项也无自由作答时返回 null（提交按钮保持禁用）。
 */
export function buildQuestionAnswers(group: QuestionGroupItem, selections: QuestionSelections, customs: QuestionCustoms): QuestionAnswer[] | null {
  const out: QuestionAnswer[] = []
  for (const question of group.questions) {
    const known = new Set(question.options.map((o) => o.label))
    const selected = [...new Set(selections[question.id] ?? [])].filter((label) => known.has(label))
    const custom = (customs[question.id] ?? '').trim()
    if (selected.length === 0 && custom === '') return null
    out.push(custom === '' ? { id: question.id, selected } : { id: question.id, selected, custom })
  }
  return out
}

// ———————— 2b) Bot ask_user 提问卡：state.questions{会话id→卡片}（与 userQuestions 并存，各自独立解码） ————————

export interface AskUserQuestionItem {
  readonly id: string
  /** state.questions 的键：Bot 自己聊天的会话 id，即 answer-question / dismiss-question 的 sessionId。 */
  readonly sessionId: string
  readonly question: string
  readonly detail: string | null
  readonly options: readonly QuestionOption[]
  readonly multiSelect: boolean
  readonly allowCustom: boolean
  /** imWithheld.reason：提问已在 IM 端处理，只读呈现（degrade-im-withheld）。 */
  readonly imWithheldReason: string | null
}

/**
 * 解码 ask_user 卡片：{id, callId?, question, detail?, options[{label, description?}], multiSelect, allowCustom?, askedAt}，
 * 另取 publicCards 附加的 imWithheld.reason。
 */
export function decodeAskUserQuestion(raw: unknown, sessionId: string): AskUserQuestionItem | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  const question = asStr(obj?.question)
  if (obj === null || id === null || question === null) return null
  const options: QuestionOption[] = []
  for (const rawOption of Array.isArray(obj.options) ? obj.options : []) {
    const option = asObj(rawOption)
    const label = asStr(option?.label)
    if (option !== null && label !== null) options.push({ label, description: asStr(option.description) })
  }
  const withheld = asObj(obj.imWithheld)
  return {
    id,
    sessionId,
    question,
    detail: asStr(obj.detail),
    options,
    multiSelect: obj.multiSelect === true,
    allowCustom: obj.allowCustom === true,
    imWithheldReason: asStr(withheld?.reason)
  }
}

export function decodeAskUserQuestions(questions: unknown): AskUserQuestionItem[] {
  const obj = asObj(questions)
  if (obj === null) return []
  const out: AskUserQuestionItem[] = []
  for (const [sessionId, entry] of Object.entries(obj)) {
    if (sessionId === '' || entry === null || typeof entry !== 'object') continue
    for (const card of Array.isArray(entry) ? entry : [entry]) {
      const decoded = decodeAskUserQuestion(card, sessionId)
      if (decoded !== null) out.push(decoded)
    }
  }
  return out
}

/** answer-question 的 answer（嵌套对象，原样送出）。 */
export interface AskUserAnswer {
  readonly selected: readonly string[]
  readonly custom?: string
}

/**
 * 组织 answer-question 的 answer：{selected:[选项文字], custom?}（dock-fields-0310）。
 * 单选最多取一个；未知选项过滤；既无有效选项也无自由作答时返回 null（提交按钮保持禁用）。
 */
export function buildAskUserAnswer(card: AskUserQuestionItem, selected: readonly string[], custom: string): AskUserAnswer | null {
  const known = new Set(card.options.map((o) => o.label))
  const deduped = [...new Set(selected)].filter((label) => known.has(label))
  const picked = card.multiSelect ? deduped : deduped.slice(0, 1)
  const text = custom.trim()
  if (picked.length === 0 && text === '') return null
  return text === '' ? { selected: picked } : { selected: picked, custom: text }
}

// ———————— 3) 密钥请求：state.secretRequests{botId→[{id, callId?, sessionId, name, purpose, kind, status, askedAt, delivery?}]} ————————

export type SecretDelivery = 'vault' | 'ref' | 'file'
/** fill：需要补值；allow：只问是否允许使用已有值；external：外部托管引用，不得提供替换值。 */
export type SecretRequestKind = 'fill' | 'allow' | 'external'

export interface SecretRequestItem {
  readonly id: string
  readonly name: string
  readonly purpose: string
  readonly kind: SecretRequestKind
  readonly delivery: SecretDelivery
  readonly status: string
  readonly botId: string | null
}

/** 解码密钥请求：answerPending=true 时按 0.4.7 规则将 status 改写为 pending（degrade-secret-requests）。 */
export function decodeSecretRequest(raw: unknown, botId: string | null = null): SecretRequestItem | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  const name = asStr(obj?.name)
  if (obj === null || id === null || name === null) return null
  const rawDelivery = asStr(obj.delivery)
  const delivery: SecretDelivery = rawDelivery === 'ref' || rawDelivery === 'file' ? rawDelivery : 'vault'
  const rawKind = asStr(obj.kind)
  const kind: SecretRequestKind = rawKind === 'allow' || rawKind === 'external' ? rawKind : 'fill'
  const status = obj.answerPending === true ? 'pending' : (asStr(obj.status) ?? 'pending')
  return { id, name, purpose: asStr(obj.purpose) ?? '', kind, delivery, status, botId }
}

export function decodeSecretRequests(raw: unknown): SecretRequestItem[] {
  const obj = asObj(raw)
  if (obj === null) return []
  const out: SecretRequestItem[] = []
  for (const [botId, list] of Object.entries(obj)) {
    for (const item of listOf(list)) {
      const decoded = decodeSecretRequest(item, botId)
      if (decoded !== null) out.push(decoded)
    }
  }
  return out
}

export type SecretDraftCheck = 'ok' | 'empty' | 'too-long' | 'too-short'

/** file 交付的值按原样保存：原长不超过 16384、去首尾空白后不少于 4 字符（secret-endpoints-0310）。 */
export function checkSecretDraft(delivery: SecretDelivery, value: string): SecretDraftCheck {
  if (value.length === 0) return 'empty'
  if (delivery === 'file') {
    if (value.length > 16384) return 'too-long'
    if (value.trim().length < 4) return 'too-short'
  }
  return 'ok'
}

// ———————— 4) 管控：live.work.paused[]、rooms[].idlePaused、在途工作 ————————

export interface PausedWorkItem {
  readonly id: string
  readonly label: string
  readonly roomId: string | null
  readonly fromBotId: string | null
  readonly toBotId: string | null
}

/** live.work.paused[] 项：{id, ref?, from?, fromName?, to?, toName?, reason, kind, goal?, question?, roomId?, at?}。 */
export function decodePausedWork(raw: unknown): PausedWorkItem | null {
  const obj = asObj(raw)
  const id = asStr(obj?.id)
  if (obj === null || id === null) return null
  return {
    id,
    label: asStr(obj.goal) ?? asStr(obj.question) ?? asStr(obj.reason) ?? asStr(obj.ref) ?? id,
    roomId: asStr(obj.roomId),
    fromBotId: asStr(obj.from),
    toBotId: asStr(obj.to)
  }
}

export function decodePausedWorks(work: unknown): PausedWorkItem[] {
  const paused = asObj(work)?.paused
  return (Array.isArray(paused) ? paused : []).map(decodePausedWork).filter(nonNull)
}

/** 聊天条只显示 status ∈ running/waiting_work/waiting_approval 的任务（chat-bars-fields-0310）。 */
const ACTIVE_TASK_STATUS: ReadonlySet<string> = new Set(['running', 'waiting_work', 'waiting_approval'])

export interface ControlModel {
  /** 当前私聊 Bot 在私聊里确有在途工作：显示「停止成员工作」（stop-member-work 不带 roomId）。 */
  readonly memberWorking: boolean
  /** 当前群内确有成员在途工作：显示「停止群工作」。 */
  readonly roomWorking: boolean
  /** 当前群内确有在途工作的成员：逐个显示「停止成员工作」（stop-member-work 带当前群真实 roomId）。 */
  readonly workingMembers: readonly string[]
  /** state.rooms[].idlePaused 存在：显示「恢复群接力」。 */
  readonly roomPaused: boolean
  /** 当前 Bot/群相关的 live.work.paused[] 项。 */
  readonly pausedWorks: readonly PausedWorkItem[]
}

const NO_WORK: ControlModel = { memberWorking: false, roomWorking: false, workingMembers: [], roomPaused: false, pausedWorks: [] }

/**
 * 停止/暂停按钮的门控：仅在当前 Bot/群确有 running/waiting 工作或 paused 项时显示（按字段存在门控）。
 * 在途工作的来源：bots[].tasks[] 的活动任务、live.work.bots[botId]（其 roomId 指向所在群）、live.work.rooms[roomId]。
 * 群里接的任务属于群：私聊只认不带 roomId 的任务与不带 roomId 的工作条目。
 */
export function buildControlModel(team: unknown, target: { readonly kind: 'bot' | 'room'; readonly id: string }): ControlModel {
  const t = asObj(team)
  if (t === null) return NO_WORK
  const work = asObj(t.work)
  const workBots = asObj(work?.bots)
  const workRooms = asObj(work?.rooms)
  const botById = new Map<string, Record<string, unknown>>()
  for (const raw of listOf(t.bots)) {
    const bot = asObj(raw)
    const id = asStr(bot?.id)
    if (bot !== null && id !== null) botById.set(id, bot)
  }
  const hasActiveTask = (botId: string, roomId: string | null): boolean =>
    listOf(botById.get(botId)?.tasks).some((raw) => {
      const task = asObj(raw)
      return task !== null && ACTIVE_TASK_STATUS.has(asStr(task.status) ?? '') && (asStr(task.roomId) ?? null) === roomId
    })
  const inWorkBots = (botId: string, roomId: string | null): boolean => {
    const entry = workBots?.[botId]
    if (entry === undefined || entry === null || entry === false || typeof entry !== 'object') return false
    return (asStr(asObj(entry)?.roomId) ?? null) === roomId
  }
  const pausedWorks = decodePausedWorks(work)

  if (target.kind === 'room') {
    const room = listOf(t.rooms)
      .map(asRoom)
      .find((r) => r !== null && r.id === target.id)
    if (room === undefined || room === null) return NO_WORK
    const members = Array.isArray(room.members) ? room.members.filter((m): m is string => typeof m === 'string') : []
    const fromRoomList = listOf(workRooms?.[target.id])
      .map((raw) => asStr(asObj(raw)?.botId))
      .filter(nonNull)
    const workingMembers = [...new Set([...members.filter((m) => hasActiveTask(m, target.id) || inWorkBots(m, target.id)), ...fromRoomList])]
    return {
      memberWorking: false,
      roomWorking: workingMembers.length > 0,
      workingMembers,
      roomPaused: room.idlePaused !== undefined && room.idlePaused !== null && typeof room.idlePaused === 'object',
      pausedWorks: pausedWorks.filter((pw) => pw.roomId === target.id)
    }
  }

  // 私聊：带 roomId 的 paused 项属于那个群；不带 roomId 的才按参与的 Bot（from/to）归属
  return {
    ...NO_WORK,
    memberWorking: hasActiveTask(target.id, null) || inWorkBots(target.id, null),
    pausedWorks: pausedWorks.filter((pw) => pw.roomId === null && (pw.toBotId === target.id || pw.fromBotId === target.id))
  }
}

function asRoom(raw: unknown): { id: string; members: unknown; idlePaused: unknown } | null {
  const room = asObj(raw)
  const id = asStr(room?.id)
  return room !== null && id !== null ? { id, members: room.members, idlePaused: room.idlePaused } : null
}

// ———————— 5) 电脑操作：computerLive.asks{id→{…}} 与 computerLive.bots{botId→{state, app?, waitingFor?, steps}} ————————

export interface ComputerAskItem {
  readonly id: string
  readonly botId: string
  readonly appName: string
  readonly roomId: string | null
}

/** 电脑操作请求：asks{id→{id, botId, sessionId, appName, at, roomId?, icon?, callId?}}。 */
export function decodeComputerAsks(computerLive: unknown): ComputerAskItem[] {
  const asks = asObj(asObj(computerLive)?.asks)
  if (asks === null) return []
  const out: ComputerAskItem[] = []
  for (const [key, raw] of Object.entries(asks)) {
    const ask = asObj(raw)
    const botId = asStr(ask?.botId)
    const appName = asStr(ask?.appName)
    if (ask === null || botId === null || appName === null) continue
    out.push({ id: asStr(ask.id) ?? key, botId, appName, roomId: asStr(ask.roomId) })
  }
  return out
}

export interface ComputerActiveItem {
  readonly botId: string
  readonly app: string | null
  readonly waitingFor: string | null
}

/** 正在操作电脑的 Bot：computerLive.bots 里 state 为 bot/waiting 的条目；已有请求卡的 Bot 不重复出卡。 */
export function decodeComputerActive(computerLive: unknown, askBotIds: ReadonlySet<string> = new Set()): ComputerActiveItem[] {
  const bots = asObj(asObj(computerLive)?.bots)
  if (bots === null) return []
  const out: ComputerActiveItem[] = []
  for (const [botId, raw] of Object.entries(bots)) {
    const entry = asObj(raw)
    const state = asStr(entry?.state)
    if (entry === null || botId === '' || (state !== 'bot' && state !== 'waiting') || askBotIds.has(botId)) continue
    out.push({ botId, app: asStr(entry.app), waitingFor: asStr(entry.waitingFor) })
  }
  return out
}

// ———————— 6) 模型失败修复：state.bots[].blocked / failures[sessionId] / sessionMissing ————————

export type ModelRecoveryKind = 'blocked' | 'overflow' | 'session-missing'

export interface ModelRecoveryItem {
  readonly key: string
  readonly botId: string
  readonly kind: ModelRecoveryKind
  readonly code: string | null
  /** overflow：溢出的分段会话 id（new-part 的 sessionId）；session-missing：丢失的会话 id。 */
  readonly sessionId: string | null
  readonly message: string | null
}

/**
 * - blocked={code, provider?, status?, requestId?, at} → 重试 resume {botId}
 * - failures[sessionId]={turn, code, message?, …} → 开干净新段 new-part {botId, sessionId}；
 *   bot.latestTurn 大于 failure.turn 时视为已结算旧失败，不再出卡（chat-recovery-043）
 * - sessionMissing（字符串）→ recover-session {botId}
 */
export function decodeModelRecoveries(bots: unknown): ModelRecoveryItem[] {
  const out: ModelRecoveryItem[] = []
  for (const raw of listOf(bots)) {
    const bot = asObj(raw)
    const botId = asStr(bot?.id)
    if (bot === null || botId === null) continue
    const blocked = asObj(bot.blocked)
    if (blocked !== null) {
      out.push({ key: `${botId}:blocked`, botId, kind: 'blocked', code: asStr(blocked.code), sessionId: asStr(bot.sessionId), message: null })
    }
    const failures = asObj(bot.failures)
    const latestTurn = typeof bot.latestTurn === 'number' && Number.isFinite(bot.latestTurn) ? bot.latestTurn : null
    if (failures !== null) {
      for (const [sessionId, rawFailure] of Object.entries(failures)) {
        const failure = asObj(rawFailure)
        if (sessionId === '' || failure === null) continue
        const turn = typeof failure.turn === 'number' && Number.isFinite(failure.turn) ? failure.turn : null
        if (latestTurn !== null && turn !== null && latestTurn > turn) continue
        out.push({
          key: `${botId}:overflow:${sessionId}`,
          botId,
          kind: 'overflow',
          code: asStr(failure.code),
          sessionId,
          message: asStr(failure.message)
        })
      }
    }
    const missing = asStr(bot.sessionMissing)
    if (missing !== null) {
      out.push({ key: `${botId}:session-missing`, botId, kind: 'session-missing', code: null, sessionId: missing, message: null })
    }
  }
  return out
}

// ———————— 7) 连接器请求：state.connectorRequests{botId→[{id, callId?, sessionId, connectorId, name, purpose, status, askedAt}]} ————————

export interface ConnectorRequestItem {
  readonly requestId: string
  readonly name: string
  readonly purpose: string
  readonly botId: string | null
}

export function decodeConnectorRequests(raw: unknown): ConnectorRequestItem[] {
  const obj = asObj(raw)
  if (obj === null) return []
  const out: ConnectorRequestItem[] = []
  for (const [botId, list] of Object.entries(obj)) {
    for (const item of listOf(list)) {
      const request = asObj(item)
      const id = asStr(request?.id)
      if (request === null || id === null) continue
      out.push({
        requestId: id,
        name: asStr(request.name) ?? asStr(request.connectorId) ?? id,
        purpose: asStr(request.purpose) ?? '',
        botId
      })
    }
  }
  return out
}

// ———————— 8) 学习审批：live.learning{botId→[skill{…} | agents{…}]} ————————

export type LearningApprovalItem =
  | { readonly id: string; readonly botId: string; readonly kind: 'skill'; readonly title: string; readonly description: string }
  | { readonly id: string; readonly botId: string; readonly kind: 'agents'; readonly title: string; readonly description: string }

/** skill {id, action, name, description, content, why, previous?{content}}；agents {id, path, edits[{op, old, text, why}]}。 */
export function decodeLearningApprovals(raw: unknown): LearningApprovalItem[] {
  const obj = asObj(raw)
  if (obj === null) return []
  const out: LearningApprovalItem[] = []
  for (const [botId, list] of Object.entries(obj)) {
    for (const item of listOf(list)) {
      const entry = asObj(item)
      const id = asStr(entry?.id)
      if (entry === null || id === null) continue
      const path = asStr(entry.path)
      if (path !== null) {
        const why = asStr(asObj((Array.isArray(entry.edits) ? entry.edits : [])[0])?.why) ?? ''
        out.push({ id, botId, kind: 'agents', title: path, description: why })
      } else {
        const name = asStr(entry.name)
        if (name === null) continue
        out.push({ id, botId, kind: 'skill', title: name, description: asStr(entry.description) ?? asStr(entry.why) ?? '' })
      }
    }
  }
  return out
}

// ———————— 9) 邮件发送确认：state.mailRequests{botId→[{id, …, to, cc, bcc, subject, …, status, …}]} ————————

export interface MailConfirmItem {
  readonly requestId: string
  readonly to: string
  readonly subject: string
  readonly botId: string | null
  /** status 缺省或为 pending 才可作答；其余状态（sent/failed/canceled）只读呈现。 */
  readonly pending: boolean
  readonly status: string | null
}

export function decodeMailRequests(raw: unknown): MailConfirmItem[] {
  const obj = asObj(raw)
  if (obj === null) return []
  const out: MailConfirmItem[] = []
  for (const [botId, list] of Object.entries(obj)) {
    for (const item of listOf(list)) {
      const request = asObj(item)
      const id = asStr(request?.id)
      if (request === null || id === null) continue
      const status = asStr(request.status)
      out.push({
        requestId: id,
        to: isNonEmptyStringArray(request.to) ? request.to.join(', ') : (asStr(request.to) ?? ''),
        subject: asStr(request.subject) ?? id,
        botId,
        pending: status === null || status === 'pending',
        status
      })
    }
  }
  return out
}

// ———————— 停靠区模型 ————————

export interface DockModel {
  readonly approvals: readonly ToolApprovalItem[]
  /** DSH 原生提问：0.4.3+ 的 userQuestions[]。 */
  readonly questionGroups: readonly QuestionGroupItem[]
  /** Bot ask_user 提问：state.questions。与 questionGroups 并存，互不影响。 */
  readonly askUserQuestions: readonly AskUserQuestionItem[]
  readonly secrets: readonly SecretRequestItem[]
  readonly computerAsks: readonly ComputerAskItem[]
  readonly computerActive: readonly ComputerActiveItem[]
  readonly modelRecoveries: readonly ModelRecoveryItem[]
  readonly connectorRequests: readonly ConnectorRequestItem[]
  readonly learningApprovals: readonly LearningApprovalItem[]
  readonly mailConfirms: readonly MailConfirmItem[]
  /** 待处理总数（只数可作答的）：用于「审批待处理」音效与是否渲染停靠区。 */
  readonly pendingCount: number
}

const EMPTY_DOCK: DockModel = {
  approvals: [],
  questionGroups: [],
  askUserQuestions: [],
  secrets: [],
  computerAsks: [],
  computerActive: [],
  modelRecoveries: [],
  connectorRequests: [],
  learningApprovals: [],
  mailConfirms: [],
  pendingCount: 0
}

/** 从主进程推送的团队数据快照（live 键并入顶层的合并对象）派生停靠区全部卡片。 */
export function buildDockModel(team: unknown, now: number = Date.now()): DockModel {
  const t = asObj(team)
  if (t === null) return EMPTY_DOCK
  const approvals = decodeToolApprovals(t.work)
  const questionGroups = decodeQuestionGroups(t.userQuestions, now)
  // 两类提问卡并存、各自独立解码：不因 userQuestions 存在而跳过 state.questions（真实 0.4.7 两键同时存在）
  const askUserQuestions = decodeAskUserQuestions(t.questions)
  const secrets = decodeSecretRequests(t.secretRequests)
  const computerAsks = decodeComputerAsks(t.computerLive)
  const computerActive = decodeComputerActive(t.computerLive, new Set(computerAsks.map((ask) => ask.botId)))
  const modelRecoveries = decodeModelRecoveries(t.bots)
  const connectorRequests = decodeConnectorRequests(t.connectorRequests)
  const learningApprovals = decodeLearningApprovals(t.learning)
  const mailConfirms = decodeMailRequests(t.mailRequests)
  const pendingCount =
    approvals.filter((a) => a.answerable).length +
    questionGroups.filter((q) => !q.expired).length +
    askUserQuestions.filter((q) => q.imWithheldReason === null).length +
    secrets.length +
    computerAsks.length +
    modelRecoveries.length +
    connectorRequests.length +
    learningApprovals.length +
    mailConfirms.filter((m) => m.pending).length
  return {
    approvals,
    questionGroups,
    askUserQuestions,
    secrets,
    computerAsks,
    computerActive,
    modelRecoveries,
    connectorRequests,
    learningApprovals,
    mailConfirms,
    pendingCount
  }
}

/** 脱敏错误文案：确保不含密钥值、token 参数或 Bearer 凭据。 */
export function sanitizeApprovalError(raw: string, secretValue?: string): string {
  let out = raw
  if (secretValue && secretValue.length > 0) {
    out = out.split(secretValue).join('[redacted]')
  }
  out = out.replace(/([?&](?:token|key|secret|auth)=)[^&\s]+/gi, '$1[redacted]')
  out = out.replace(/(Bearer\s+)\S+/gi, '$1[redacted]')
  return out
}
