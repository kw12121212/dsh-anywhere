/**
 * 农场收获纯逻辑（pixel-town-harvest）：可通行格与出生格、可收获 / 隐藏判定、出货箱今天与昨天计数、相邻交互候选。
 * 不依赖 DOM、node 与 Electron；当前时刻全部来自注入的 now，不读 Date.now / Math.random / 网络，不写日志；
 * 任务的标题、目标、正文等一律不读取，代码里不出现中文字面量（文案由 I18n 负责）。
 *
 * 几何来自 buildFarmLayout（farm-map）；各垄的作物与 farmLayout.plots 同序对位（orderedFarmPlots 的结果），与 draw-farm / 热区同一口径。
 */
import { codepointCompare } from '../../main/scene/spec'
import { CROP_SPECIES, type CropSpecies, type FarmCrop, type FarmCrops, type FarmPlot } from './farm-crops'
import { type Cell, type FarmLayout } from './farm-map'

// —— 时长与化身 ——

/** 未收获的成熟作物自有效更新时间起保留的时长：now 不早于 updatedAt + 3 天即自动入箱（隐藏、不可收获）。 */
export const HARVEST_AUTOBIN_MS = 3 * 86400000
/** 本机已收获标记的保留时长：now - updatedAt >= 30 天即淘汰（此时作物早已自动入箱，显示不变）。 */
export const HARVEST_KEEP_MS = 30 * 86400000
export const HARVEST_AUTOBIN_DAYS = 3
export const HARVEST_KEEP_DAYS = 30

export type FarmFacing = 'down' | 'up' | 'left' | 'right'
/** 农场化身的出生格：菜园行之后那条走道行的 x=1，朝下；每次进入农场都从这里出发。 */
export const FARM_SPAWN: Cell = { x: 1, y: 2 }
export const FARM_SPAWN_FACING: FarmFacing = 'down'
/** 一次按键移动一格的方向增量。 */
export const FARM_STEP: Readonly<Record<FarmFacing, Cell>> = {
  down: { x: 0, y: 1 },
  up: { x: 0, y: -1 },
  left: { x: -1, y: 0 },
  right: { x: 1, y: 0 }
}
/** 键盘方向键 / WASD（大小写不敏感；也接受 e.code 形态的 KeyW/A/S/D）到朝向的映射；其它键返回 null。 */
export function farmFacingForKey(key: string): FarmFacing | null {
  switch (key) {
    case 'ArrowDown':
    case 'KeyS':
    case 's':
    case 'S':
      return 'down'
    case 'ArrowUp':
    case 'KeyW':
    case 'w':
    case 'W':
      return 'up'
    case 'ArrowLeft':
    case 'KeyA':
    case 'a':
    case 'A':
      return 'left'
    case 'ArrowRight':
    case 'KeyD':
    case 'd':
    case 'D':
      return 'right'
    default:
      return null
  }
}

// —— 作物对位 ——

/** 一株作物在农场里的位置：私聊菜园的作物 roomId 为 null，否则是某群垄上的任务。 */
export interface FarmCropEntry {
  readonly crop: FarmCrop
  readonly cell: Cell
  readonly roomId: string | null
}

/**
 * 全部作物的身份与格坐标（菜园先、再按 farmLayout.plots 的顺序各垄）：第 i 垄的第 j 格是第 i 群（orderedFarmPlots 同序）的第 j 株。
 */
export function farmCropEntries(farmLayout: FarmLayout, plots: readonly FarmPlot[], farm: FarmCrops): FarmCropEntry[] {
  const out: FarmCropEntry[] = []
  farm.garden.forEach((crop, index) => {
    const cell = farmLayout.garden.crops[index]
    if (cell !== undefined) out.push({ crop, cell, roomId: null })
  })
  farmLayout.plots.forEach((row, index) => {
    const plot = plots[index]
    if (plot === undefined) return
    row.crops.forEach((cell, cropIndex) => {
      const crop = plot.crops[cropIndex]
      if (crop !== undefined) out.push({ crop, cell, roomId: row.roomId })
    })
  })
  return out
}

// —— 可通行格 ——

const cellKey = (cell: Cell): string => `${cell.x},${cell.y}`

/** 不可通行的格：农舍、出货箱、所有木牌、土垄（含作物与果树）、菜园土垄与空田。 */
export function farmBlockedCells(farmLayout: FarmLayout): ReadonlySet<string> {
  const blocked = new Set<string>()
  blocked.add(cellKey(farmLayout.house))
  blocked.add(cellKey(farmLayout.bin))
  for (const row of farmLayout.plots) {
    blocked.add(cellKey(row.sign))
    for (const cell of row.soil) blocked.add(cellKey(cell))
  }
  for (const cell of farmLayout.garden.soil) blocked.add(cellKey(cell))
  for (const cell of farmLayout.emptyField ?? []) blocked.add(cellKey(cell))
  return blocked
}

/** 农场化身能否站到某一格：地界内且不是不可通行格；非整数坐标一律不可通行。 */
export function farmWalkable(farmLayout: FarmLayout, cell: Cell): boolean {
  if (!Number.isInteger(cell.x) || !Number.isInteger(cell.y)) return false
  if (cell.x < 0 || cell.y < 0 || cell.x >= farmLayout.width || cell.y >= farmLayout.height) return false
  return !farmBlockedCells(farmLayout).has(cellKey(cell))
}

/** 按朝向走一格：目标格可通行则移动，否则原地不动（不点击寻路）。 */
export function farmStep(farmLayout: FarmLayout, cell: Cell, facing: FarmFacing): Cell {
  const step = FARM_STEP[facing]
  const next = { x: cell.x + step.x, y: cell.y + step.y }
  return farmWalkable(farmLayout, next) ? next : cell
}

// —— 可收获与隐藏 ——

/** 一株作物相对收获的状态：非 done 没有收获入口；done 时本机已标记 → marked，now 不早于 updatedAt + 3 天 → autobin，否则可收获。 */
export type CropHarvestState = 'none' | 'harvestable' | 'marked' | 'autobin'

export function cropHarvestState(crop: Pick<FarmCrop, 'id' | 'status' | 'updatedAt'>, harvested: ReadonlySet<string>, now: number): CropHarvestState {
  if (crop.status !== 'done') return 'none'
  if (harvested.has(crop.id)) return 'marked'
  return now >= crop.updatedAt + HARVEST_AUTOBIN_MS ? 'autobin' : 'harvestable'
}

export interface FarmHarvestView {
  /** 可收获的 task id。 */
  readonly harvestable: ReadonlySet<string>
  /** 从画布 / DOM / 热区隐藏的 task id：本机已标记或已自动入箱；土垄与几何保留。 */
  readonly hidden: ReadonlySet<string>
  /** 已自动入箱的 task id（hidden 的子集）。 */
  readonly autobinned: ReadonlySet<string>
}

/** 全部作物（群垄与菜园）的收获视图。 */
export function farmHarvestView(farm: FarmCrops, harvested: ReadonlySet<string>, now: number): FarmHarvestView {
  const harvestable = new Set<string>()
  const hidden = new Set<string>()
  const autobinned = new Set<string>()
  const visit = (crop: FarmCrop): void => {
    const state = cropHarvestState(crop, harvested, now)
    if (state === 'harvestable') harvestable.add(crop.id)
    else if (state === 'marked') hidden.add(crop.id)
    else if (state === 'autobin') {
      hidden.add(crop.id)
      autobinned.add(crop.id)
    }
  }
  for (const plot of farm.plots) for (const crop of plot.crops) visit(crop)
  for (const crop of farm.garden) visit(crop)
  return { harvestable, hidden, autobinned }
}

/** 本机已收获标记是否仍在保留期内（now - updatedAt < 30 天）；满 30 天即淘汰。 */
export function harvestMarkKept(updatedAt: number, now: number): boolean {
  return now - updatedAt < HARVEST_KEEP_MS
}

// —— 出货箱计数 ——

/** 某一时刻所在本地日历日的键（本地时区的年、月、日）；非有限数按 0。 */
export function localDayKey(t: number): string {
  const d = new Date(Number.isFinite(t) ? t : 0)
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`
}

/** 某一时刻前一天的本地日历日键：由 Date 处理跨月与跨年。 */
export function previousDayKey(t: number): string {
  const d = new Date(Number.isFinite(t) ? t : 0)
  const p = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1)
  return `${p.getFullYear()}-${p.getMonth()}-${p.getDate()}`
}

export interface BinCount {
  readonly species: CropSpecies
  readonly count: number
}

export interface FarmBinCounts {
  readonly today: readonly BinCount[]
  readonly yesterday: readonly BinCount[]
}

/**
 * 出货箱计数：done 作物按有效 updatedAt 的本地日历日归入今天或昨天，按固定种类顺序（CROP_SPECIES）只列 count>0 的种类。
 * 只由任务数据推导，不看本机收获标记（清除标记后计数不变）。
 */
export function farmBinCounts(farm: FarmCrops, now: number): FarmBinCounts {
  const today = localDayKey(now)
  const yesterday = previousDayKey(now)
  const todayCounts = new Map<CropSpecies, number>()
  const yesterdayCounts = new Map<CropSpecies, number>()
  const visit = (crop: FarmCrop): void => {
    if (crop.status !== 'done') return
    const day = localDayKey(crop.updatedAt)
    const target = day === today ? todayCounts : day === yesterday ? yesterdayCounts : null
    if (target === null) return
    target.set(crop.species, (target.get(crop.species) ?? 0) + 1)
  }
  for (const plot of farm.plots) for (const crop of plot.crops) visit(crop)
  for (const crop of farm.garden) visit(crop)
  const list = (counts: ReadonlyMap<CropSpecies, number>): BinCount[] =>
    CROP_SPECIES.flatMap((species) => {
      const count = counts.get(species) ?? 0
      return count > 0 ? [{ species, count }] : []
    })
  return { today: list(todayCounts), yesterday: list(yesterdayCounts) }
}

// —— 相邻交互候选 ——

export type FarmInteractable =
  | { readonly kind: 'harvest'; readonly taskId: string; readonly cell: Cell; readonly crop: FarmCrop }
  | { readonly kind: 'bin'; readonly cell: Cell }

/**
 * 农场化身四邻格里可交互的对象：可收获的成熟作物与出货箱，按 y 升序、x 升序、id 码点序
 * （出货箱的 id 视为空串，排在同格之前；出货箱格与作物格不会重合）。隐藏的作物（已标记 / 自动入箱）与相邻的其它作物不算。
 */
export function farmAdjacentInteractables(
  farmLayout: FarmLayout,
  plots: readonly FarmPlot[],
  farm: FarmCrops,
  harvested: ReadonlySet<string>,
  now: number,
  avatar: Cell
): FarmInteractable[] {
  const neighbors: readonly Cell[] = [
    { x: avatar.x, y: avatar.y - 1 },
    { x: avatar.x + 1, y: avatar.y },
    { x: avatar.x, y: avatar.y + 1 },
    { x: avatar.x - 1, y: avatar.y }
  ]
  const byCell = new Map(farmCropEntries(farmLayout, plots, farm).map((entry) => [cellKey(entry.cell), entry]))
  const out: FarmInteractable[] = []
  for (const cell of neighbors) {
    if (cell.x === farmLayout.bin.x && cell.y === farmLayout.bin.y) out.push({ kind: 'bin', cell: farmLayout.bin })
    const entry = byCell.get(cellKey(cell))
    if (entry !== undefined && cropHarvestState(entry.crop, harvested, now) === 'harvestable') {
      out.push({ kind: 'harvest', taskId: entry.crop.id, cell, crop: entry.crop })
    }
  }
  const idOf = (item: FarmInteractable): string => (item.kind === 'bin' ? '' : item.taskId)
  return out.sort((a, b) => a.cell.y - b.cell.y || a.cell.x - b.cell.x || codepointCompare(idOf(a), idOf(b)))
}
