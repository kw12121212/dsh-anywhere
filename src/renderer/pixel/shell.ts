// 像素办公室只读骨架的视图模型（纯逻辑，不依赖 DOM 与 Preact）：
// 导航状态机、缩略总览房间格、「需要你」分节、搜索索引、未读派生、整数倍缩放与可见区域。
// 输入是主进程推送的团队数据快照（scene-read-fields 的只读字段）；本模块不发起任何请求、不含任何写调用。

import { shellText } from './shell-text'

export type Level = 'overview' | 'floor' | 'room'

export interface NavState {
  level: Level
  floorId: string | null
  roomId: string | null
  /** 面包屑：从总览到当前层级依次经过的层级 id（不含总览）。 */
  trail: { level: Level; id: string }[]
}

export interface RoomCell {
  roomId: string
  name: string
  memberCount: number
  /** 该房间有等待用户处理的项（提问、审批、卡片或收件箱条目）时为真。 */
  pending: boolean
}

export interface FloorRow {
  floorId: string
  name: string
  rooms: RoomCell[]
  /** 单层房间数超过 12：该行横向滚动，不分页。 */
  scrolls: boolean
}

export interface PendingItem {
  kind: string
  /** 跳转目标：chatKind 为 room 时是群 id，为 bot 时是 Bot id。 */
  chatId: string
  chatKind: 'room' | 'bot'
  title: string
  summary: string
}

export interface NeedsYou {
  total: number
  sections: { kind: string; items: PendingItem[] }[]
}

export interface SearchHit {
  kind: 'room' | 'bot'
  id: string
  name: string
  floorId: string | null
}

export interface UnreadView {
  counts: Record<string, number>
  total: number
}

// —— 导航 ——

export const initialNav = (): NavState => ({ level: 'overview', floorId: null, roomId: null, trail: [] })

export function navOpen(state: NavState, level: Level, id: string): NavState {
  if (level === 'overview') {
    return initialNav()
  }
  if (level === 'floor') {
    return { level: 'floor', floorId: id, roomId: null, trail: [{ level: 'floor', id }] }
  }
  // room：保留当前楼层（从总览直接进房间时楼层未知，由调用方先给楼层）
  return {
    level: 'room',
    floorId: state.floorId,
    roomId: id,
    trail: [...state.trail, { level: 'room', id }]
  }
}

export function navBack(state: NavState): NavState {
  if (state.level === 'room') {
    return { level: 'floor', floorId: state.floorId, roomId: null, trail: state.trail.slice(0, 1) }
  }
  if (state.level === 'floor') {
    return initialNav()
  }
  return state
}

// —— 团队数据的最小读取（缺失一律不显示、不报错）——

interface Team {
  bots: { id: string; name?: string; sectionId?: string | null }[]
  rooms: { id: string; name?: string; members?: string[]; sectionId?: string | null }[]
  sections: { id: string; name?: string; collapsed?: boolean }[]
  agents: { id: string; name?: string }[]
}

function readTeam(state: unknown): Team {
  const s = (typeof state === 'object' && state !== null ? state : {}) as Record<string, unknown>
  const arr = <T>(key: string): T[] => {
    const v = s[key]
    return Array.isArray(v) ? (v as T[]) : []
  }
  return {
    bots: arr('bots'),
    rooms: arr('rooms'),
    sections: arr('sections'),
    agents: arr('agents')
  }
}

// pendingRoomIds：有等待用户处理项的房间。来源按 scene-read-fields：live.work.approvals（含 roomId）、
// state.userQuestions（0.4.3+ 数组形态与旧 Record 形态）与 state.questions（Bot ask_user 映射，并存不互斥）、
// live.inbox（含 roomId）、state.views（会话 id）。
// 本阶段只做「是否有」的布尔派生，具体条目的分节归 buildNeedsYou。
function pendingByRoom(state: unknown, live: Record<string, unknown> | null): Set<string> {
  const out = new Set<string>()
  const merged = mergedView(state, live)
  const work = merged['work']
  if (isRecord(work)) {
    const approvals = work['approvals']
    if (Array.isArray(approvals)) {
      for (const a of approvals) {
        const roomId = isRecord(a) ? a['roomId'] : undefined
        if (typeof roomId === 'string') out.add(roomId)
      }
    }
  }
  const inbox = merged['inbox']
  if (Array.isArray(inbox)) {
    for (const it of inbox) {
      const roomId = isRecord(it) ? it['roomId'] : undefined
      if (typeof roomId === 'string') out.add(roomId)
    }
  }
  const views = merged['views']
  if (isRecord(views)) {
    for (const id of Object.keys(views)) addRoomOfSession(state, out, id)
  }
  for (const q of collectQuestionEntries(merged)) {
    addRoomOfSession(state, out, q.sessionId)
  }
  return out
}

interface QuestionEntry {
  readonly sessionId: string
  readonly text: string
}

/**
 * 统一解析 state.userQuestions（0.4.3+ 数组形态与旧 Record 形态）及 state.questions（Bot ask_user 映射）。
 * 两者在 DS-Bot 0.4.7 中并存，不得互斥降级。
 */
function collectQuestionEntries(merged: Record<string, unknown>): QuestionEntry[] {
  const out: QuestionEntry[] = []
  const pushFromValue = (sessionId: string, val: unknown): void => {
    if (sessionId.trim().length === 0) return
    if (Array.isArray(val)) {
      for (const q of val) {
        if (!isRecord(q) || typeof q['question'] !== 'string') continue
        out.push({ sessionId, text: q['question'] })
      }
      return
    }
    if (isRecord(val)) {
      if (Array.isArray(val['questions'])) {
        pushFromValue(sessionId, val['questions'])
      } else if (typeof val['question'] === 'string') {
        out.push({ sessionId, text: val['question'] })
      }
    }
  }

  const userQuestions = merged['userQuestions']
  if (Array.isArray(userQuestions)) {
    for (const entry of userQuestions) {
      if (!isRecord(entry)) continue
      const sessionId = typeof entry['sessionId'] === 'string' ? entry['sessionId'].trim() : ''
      if (sessionId.length === 0) continue
      if (Array.isArray(entry['questions'])) {
        pushFromValue(sessionId, entry['questions'])
      } else if (typeof entry['question'] === 'string') {
        out.push({ sessionId, text: entry['question'] })
      }
    }
  } else if (isRecord(userQuestions)) {
    for (const [sessionId, list] of Object.entries(userQuestions)) {
      pushFromValue(sessionId, list)
    }
  }

  const questions = merged['questions']
  if (isRecord(questions)) {
    for (const [sessionId, val] of Object.entries(questions)) {
      pushFromValue(sessionId, val)
    }
  }
  return out
}

// addRoomOfSession：会话 id 对应的群（rooms[].sessionId 不在登记字段里；Bot 的 sessionId 可定位其所在群）。
// 登记字段里群没有会话 id，所以只能经 Bot 反查：该会话属于某 Bot，且该 Bot 是某群成员时记该群；
// 找不到就不亮角标（缺失不显示、不报错）。
function addRoomOfSession(state: unknown, out: Set<string>, sessionId: string): void {
  const team = readTeam(state)
  const bot = team.bots.find((b) => (b as { sessionId?: string }).sessionId === sessionId)
  if (bot === undefined) return
  for (const room of team.rooms) {
    if (room.members?.includes(bot.id) === true) {
      out.add(room.id)
      return
    }
  }
}

// mergedView：live 键并入顶层的合并全量对象；调用方另传 live 时以 live 覆盖同名键。
function mergedView(state: unknown, live: Record<string, unknown> | null): Record<string, unknown> {
  const base = (typeof state === 'object' && state !== null ? state : {}) as Record<string, unknown>
  return live === null ? base : { ...base, ...live }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v)
}

// —— 缩略总览 ——

export const SCROLL_THRESHOLD = 12
/** 开放工位区的楼层 id（model-floors-from-sections 的 openFloorId 登记值）。 */
export const OPEN_FLOOR_ID = 'open-floor'

export function buildOverview(state: unknown, live: Record<string, unknown> | null, lang: 'zh' | 'en' = 'zh'): FloorRow[] {
  const team = readTeam(state)
  const pending = pendingByRoom(state, live)
  // 未归组的房间归入开放工位区：用楼层 id 作键，未归组用 OPEN_FLOOR_ID
  const inSection = new Map<string, Team['rooms']>()
  for (const room of team.rooms) {
    const sid = room.sectionId ?? OPEN_FLOOR_ID
    const list = inSection.get(sid) ?? []
    list.push(room)
    inSection.set(sid, list)
  }
  const rows: FloorRow[] = team.sections.map((sec) => {
    const rooms = inSection.get(sec.id) ?? []
    inSection.delete(sec.id)
    return {
      floorId: sec.id,
      name: sec.name ?? sec.id,
      rooms: rooms.map((r) => ({
        roomId: r.id,
        name: r.name ?? r.id,
        memberCount: Array.isArray(r.members) ? r.members.length : 0,
        pending: pending.has(r.id)
      })),
      scrolls: rooms.length > SCROLL_THRESHOLD
    }
  })
  // 未归组与不属于任何群的 Bot 所在的一层：「开放工位区」
  // 未归组与不属于任何群的 Bot 所在的一层：「开放工位区」。该层在模型里恒存在
  //（需求方 2026-12-12 代定：模型层少一个条件分支，显示与否交给视图层判断）
  const openRooms = [...inSection.values()].flat()
  {
    rows.push({
      floorId: OPEN_FLOOR_ID,
      name: shellText().open[lang],
      rooms: openRooms.map((r) => ({
        roomId: r.id,
        name: r.name ?? r.id,
        memberCount: Array.isArray(r.members) ? r.members.length : 0,
        pending: pending.has(r.id)
      })),
      scrolls: openRooms.length > SCROLL_THRESHOLD
    })
  }
  return rows
}

// —— 「需要你」汇总（只展示与跳转，不含任何写调用）——

export function buildNeedsYou(state: unknown, live: Record<string, unknown> | null): NeedsYou {
  const team = readTeam(state)
  const merged = mergedView(state, live)
  const botName = new Map(team.bots.map((b) => [b.id, b.name ?? b.id]))
  const roomOfBot = (botId: string): string | null => {
    for (const room of team.rooms) {
      if (room.members?.includes(botId) === true) return room.id
    }
    return null
  }
  const botOfSession = new Map<string, string>()
  for (const b of team.bots) {
    const sid = (b as { sessionId?: string }).sessionId
    if (typeof sid === 'string') botOfSession.set(sid, b.id)
  }
  const sections = new Map<string, PendingItem[]>()
  const push = (kind: string, chatId: string, chatKind: 'room' | 'bot', title: string, summary: string): void => {
    const list = sections.get(kind) ?? []
    list.push({ kind, chatId, chatKind, title, summary })
    sections.set(kind, list)
  }

  const work = merged['work']
  const approvals = isRecord(work) && Array.isArray(work['approvals']) ? work['approvals'] : []
  for (const a of approvals) {
    if (!isRecord(a)) continue
    const roomId = typeof a['roomId'] === 'string' ? a['roomId'] : null
    const botId = typeof a['botId'] === 'string' ? a['botId'] : null
    const tool = typeof a['tool'] === 'string' ? a['tool'] : ''
    const chatId = roomId ?? (botId !== null ? roomOfBot(botId) ?? botId : null)
    if (chatId === null) continue
    push('approval', chatId, roomId !== null || chatId !== botId ? 'room' : 'bot', botId !== null ? botName.get(botId) ?? botId : chatId, tool)
  }
  for (const q of collectQuestionEntries(merged)) {
    const botId = botOfSession.get(q.sessionId) ?? q.sessionId
    const roomId = roomOfBot(botId)
    push('question', roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, q.text)
  }
  const secret = merged['secretRequests']
  if (isRecord(secret)) {
    for (const [botId, list] of Object.entries(secret)) {
      if (!Array.isArray(list)) continue
      for (const r of list) {
        if (!isRecord(r)) continue
        const name = typeof r['name'] === 'string' ? r['name'] : ''
        const roomId = roomOfBot(botId)
        push('secret', roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, name)
      }
    }
  }
  const connector = merged['connectorRequests']
  if (isRecord(connector)) {
    for (const [botId, list] of Object.entries(connector)) {
      if (!Array.isArray(list)) continue
      for (const r of list) {
        if (!isRecord(r)) continue
        const name = typeof r['name'] === 'string' ? r['name'] : ''
        const roomId = roomOfBot(botId)
        push('connector', roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, name)
      }
    }
  }
  const learning = merged['learning']
  if (isRecord(learning)) {
    for (const [botId, list] of Object.entries(learning)) {
      if (!Array.isArray(list)) continue
      const roomId = roomOfBot(botId)
      for (let i = 0; i < list.length; i++) {
        push('learning', roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, String(i + 1))
      }
    }
  }
  const browser = merged['browserHolds']
  if (isRecord(browser)) {
    for (const [botId, hold] of Object.entries(browser)) {
      if (!isRecord(hold) || hold['by'] !== 'bot') continue
      const roomId = roomOfBot(botId)
      push('browser', roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, '')
    }
  }

  const order = ['question', 'approval', 'secret', 'connector', 'learning', 'browser']
  const out = order.filter((k) => sections.has(k)).map((k) => ({ kind: k, items: sections.get(k) ?? [] }))
  return { total: out.reduce((n, s) => n + s.items.length, 0), sections: out }
}

// —— 搜索（区域无关折叠：与 state-persistence 的 local-search-folded-column 同义）——

export function buildSearchIndex(state: unknown): SearchHit[] {
  const team = readTeam(state)
  const hits: SearchHit[] = []
  for (const room of team.rooms) {
    hits.push({ kind: 'room', id: room.id, name: room.name ?? room.id, floorId: room.sectionId ?? null })
  }
  for (const bot of team.bots) {
    hits.push({ kind: 'bot', id: bot.id, name: bot.name ?? bot.id, floorId: bot.sectionId ?? null })
  }
  return hits
}

export function foldText(text: string): string {
  return text.toLowerCase()
}

export function search(index: SearchHit[], query: string): SearchHit[] {
  const q = foldText(query.trim())
  if (q === '') return []
  return index.filter((h) => foldText(h.name).includes(q))
}

// —— 未读派生 ——

export function deriveUnread(state: unknown, readIds: ReadonlySet<string>): UnreadView {
  const s = (typeof state === 'object' && state !== null ? state : {}) as Record<string, unknown>
  const src = s['unread']
  const counts: Record<string, number> = {}
  let total = 0
  if (isRecord(src)) {
    for (const [chatId, n] of Object.entries(src)) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) continue
      const shown = readIds.has(chatId) ? 0 : n // 已读：显式清零（派生结果可读出「已读」）
      counts[chatId] = shown
      total += shown
    }
  }
  return { counts, total }
}

// —— 整数倍缩放与可见区域 ——

export function integerScale(contentW: number, contentH: number, viewW: number, viewH: number, dpr: number): number {
  // 视口按物理像素计：DPR 放大后能容纳的整数倍更多，但倍数本身仍是整数。
  const w = viewW * dpr
  const h = viewH * dpr
  const fit = Math.min(Math.floor(w / contentW), Math.floor(h / contentH))
  return Math.max(1, Number.isFinite(fit) ? fit : 1)
}

export function visibleRange(contentW: number, contentH: number, scrollX: number, scrollY: number, viewW: number, viewH: number): { x: number; y: number; w: number; h: number } {
  // 滚动偏移钳到 [0, content - view] 并向下取整（像素对齐）
  const maxX = Math.max(0, contentW - viewW)
  const maxY = Math.max(0, contentH - viewH)
  const x = Math.min(Math.max(0, Math.floor(scrollX)), maxX)
  const y = Math.min(Math.max(0, Math.floor(scrollY)), maxY)
  const w = Math.max(0, Math.min(viewW, contentW - x))
  const h = Math.max(0, Math.min(viewH, contentH - y))
  return { x, y, w, h }
}

// —— 无障碍：状态以形状加颜色双重区分并带可读名称 ——

/** 每种状态一个不同形状（形状与颜色双重区分，不只靠颜色）；可读名称由 I18n 的 statusName 给出。 */
export const STATUS_SHAPES: Record<string, string> = {
  error: 'triangle',
  offline: 'hollow-circle',
  paused: 'square',
  waiting: 'question',
  working: 'gear',
  done: 'check',
  idle: 'dot'
}

export function statusShape(status: string, lang: 'zh' | 'en' = 'zh'): { shape: string; name: string } {
  // 可读名称取自 I18n 文案表（经 shell-text 注入），形状在这里给出
  return { shape: STATUS_SHAPES[status] ?? 'unknown', name: shellText().status[lang][status] ?? status }
}

// —— 快捷键（Ctrl/Cmd 双写：macOS 用 Cmd，其余用 Ctrl）——

export function modifierFor(platform: string): 'cmd' | 'ctrl' {
  return platform === 'darwin' ? 'cmd' : 'ctrl'
}

export function shortcutFor(platform: string, key: string): string {
  return `${modifierFor(platform)}+${key}`
}
