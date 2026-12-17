/**
 * Electron 像素版房间对象纯逻辑（electron-office-room-objects）：
 * - 群待办（rooms[].todos）：未完成在前、再按 createdAt 升序
 * - 白板任务看板（rooms[].tasks）：active/review/blocked 为开放、其余为历史，只显示最近一条备注
 * - 群目标与阶段（rooms[].goal）、群进度（room-progress）、群公告（rooms[].notice）
 * - 待办正文、任务目标、进度、结果与备注不写入日志与诊断上报
 */

export interface RoomTodo {
  readonly id: string
  readonly text: string
  readonly done: boolean
  readonly createdAt: number
}

export type TaskStatus = 'active' | 'review' | 'blocked' | 'done' | 'cancelled'

export interface RoomTask {
  readonly id: string
  readonly botId: string | null
  readonly goal: string
  readonly status: TaskStatus
  readonly startedAt: number
  readonly progress: string
  readonly blockedCause: string | null
  readonly latestNote: string | null
}

export interface RoomTaskBoard {
  readonly open: readonly RoomTask[]
  readonly history: readonly RoomTask[]
}

/** 阶段的归一化状态：passed / done 计已完成、active 为当前、其余待开始。 */
export type RoomGoalStageState = 'pending' | 'active' | 'done'

export interface RoomGoalStage {
  readonly title: string
  /** 上游阶段状态原文：完整面板照原样显示。 */
  readonly status: string
  /** 阶段 id（stages[].id），缺失为 null；群目标的 current 优先按它匹配。 */
  readonly id: string | null
  /** status 的归一化结果（不改变 status 的原值）。 */
  readonly state: RoomGoalStageState
}

export interface RoomGoal {
  readonly title: string
  readonly status: string
  readonly stages: readonly RoomGoalStage[]
  /** 当前阶段（goal.current）：阶段 id 或阶段标题的原文，缺失为 null。 */
  readonly current: string | null
}

export interface RoomProgressRound {
  readonly callId: string
  readonly speaking: readonly string[]
  readonly replyCount: number
}

const OPEN_TASK_STATUSES = new Set<string>(['active', 'review', 'blocked'])

function asObj(v: unknown): Record<string, unknown> | null {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null
}

function asStr(v: unknown): string | null {
  return typeof v === 'string' && v.length > 0 ? v : null
}

function asNum(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0
}

/** 解码并排序群待办：未完成在前，再按 createdAt 升序（room-board-endpoints-0310）。 */
export function decodeRoomTodos(raw: unknown): readonly RoomTodo[] {
  if (!Array.isArray(raw)) return []
  const items: RoomTodo[] = []
  for (const entry of raw) {
    const obj = asObj(entry)
    const id = asStr(obj?.id)
    const text = asStr(obj?.text)
    if (obj === null || id === null || text === null) continue
    items.push({ id, text, done: obj.done === true, createdAt: asNum(obj.createdAt) })
  }
  items.sort((a, b) => Number(a.done) - Number(b.done) || a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return items
}

/** 解码并划分白板任务看板：开放任务（active/review/blocked）按 startedAt 升序，只保留最近一条备注。 */
export function decodeRoomTasks(raw: unknown): RoomTaskBoard {
  const map = asObj(raw)
  if (map === null) return { open: [], history: [] }
  const open: RoomTask[] = []
  const history: RoomTask[] = []
  for (const [key, val] of Object.entries(map)) {
    const obj = asObj(val)
    if (obj === null) continue
    const id = asStr(obj.id) ?? key
    const goal = asStr(obj.goal) ?? ''
    const rawStatus = asStr(obj.status) ?? 'active'
    const status: TaskStatus =
      rawStatus === 'active' || rawStatus === 'review' || rawStatus === 'blocked' || rawStatus === 'done' || rawStatus === 'cancelled'
        ? rawStatus
        : 'active'
    const blocked = asObj(obj.blocked)
    const blockedCause = asStr(blocked?.cause) ?? asStr(obj.reason)
    const notes = Array.isArray(obj.notes) ? obj.notes : []
    let latestNote: string | null = null
    if (notes.length > 0) {
      const last = asObj(notes[notes.length - 1])
      latestNote = asStr(last?.text)
    }
    const task: RoomTask = {
      id,
      botId: asStr(obj.botId),
      goal,
      status,
      startedAt: asNum(obj.startedAt),
      progress: typeof obj.progress === 'string' ? obj.progress : '',
      blockedCause,
      latestNote
    }
    if (OPEN_TASK_STATUSES.has(status)) open.push(task)
    else history.push(task)
  }
  const byStart = (a: RoomTask, b: RoomTask): number => a.startedAt - b.startedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  open.sort(byStart)
  history.sort(byStart)
  return { open, history }
}

export function decodeRoomGoal(raw: unknown): RoomGoal | null {
  const obj = asObj(raw)
  if (obj === null) return null
  const title = asStr(obj.title) ?? asStr(obj.objective)
  if (title === null) return null
  const stages: RoomGoalStage[] = []
  for (const item of Array.isArray(obj.stages) ? obj.stages : []) {
    const s = asObj(item)
    const stTitle = asStr(s?.title)
    if (stTitle !== null) {
      const status = asStr(s?.status) ?? 'pending'
      stages.push({ title: stTitle, status, id: asStr(s?.id), state: stageStateOf(status) })
    }
  }
  return { title, status: asStr(obj.status) ?? 'active', stages, current: asStr(obj.current) }
}

/** 阶段状态归一化（electron-office-inworld-info）：passed / done → done，active → active，其余 → pending。 */
export function stageStateOf(status: string): RoomGoalStageState {
  if (status === 'passed' || status === 'done') return 'done'
  return status === 'active' ? 'active' : 'pending'
}

export function decodeRoomProgress(raw: unknown): readonly RoomProgressRound[] {
  if (!Array.isArray(raw)) return []
  const rounds: RoomProgressRound[] = []
  for (const item of raw) {
    const obj = asObj(item)
    if (obj === null) continue
    const callId = asStr(obj.callId) ?? 'round'
    const speaking = Array.isArray(obj.speaking) ? obj.speaking.filter((v): v is string => typeof v === 'string') : []
    const replyCount = Array.isArray(obj.replies) ? obj.replies.length : 0
    rounds.push({ callId, speaking, replyCount })
  }
  return rounds
}
