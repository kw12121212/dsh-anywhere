import { fnv1a32 } from '../../main/scene/appearance'

/**
 * 农场作物模型（pixel-office-farm-crops）：把群任务看板、群目标与私聊任务映射为农场里的作物与果树。
 * 渲染层纯逻辑：不依赖 DOM / node / Electron，不进 src/main/scene 与 encodeScene（不改场景规格与 golden）。
 * 时间只取注入的 now 与输入里的 startedAt / createdAt / updatedAt：不读 Date.now、Math.random、网络，不写日志。
 * 缺字段与畸形输入一律按空降级、不抛错；任务的 goal、title、progress、result 与备注等正文不读取、不输出。
 * 只输出可读名称键 labelKey（11 个键的中英文案由 pixel-town-farm-map 补进 I18n），本文件不出现中文字面量。
 * 本变更没有生产入口导入本模块：它登记在 scripts/pixel-reachability.mts 的 PENDING_WIRING，由 pixel-town-farm-map 接线时删除。
 */

export const CROP_SPECIES = ['wheat', 'carrot', 'tomato', 'corn', 'pumpkin', 'radish'] as const
export type CropSpecies = (typeof CROP_SPECIES)[number]
/** 归一化后的任务状态：群任务五态；私聊任务按下述映射归入 active / done / cancelled。 */
export type CropStatus = 'active' | 'review' | 'blocked' | 'done' | 'cancelled'
export type CropForm = 'seedling' | 'sprout' | 'large' | 'heading' | 'mature' | 'yellowing' | 'withered'
/** 作物头顶的标记：等你验收是问号，受阻缺水是水滴，其余为 null。 */
export type CropMarker = 'question' | 'water' | null
export type TreeForm = 'sapling' | 'leafy' | 'blossom' | 'fruiting'

/** active 作物的时长分界（毫秒）：有效开始时间距 now 不足 1 小时是幼苗，不足 6 小时是发芽，其余是大株。 */
export const SEEDLING_UNTIL_MS = 3600000
export const SPROUT_UNTIL_MS = 21600000
/** cancelled 作物自有效更新时间起保留的时长（毫秒）：now 不早于「有效更新时间 + 24 小时」即消失（相等即消失）。 */
export const WITHER_KEEP_MS = 86400000
/** 果树四档的比例分界：不足 0.25 是幼苗，不足 0.5 是长叶，不足 0.75 是开花，其余是结果。 */
export const TREE_SAPLING_BELOW = 0.25
export const TREE_LEAFY_BELOW = 0.5
export const TREE_BLOSSOM_BELOW = 0.75

export const CROP_LABEL_KEYS: Readonly<Record<CropForm, string>> = {
  seedling: 'farmCropSeedling',
  sprout: 'farmCropSprout',
  large: 'farmCropLarge',
  heading: 'farmCropHeading',
  mature: 'farmCropMature',
  yellowing: 'farmCropYellowing',
  withered: 'farmCropWithered'
}

export const TREE_LABEL_KEYS: Readonly<Record<TreeForm, string>> = {
  sapling: 'farmTreeSapling',
  leafy: 'farmTreeLeafy',
  blossom: 'farmTreeBlossom',
  fruiting: 'farmTreeFruiting'
}

export interface FarmCrop {
  readonly id: string
  readonly species: CropSpecies
  readonly status: CropStatus
  readonly form: CropForm
  readonly marker: CropMarker
  readonly labelKey: string
  /** 有效更新时间：有限的 updatedAt，缺失时取有效开始时间。 */
  readonly updatedAt: number
}

export interface FarmTree {
  readonly form: TreeForm
  readonly labelKey: string
  /** 目标已完成：goal.status 为 complete，或全部阶段都已 done（与「满树结果」是两回事）。 */
  readonly complete: boolean
}

export interface FarmPlot {
  readonly roomId: string
  readonly crops: readonly FarmCrop[]
  readonly tree: FarmTree | null
}

export interface FarmCrops {
  /** 每群一垄，按输入 rooms 的顺序（只为确定性；农场显示顺序由 pixel-town-farm-map 按建筑顺序负责）。 */
  readonly plots: readonly FarmPlot[]
  /** 农舍旁菜园：全团队的私聊任务（不带 roomId 的 bots[].tasks[]），按有效开始时间再按 id 排序。 */
  readonly garden: readonly FarmCrop[]
}

export interface FarmCropsInput {
  readonly rooms?: unknown
  readonly bots?: unknown
  /** 当前时刻（epoch 毫秒），由调用方注入；非有限数按 0。 */
  readonly now: number
}

/** 排序与形态计算用的中间量：有效开始时间与有效更新时间都已回退完毕。 */
interface CropDraft {
  readonly id: string
  readonly status: CropStatus
  readonly start: number
  readonly updated: number
}

interface GoalStage {
  readonly id: string | null
  readonly title: string
  readonly state: 'done' | 'active' | 'pending'
}

const ROOM_TASK_STATUSES: ReadonlySet<string> = new Set<CropStatus>(['active', 'review', 'blocked', 'done', 'cancelled'])

function asObj(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null
}

function asStr(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

/** 有限数字才算是时间；NaN、Infinity、字符串日期与缺失都视作缺失。 */
function asFinite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** 群任务状态：缺失或不在五态按 active（与既有 decodeRoomTasks 一致）。 */
function roomTaskStatusOf(value: unknown): CropStatus {
  const status = asStr(value)
  return status !== null && ROOM_TASK_STATUSES.has(status) ? (status as CropStatus) : 'active'
}

const GARDEN_STATUS: Readonly<Record<string, CropStatus>> = {
  running: 'active',
  waiting_work: 'active',
  waiting_approval: 'active',
  completed: 'done',
  done: 'done',
  failed: 'cancelled',
  stopped: 'cancelled',
  interrupted: 'cancelled',
  cancelled: 'cancelled'
}

/** 私聊任务状态：三种进行态是 active、completed / done 是 done、四种终止态是 cancelled；其余（含缺失）不种。 */
function gardenStatusOf(value: unknown): CropStatus | null {
  const status = asStr(value)
  if (status === null || !Object.prototype.hasOwnProperty.call(GARDEN_STATUS, status)) return null
  return GARDEN_STATUS[status] ?? null
}

/** id 的 UTF-16 码元序（与 decodeRoomTasks 的排序比较一致）。 */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

function byStartThenId(a: CropDraft, b: CropDraft): number {
  return a.start - b.start || compareIds(a.id, b.id)
}

function stageStateOf(status: string): GoalStage['state'] {
  if (status === 'passed' || status === 'done') return 'done'
  return status === 'active' ? 'active' : 'pending'
}

function speciesOf(id: string): CropSpecies {
  return CROP_SPECIES[fnv1a32(id) % CROP_SPECIES.length]
}

/** 作物形态只由归一化状态、有效开始时间与有效更新时间决定；返回 null 表示这株作物已经消失。 */
function toCrop(draft: CropDraft, now: number): FarmCrop | null {
  let form: CropForm
  let marker: CropMarker = null
  switch (draft.status) {
    case 'active': {
      const age = now - draft.start
      form = age < SEEDLING_UNTIL_MS ? 'seedling' : age < SPROUT_UNTIL_MS ? 'sprout' : 'large'
      break
    }
    case 'review':
      form = 'heading'
      marker = 'question'
      break
    case 'blocked':
      form = 'yellowing'
      marker = 'water'
      break
    case 'done':
      form = 'mature'
      break
    default:
      if (now >= draft.updated + WITHER_KEEP_MS) return null
      form = 'withered'
  }
  return {
    form,
    id: draft.id,
    labelKey: CROP_LABEL_KEYS[form],
    marker,
    species: speciesOf(draft.id),
    status: draft.status,
    updatedAt: draft.updated
  }
}

/** 有效开始时间：有限的 startedAt，否则有限的 createdAt，否则 now（排队未开工的任务因此是幼苗）。 */
function startOf(obj: Record<string, unknown>, now: number): number {
  return asFinite(obj['startedAt']) ?? asFinite(obj['createdAt']) ?? now
}

/** 有效更新时间：有限的 updatedAt，否则有效开始时间。 */
function updatedOf(obj: Record<string, unknown>, start: number): number {
  return asFinite(obj['updatedAt']) ?? start
}

function buildTree(rawGoal: unknown): FarmTree | null {
  const goal = asObj(rawGoal)
  if (goal === null) return null
  // 标题只用来判断目标是否成立；它与其余正文都不进入输出。
  if (asStr(goal['title']) === null && asStr(goal['objective']) === null) return null
  const stages: GoalStage[] = []
  for (const item of Array.isArray(goal['stages']) ? goal['stages'] : []) {
    const stage = asObj(item)
    const title = asStr(stage?.['title'])
    if (stage === null || title === null) continue
    stages.push({ id: asStr(stage['id']), title, state: stageStateOf(asStr(stage['status']) ?? 'pending') })
  }
  const total = stages.length
  const doneCount = stages.filter((stage) => stage.state === 'done').length
  const complete = asStr(goal['status']) === 'complete' || (total > 0 && doneCount === total)
  let ratio: number
  if (complete) ratio = 1
  else if (total === 0) ratio = 0
  else {
    // current 的解析顺序：匹配阶段 id、匹配阶段标题、首个 active；都没有按已完成比例。
    const current = asStr(goal['current'])
    let index = current === null ? -1 : stages.findIndex((stage) => stage.id === current)
    if (index < 0 && current !== null) index = stages.findIndex((stage) => stage.title === current)
    if (index < 0) index = stages.findIndex((stage) => stage.state === 'active')
    ratio = index < 0 ? doneCount / total : (index + 1) / total
  }
  const form: TreeForm = ratio < TREE_SAPLING_BELOW ? 'sapling' : ratio < TREE_LEAFY_BELOW ? 'leafy' : ratio < TREE_BLOSSOM_BELOW ? 'blossom' : 'fruiting'
  return { complete, form, labelKey: TREE_LABEL_KEYS[form] }
}

function finish(drafts: CropDraft[], now: number): FarmCrop[] {
  const crops: FarmCrop[] = []
  for (const draft of [...drafts].sort(byStartThenId)) {
    const crop = toCrop(draft, now)
    if (crop !== null) crops.push(crop)
  }
  return crops
}

/**
 * 把团队数据映射为农场作物与果树。纯函数：同样的输入与 now 必然得到同样的输出，不修改输入、不抛错。
 * 群任务取 rooms[].tasks（id → 任务）映射，按 rooms 输入顺序每群一垄；私聊任务取 bots[].tasks[] 里不带 roomId 的条目，汇成菜园。
 */
export function buildFarmCrops(input: FarmCropsInput): FarmCrops {
  const source = asObj(input) ?? {}
  const now = asFinite(source['now']) ?? 0
  const plots: FarmPlot[] = []
  for (const rawRoom of Array.isArray(source['rooms']) ? source['rooms'] : []) {
    const room = asObj(rawRoom)
    const roomId = asStr(room?.['id'])
    if (room === null || roomId === null) continue
    const drafts: CropDraft[] = []
    const tasks = asObj(room['tasks'])
    if (tasks !== null) {
      for (const [key, rawTask] of Object.entries(tasks)) {
        const task = asObj(rawTask)
        if (task === null) continue
        const id = asStr(task['id']) ?? (key === '' ? null : key)
        if (id === null) continue
        const start = startOf(task, now)
        drafts.push({ id, start, status: roomTaskStatusOf(task['status']), updated: updatedOf(task, start) })
      }
    }
    plots.push({ crops: finish(drafts, now), roomId, tree: buildTree(room['goal']) })
  }
  const gardenDrafts: CropDraft[] = []
  for (const rawBot of Array.isArray(source['bots']) ? source['bots'] : []) {
    const bot = asObj(rawBot)
    if (bot === null || !Array.isArray(bot['tasks'])) continue
    for (const rawTask of bot['tasks']) {
      const task = asObj(rawTask)
      const id = asStr(task?.['id'])
      // 带非空 roomId 的任务属于群，种在群里那一垄；roomId 缺失、不是字符串或为空串才是私聊任务。
      const roomId = task?.['roomId']
      const status = gardenStatusOf(task?.['status'])
      if (task === null || id === null || (typeof roomId === 'string' && roomId !== '') || status === null) continue
      const start = startOf(task, now)
      gardenDrafts.push({ id, start, status, updated: updatedOf(task, start) })
    }
  }
  return { garden: finish(gardenDrafts, now), plots }
}
