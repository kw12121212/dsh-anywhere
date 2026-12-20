// 像素办公室只读骨架的视图模型（纯逻辑，不依赖 DOM 与 Preact）：
// 两级导航状态机、「需要你」分节、搜索索引、未读派生、整数倍缩放与可见区域。
// 小镇全景的 DOM 街区与建筑列表视图模型在 town.ts（buildTownBlocks），这里只提供它要用的等待处理房间集合。
// 输入是主进程推送的团队数据快照（scene-read-fields 的只读字段）；本模块不发起任何请求、不含任何写调用。

import { shellText } from './shell-text'

/** 导航两级（pixel-office-three-level-navigation）：小镇全景与建筑内部；街区不是独立层级，只是全景里的一个取景目标。 */
export type Level = 'overview' | 'room'

export interface NavState {
  level: Level
  /** 建筑内部：该建筑所在的街区（楼层键），供场景查询；从成员列表等入口进入时沿用当前值。 */
  floorId: string | null
  roomId: string | null
  /** 小镇全景里的取景街区：null 为整镇，'plaza' 为广场，其余为街区（楼层）id。 */
  blockId: string | null
  /** 面包屑：从小镇全景到当前层级依次经过的层级 id（不含小镇全景）。 */
  trail: { level: Level; id: string }[]
}

export interface PendingItem {
  kind: string
  /** 发起村民的 Bot id：只供公告栏的头像位展示（pixel-town-bulletin-board）；群会话条目或解析不到 Bot 时为 null。不改种类、计数、顺序与跳转。 */
  botId: string | null
  /**
   * 该待处理项的时间戳（epoch 毫秒）：只供小镇日报「等你处理」算最早一条的等待时长（pixel-town-daily-news）。
   * 审批取条目的 at，提问取条目或其分组的 askedAt / at，密钥与连接器请求取 askedAt；learning / browser 没有时间戳为 null；
   * 非有限或不大于 0 的值按 null。不改种类、计数、顺序与跳转，也不进任何端点或请求参数。
   */
  at: number | null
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

// —— 导航（两级）——

/** 小镇全景（默认视图）：整镇取景。 */
export const initialNav = (): NavState => ({ level: 'overview', floorId: null, roomId: null, blockId: null, trail: [] })

/** 前进一级：overview 回到小镇全景（整镇取景）；room 进入建筑内部（楼层键由调用方先给到 state.floorId）。 */
export function navOpen(state: NavState, level: Level, id: string): NavState {
  if (level === 'overview') {
    return initialNav()
  }
  return {
    ...state,
    level: 'room',
    roomId: id,
    trail: [{ level: 'room', id }],
  }
}

/** 返回：建筑内部经面包屑回到小镇全景（取景复位为整镇）；已在小镇全景时原样返回。 */
export function navBack(state: NavState): NavState {
  return state.level === 'room' ? initialNav() : state
}

/** 街区跳转：仍在小镇全景内，只把取景换成整镇（null）、广场（'plaza'）或某个街区；面包屑仍为「小镇」。 */
export function jumpToBlock(_state: NavState, blockId: string | null): NavState {
  return { ...initialNav(), blockId }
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
// 这里只做「是否有」的派生（小镇全景的等待处理建筑与 DOM 列表徽标共用这一份判定），具体条目的分节归 buildNeedsYou。
export function pendingRoomIds(state: unknown, live: Record<string, unknown> | null): Set<string> {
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
  /** 提问的时间戳（askedAt 或 at）；解析不到为 null。 */
  readonly at: number | null
}

/** 合法的时间戳：有限且大于 0 的数字（epoch 毫秒）；其余为 null。 */
export function pendingItemAt(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

/** 提问条目或分组上的时间戳：askedAt 优先，其次 at；都没有合法值时为 null。 */
function askedAtOf(record: Record<string, unknown>): number | null {
  return pendingItemAt(record['askedAt']) ?? pendingItemAt(record['at'])
}

/**
 * 统一解析 state.userQuestions（0.4.3+ 数组形态与旧 Record 形态）及 state.questions（Bot ask_user 映射）。
 * 两者在 DS-Bot 0.4.7 中并存，不得互斥降级。
 */
function collectQuestionEntries(merged: Record<string, unknown>): QuestionEntry[] {
  const out: QuestionEntry[] = []
  // 分组（questions 数组所在的对象）自己的时间戳作为组内条目的回落值：条目没有 askedAt / at 时用分组的
  const pushFromValue = (sessionId: string, val: unknown, inheritedAt: number | null = null): void => {
    if (sessionId.trim().length === 0) return
    if (Array.isArray(val)) {
      for (const q of val) {
        if (!isRecord(q) || typeof q['question'] !== 'string') continue
        out.push({ sessionId, text: q['question'], at: askedAtOf(q) ?? inheritedAt })
      }
      return
    }
    if (isRecord(val)) {
      if (Array.isArray(val['questions'])) {
        pushFromValue(sessionId, val['questions'], askedAtOf(val))
      } else if (typeof val['question'] === 'string') {
        out.push({ sessionId, text: val['question'], at: askedAtOf(val) })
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
        pushFromValue(sessionId, entry['questions'], askedAtOf(entry))
      } else if (typeof entry['question'] === 'string') {
        out.push({ sessionId, text: entry['question'], at: askedAtOf(entry) })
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

// —— 小镇全景的 DOM 街区与建筑列表 ——

/** 单街区超过 12 栋：该行横向滚动，不分页（pixel-office-overview-display 的 large-floor）。 */
export const SCROLL_THRESHOLD = 12

/** 某街区在 DOM 列表里是否横向滚动：建筑数超过阈值才滚动，但列表始终列出全部建筑。 */
export function blockScrolls(buildingCount: number): boolean {
  return buildingCount > SCROLL_THRESHOLD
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
  const push = (kind: string, botId: string | null, chatId: string, chatKind: 'room' | 'bot', title: string, summary: string, at: unknown = null): void => {
    const list = sections.get(kind) ?? []
    list.push({ kind, botId, chatId, chatKind, title, summary, at: pendingItemAt(at) })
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
    push('approval', botId, chatId, roomId !== null || chatId !== botId ? 'room' : 'bot', botId !== null ? botName.get(botId) ?? botId : chatId, tool, a['at'])
  }
  for (const q of collectQuestionEntries(merged)) {
    const botId = botOfSession.get(q.sessionId) ?? q.sessionId
    const roomId = roomOfBot(botId)
    push('question', botOfSession.get(q.sessionId) ?? null, roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, q.text, q.at)
  }
  const secret = merged['secretRequests']
  if (isRecord(secret)) {
    for (const [botId, list] of Object.entries(secret)) {
      if (!Array.isArray(list)) continue
      for (const r of list) {
        if (!isRecord(r)) continue
        const name = typeof r['name'] === 'string' ? r['name'] : ''
        const roomId = roomOfBot(botId)
        push('secret', botId, roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, name, r['askedAt'])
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
        push('connector', botId, roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, name, r['askedAt'])
      }
    }
  }
  const learning = merged['learning']
  if (isRecord(learning)) {
    for (const [botId, list] of Object.entries(learning)) {
      if (!Array.isArray(list)) continue
      const roomId = roomOfBot(botId)
      for (let i = 0; i < list.length; i++) {
        push('learning', botId, roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, String(i + 1))
      }
    }
  }
  const browser = merged['browserHolds']
  if (isRecord(browser)) {
    for (const [botId, hold] of Object.entries(browser)) {
      if (!isRecord(hold) || hold['by'] !== 'bot') continue
      const roomId = roomOfBot(botId)
      push('browser', botId, roomId ?? botId, roomId !== null ? 'room' : 'bot', botName.get(botId) ?? botId, '')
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
