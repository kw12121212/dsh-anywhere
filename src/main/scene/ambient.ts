/**
 * 环境生物（场景规格 ambient 分区：ambient-spawn、ambient-anchors、ambient-behavior、ambient-collision；
 * pixel-office-ambient-actors）。纯装饰的猫、狗、鸟、蝴蝶由小镇规模确定性派生，记录在场景的 ambient 数组，
 * 不进入 Bot 的占用表、寻路与冲突结算，只单向让行村民与其它生物。与空闲踱步同样不读墙钟与随机数：
 * 巡游方向取自生物 id 与步序号的 FNV-1a 哈希。
 * 长椅格、树格与路灯格也在这里按规格参数推出：渲染层经这里的 benchCells 取长椅格画 town-bench；
 * 树格与路灯格在渲染层另有一份实现（daylight.ts），两份结果由一致性单测锁定，正式代码不跨层引用。
 */
import { CELL_CORRIDOR, CELL_OPEN_FLOOR, CELL_VOID, type Cell, cellKind, type FloorLayout } from './layout'
import { fnv1a32 } from './idle-stroll'
import { codepointCompare, type SceneSpec, SceneSpecError } from './spec'

/** 地形名对应的格种类：道路、广场开放区、草地（镇内的 CELL_VOID）。 */
export const AMBIENT_TERRAIN_KINDS: Readonly<Record<string, number>> = { corridor: CELL_CORRIDOR, 'open-floor': CELL_OPEN_FLOOR, meadow: CELL_VOID }
export const AMBIENT_SPECIES = ['bird', 'butterfly', 'cat', 'dog'] as const
export type AmbientSpecies = (typeof AMBIENT_SPECIES)[number]
export const AMBIENT_BEHAVIORS = ['stationary', 'patrol'] as const
export type AmbientBehavior = (typeof AMBIENT_BEHAVIORS)[number]
/** 方向表（ambient-behavior 的 directionOrder）：场景逻辑只支持这四个方向各出现一次。 */
const DIRECTION_NAMES = ['up', 'right', 'down', 'left'] as const
export type AmbientDirection = (typeof DIRECTION_NAMES)[number]
const DELTAS: Readonly<Record<string, Cell>> = { up: { x: 0, y: -1 }, right: { x: 1, y: 0 }, down: { x: 0, y: 1 }, left: { x: -1, y: 0 } }

const key = (cell: Cell): string => `${cell.x},${cell.y}`
const sameCell = (a: Cell | null, b: Cell | null): boolean => a !== null && b !== null && a.x === b.x && a.y === b.y
const manhattan = (a: Cell, b: Cell): number => Math.abs(a.x - b.x) + Math.abs(a.y - b.y)

/** 场景里一条环境生物的记录，字段集合固定为这五项；cell 为 null 表示本 tick 不显示（被村民挤走且无处可让）。 */
export interface SceneAmbient {
  readonly id: string
  readonly species: AmbientSpecies
  readonly cell: Cell | null
  readonly facing: string
  readonly moving: boolean
}

/** 由小镇布局派生出的一只生物：锚点、行为与允许地形。没有合法锚点的生物不派生。 */
export interface AmbientCreature {
  readonly id: string
  readonly species: AmbientSpecies
  readonly anchor: Cell
  readonly behavior: AmbientBehavior
  readonly terrains: readonly string[]
  readonly radius: number
}

export interface AmbientRules {
  readonly plazaCreatures: readonly AmbientSpecies[]
  readonly blockSpeciesCycle: readonly AmbientSpecies[]
  readonly directionOrder: readonly AmbientDirection[]
  /** hashInput 的两个部分怎样拼：生物 id 是否在前，以及中间的单字符分隔符。 */
  readonly hashIdFirst: boolean
  readonly hashSeparator: string
  readonly facingDefault: string
  readonly stepIntervalTicks: number
  readonly relocateOrder: readonly AmbientDirection[]
  readonly lampColumnStride: number
  readonly treeHashX: number
  readonly treeHashY: number
  readonly treeHashModulus: number
  readonly behaviorOf: Readonly<Record<string, AmbientBehavior>>
  readonly terrainsOf: Readonly<Record<string, readonly string[]>>
  readonly radiusOf: Readonly<Record<string, number>>
}

const isSpecies = (value: string): value is AmbientSpecies => (AMBIENT_SPECIES as readonly string[]).includes(value)

/** 实现只支持的取值（逐项相等断言）：规格改成别的取值时抛 SceneSpecError，不静默沿用。 */
const AMBIENT_FIXED: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  'ambient-spawn': { array: 'ambient', arrayOrder: 'codepoint-asc', blockScope: 'blocks-with-rooms' },
  'ambient-anchors': {
    alertCell: 'room.x+floor((room.width-1)/2),room.y-1',
    benchCells: 'openArea.x+1,openArea.bottom;openArea.x+width-2,openArea.bottom',
    birdAnchor: 'nearest-tree-to-plaza-centre-tie-y-x-else-plaza-centre',
    blockAnchor: 'corridorColumns[i].x,corridorRows[0].y',
    butterflyAnchor: 'nearest-meadow-to-block-anchor-tie-y-x-else-none',
    catAnchor: 'bench0-right-if-inside-open-area-else-plaza-centre',
    lampCells: 'corridor-rows-both-sides-first-meadow-not-alert-not-tree',
    treeCells: 'town-cell-void-and-(x*treeHashX+y*treeHashY)%treeHashModulus==0-not-alert'
  },
  'ambient-behavior': {
    birdRadius: '2',
    birdTerrain: 'meadow',
    butterflyRadius: '4',
    butterflyTerrain: 'meadow',
    catRadius: '2',
    catTerrain: 'open-floor',
    dogRadius: '6',
    dogTerrain: 'corridor,open-floor,meadow',
    encoding: 'utf8',
    hash: 'fnv1a32'
  },
  'ambient-collision': {
    order: 'ambient-id-codepoint-asc',
    previousMissing: 'place-at-anchor-no-move',
    relocateFallback: 'cell-null-then-return-to-anchor-if-free',
    relocateSearch: 'allowed-cells-by-manhattan-then-y-then-x-asc',
    sameTickGuard: 'prev.tick<tick-else-copy-prev',
    staleCell: 'return-to-anchor-if-not-allowed',
    yield: 'stay-if-target-occupied-by-bot-agent-ambient-bench-tree-lamp-or-out-of-terrain'
  }
}


/** 读出并校验 ambient 分区的全部参数。可以按规格配置的只有：广场与街区的物种表、方向表（四个方向各一次的任意排列）、
 * hashInput（两部分与中间的单字符分隔符）、facingDefault、步长与路灯步长、树哈希的三个整数。 */
export function readAmbientRules(spec: SceneSpec): AmbientRules {
  for (const [id, params] of Object.entries(AMBIENT_FIXED)) {
    for (const [param, expected] of Object.entries(params)) {
      const actual = /^\d+$/.test(expected) ? String(spec.int('ambient', id, param)) : spec.string('ambient', id, param)
      if (actual !== expected) throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 只支持 ${expected}，实际为 ${actual}`)
    }
  }
  const speciesList = (id: string, param: string): AmbientSpecies[] => {
    const values = spec.list('ambient', id, param)
    if (values.some((value) => !isSpecies(value))) throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 含未知物种，实际为 ${values.join(',')}`)
    return values.filter(isSpecies)
  }
  // 方向表：up、right、down、left 各出现一次，顺序由规格决定（哈希对表长取模取方向）。
  const directionListOf = (id: string, param: string): AmbientDirection[] => {
    const dirs = spec.list('ambient', id, param)
    if (dirs.length !== 4 || DIRECTION_NAMES.some((name) => dirs.filter((dir) => dir === name).length !== 1)) {
      throw new SceneSpecError(`场景规格 ${id} 的 ${param} 必须是 up、right、down、left 各出现一次，实际为 ${dirs.join(',')}`)
    }
    return dirs as AmbientDirection[]
  }
  const positive = (id: string, param: string): number => {
    const value = spec.int('ambient', id, param)
    if (value < 1) throw new SceneSpecError(`场景规格规则 ${id} 的参数 ${param} 必须是正整数，实际为 ${value}`)
    return value
  }
  const plazaCreatures = speciesList('ambient-spawn', 'plazaCreatures')
  const blockSpeciesCycle = speciesList('ambient-spawn', 'blockSpeciesCycle')
  const lampColumnStride = positive('ambient-anchors', 'lampColumnStride')
  const treeHashX = positive('ambient-anchors', 'treeHashX')
  const treeHashY = positive('ambient-anchors', 'treeHashY')
  const treeHashModulus = positive('ambient-anchors', 'treeHashModulus')
  if (treeHashModulus < 2) throw new SceneSpecError(`场景规格 ambient-anchors 的 treeHashModulus 不能小于 2，实际为 ${treeHashModulus}`)
  // hashInput 形如 ambientId:stepIndex 或 stepIndex@ambientId：两部分都是这两个名字之一，中间是单个非字母分隔符；
  // 先后顺序与分隔符都按规格拼哈希输入，所以改其中一个就会改变巡游方向。
  const hashInput = spec.string('ambient', 'ambient-behavior', 'hashInput')
  const hashInputMatch = /^(ambientId|stepIndex)([^A-Za-z])(ambientId|stepIndex)$/.exec(hashInput)
  if (hashInputMatch === null || hashInputMatch[1] === hashInputMatch[3]) {
    throw new SceneSpecError(`场景规格 ambient-behavior 的 hashInput 只支持 ambientId 与 stepIndex 以单个非字母分隔符相连，实际为 ${hashInput}`)
  }
  const directionOrder = directionListOf('ambient-behavior', 'directionOrder')
  const relocateOrder = directionListOf('ambient-collision', 'relocateOrder')
  const facingDefault = spec.string('ambient', 'ambient-behavior', 'facingDefault')
  const stepIntervalTicks = positive('ambient-behavior', 'stepIntervalTicks')
  const behaviorOf: Record<string, AmbientBehavior> = {}
  for (const behavior of AMBIENT_BEHAVIORS) {
    for (const species of speciesList('ambient-behavior', behavior)) behaviorOf[species] = behavior
  }
  const terrainsOf: Record<string, readonly string[]> = {}
  const radiusOf: Record<string, number> = {}
  for (const species of AMBIENT_SPECIES) {
    const terrains = spec.list('ambient', 'ambient-behavior', `${species}Terrain`)
    if (terrains.some((terrain) => !(terrain in AMBIENT_TERRAIN_KINDS))) throw new SceneSpecError(`场景规格 ambient-behavior 的 ${species}Terrain 含未知地形，实际为 ${terrains.join(',')}`)
    terrainsOf[species] = terrains
    const radius = spec.int('ambient', 'ambient-behavior', `${species}Radius`)
    if (radius < 0) throw new SceneSpecError(`场景规格 ambient-behavior 的 ${species}Radius 不能为负，实际为 ${radius}`)
    radiusOf[species] = radius
  }
  return {
    plazaCreatures,
    blockSpeciesCycle,
    directionOrder,
    hashIdFirst: hashInputMatch[1] === 'ambientId',
    hashSeparator: hashInputMatch[2]!,
    facingDefault,
    stepIntervalTicks,
    relocateOrder,
    lampColumnStride,
    treeHashX,
    treeHashY,
    treeHashModulus,
    behaviorOf,
    terrainsOf,
    radiusOf
  }
}

const inRect = (cell: Cell, rect: { x: number; y: number; width: number; height: number }): boolean =>
  cell.x >= rect.x && cell.x < rect.x + rect.width && cell.y >= rect.y && cell.y < rect.y + rect.height

/** 镇内的装饰用地（草地）：不是道路、广场或建筑的一部分。 */
export function isAmbientMeadow(layout: FloorLayout, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < layout.width && y < layout.height && cellKind(layout, x, y) === CELL_VOID
}

/** 等待处理建筑上方的「!」格（每个房间包围盒顶行的正中一格）。 */
export function alertCells(layout: FloorLayout): Cell[] {
  return layout.rooms.map((room) => ({ x: room.x + Math.floor((room.width - 1) / 2), y: room.y - 1 }))
}

/** 广场底行的两处长椅格（ambient-anchors 的 benchCells）。 */
export function benchCells(layout: FloorLayout): Cell[] {
  const area = layout.openArea
  const bottom = area.y + area.height - 1
  const cells = [
    { x: area.x + 1, y: bottom },
    { x: area.x + area.width - 2, y: bottom }
  ]
  return cells.filter((cell, index) => cells.findIndex((other) => sameCell(other, cell)) === index)
}

/** 全部装饰树格（按 y 再 x 升序）：镇内草地且树哈希命中，避开「!」格。 */
export function treeCells(layout: FloorLayout, rules: AmbientRules): Cell[] {
  const alerts = new Set(alertCells(layout).map(key))
  const out: Cell[] = []
  for (let y = 0; y < layout.height; y++) {
    for (let x = 0; x < layout.width; x++) {
      if (isAmbientMeadow(layout, x, y) && !alerts.has(key({ x, y })) && (x * rules.treeHashX + y * rules.treeHashY) % rules.treeHashModulus === 0) out.push({ x, y })
    }
  }
  return out
}

/** 全部路灯格：沿每条道路行两侧紧邻的一行，每 lampColumnStride 列取第一块非「!」、非树且未被先前路灯占用的草地。 */
export function lampCells(layout: FloorLayout, rules: AmbientRules): Cell[] {
  const alerts = new Set(alertCells(layout).map(key))
  const trees = new Set(treeCells(layout, rules).map(key))
  const out: Cell[] = []
  const taken = new Set<string>()
  for (const row of layout.corridorRows) {
    for (const side of [-1, 1]) {
      const y = row.y + side
      for (let x0 = row.xFrom; x0 <= row.xTo; x0 += rules.lampColumnStride) {
        const xEnd = Math.min(row.xTo, x0 + rules.lampColumnStride - 1)
        for (let x = x0; x <= xEnd; x++) {
          const at = key({ x, y })
          if (taken.has(at) || trees.has(at) || !isAmbientMeadow(layout, x, y) || alerts.has(at)) continue
          out.push({ x, y })
          taken.add(at)
          break
        }
      }
    }
  }
  return out
}

/** 距 origin 曼哈顿距离最近的一格，平局取 y 小者、再取 x 小者；候选为空时返回 null。 */
function nearest<T extends Cell>(origin: Cell, candidates: readonly T[]): T | null {
  let best: T | null = null
  let bestDistance = Number.POSITIVE_INFINITY
  for (const candidate of candidates) {
    const distance = manhattan(origin, candidate)
    if (best === null || distance < bestDistance || (distance === bestDistance && (candidate.y < best.y || (candidate.y === best.y && candidate.x < best.x)))) {
      best = candidate
      bestDistance = distance
    }
  }
  return best
}

export function plazaCentre(layout: FloorLayout): Cell {
  return { x: layout.openArea.x + Math.floor(layout.openArea.width / 2), y: layout.openArea.y + Math.floor(layout.openArea.height / 2) }
}

/** 猫的锚点：第一张长椅右侧一格——在广场开放区内才是合法格，否则取广场中心。 */
export function catAnchor(layout: FloorLayout): Cell {
  const bench = benchCells(layout)[0]
  if (bench === undefined) return plazaCentre(layout)
  const right = { x: bench.x + 1, y: bench.y }
  return inRect(right, layout.openArea) && cellKind(layout, right.x, right.y) === CELL_OPEN_FLOOR ? right : plazaCentre(layout)
}

/** 鸟的锚点：距广场中心最近的装饰树格（平局取 y、x 小者），没有树时取广场中心。 */
export function birdAnchor(layout: FloorLayout, rules: AmbientRules): Cell {
  return nearest(plazaCentre(layout), treeCells(layout, rules)) ?? plazaCentre(layout)
}

/** 街区锚点：第 index 个街区左侧支路列与主路行的交点；街区没有支路列或小镇没有道路行时为 null。 */
export function blockAnchor(layout: FloorLayout, index: number): Cell | null {
  const column = layout.corridorColumns[index]
  const row = layout.corridorRows[0]
  return column === undefined || row === undefined ? null : { x: column.x, y: row.y }
}

/** 蝴蝶的锚点：距街区锚点最近的草地格（平局取 y、x 小者）；没有草地时为 null，蝴蝶不生成。 */
export function butterflyAnchor(layout: FloorLayout, origin: Cell | null): Cell | null {
  if (origin === null) return null
  const meadow: Cell[] = []
  for (let y = 0; y < layout.height; y++) {
    for (let x = 0; x < layout.width; x++) if (isAmbientMeadow(layout, x, y)) meadow.push({ x, y })
  }
  return nearest(origin, meadow)
}

/** 含房间的街区（不含开放区），按楼层顺序；与 corridorColumns 的顺序一致。 */
export function ambientBlocks(floorIds: readonly string[], rooms: readonly { floorId: string }[], openFloorId: string): string[] {
  return floorIds.filter((floorId) => floorId !== openFloorId && rooms.some((room) => room.floorId === floorId))
}

/** 派生种群（id 码点升序）：广场上 plazaCreatures 各一只，每个含房间的街区按顺序在 blockSpeciesCycle 间循环各一只。 */
export function deriveAmbient(rules: AmbientRules, layout: FloorLayout, blocks: readonly string[]): AmbientCreature[] {
  const creatures: AmbientCreature[] = []
  const add = (id: string, species: AmbientSpecies, anchor: Cell | null): void => {
    if (anchor !== null) creatures.push({ id, species, anchor, behavior: rules.behaviorOf[species] ?? 'stationary', terrains: rules.terrainsOf[species] ?? [], radius: rules.radiusOf[species] ?? 0 })
  }
  for (const species of rules.plazaCreatures) {
    const anchor = species === 'cat' ? catAnchor(layout) : species === 'bird' ? birdAnchor(layout, rules) : plazaCentre(layout)
    add(`ambient-plaza-${species}`, species, anchor)
  }
  blocks.forEach((_, index) => {
    const species = rules.blockSpeciesCycle[index % rules.blockSpeciesCycle.length]
    const origin = blockAnchor(layout, index)
    add(`ambient-block-${index}-${species}`, species, species === 'butterfly' ? butterflyAnchor(layout, origin) : origin)
  })
  return creatures.sort((a, b) => codepointCompare(a.id, b.id))
}

/** 允许格：在小镇内、地形允许、距自己锚点不超过半径，且不是长椅、树或路灯格。 */
export function isAmbientCellAllowed(layout: FloorLayout, rules: AmbientRules, creature: AmbientCreature, cell: Cell, decor: ReadonlySet<string>): boolean {
  if (cell.x < 0 || cell.y < 0 || cell.x >= layout.width || cell.y >= layout.height) return false
  const kind = cellKind(layout, cell.x, cell.y)
  if (!creature.terrains.some((terrain) => AMBIENT_TERRAIN_KINDS[terrain] === kind)) return false
  if (manhattan(cell, creature.anchor) > creature.radius) return false
  return !decor.has(key(cell))
}

/** 长椅、树与路灯格的集合：环境生物常规步进与让位都不站这些格。 */
export function ambientDecor(layout: FloorLayout, rules: AmbientRules): Set<string> {
  return new Set([...benchCells(layout), ...treeCells(layout, rules), ...lampCells(layout, rules)].map(key))
}

const directionToward = (from: Cell, to: Cell): string => (Math.abs(to.x - from.x) >= Math.abs(to.y - from.y) ? (to.x >= from.x ? 'right' : 'left') : to.y >= from.y ? 'down' : 'up')

/**
 * 结算本 tick 的环境生物（按 id 码点升序）。previous 是上一场景的 ambient（没有上一场景或旧夹具没有 ambient 时为 undefined）。
 * villagers 是本 tick Bot 与 Agent 结算后所在的格：生物不与它们同格，但生物从不进入 Bot 的占用表、不阻塞 Bot。
 *  - 没有上一拍且没有村民：落在各自锚点不动。
 *  - 没有上一拍但有村民（旧夹具没有 ambient 数组，或上一场景缺该生物的记录如新增街区派生出新 id）：与过期格同一路径，
 *    先落在当前锚点再按让位规则结算——锚点被村民占用就立即让位，保证任何 tick 任何生物不与任何 Bot 或 Agent 同格。
 *  - 过期格检查（staleCell=return-to-anchor-if-not-allowed）：上一拍 cell 在当前布局下既不是允许格也不等于当前锚点
 *    （团队规模变化后小镇重排，旧格过期）→ 视同没有上一拍，落在当前锚点不动，再按让位规则结算；先于同 tick 守卫与常规步进。
 *  - 当前格被村民占用：立即让位（不受步长与同 tick 守卫限制，猫与鸟同样适用）——先按 relocateOrder 找合法相邻格，
 *    再按距当前格曼哈顿距离、y、x 升序在允许格内找最近合法格，都没有则 cell 置 null。
 *  - 同 tick 重建（上一场景 tick 不小于本 tick）：原样沿用上一拍的 cell、facing、moving。
 *  - 上一拍 cell 为 null：锚点未被占用就回到锚点，否则仍为 null。回锚点只看锚点有没有被占（锚点按定义合法）——
 *    鸟的锚点本身是树格，这里不套用树格排除。
 *  - 巡游类每 stepIntervalTicks 步进一次：方向取自 fnv1a32(生物 id + ":" + 步序号)，目标格合法才移入并 moving=true。
 */
export function stepAmbient(
  rules: AmbientRules,
  layout: FloorLayout,
  creatures: readonly AmbientCreature[],
  previous: readonly SceneAmbient[] | undefined,
  previousTick: number,
  tick: number,
  villagers: readonly Cell[]
): SceneAmbient[] {
  const villagerCells = new Set(villagers.map(key))
  const decor = ambientDecor(layout, rules)
  const previousOf = new Map((previous ?? []).map((item) => [item.id, item]))
  const settled: SceneAmbient[] = []
  for (let index = 0; index < creatures.length; index++) {
    const creature = creatures[index]!
    const prev = previousOf.get(creature.id)
    const stay = (cell: Cell | null, facing: string): SceneAmbient => ({ id: creature.id, species: creature.species, cell, facing, moving: false })
    if (prev === undefined && villagers.length === 0) {
      settled.push(stay(creature.anchor, rules.facingDefault))
      continue
    }
    // 其他生物本 tick 已结算的格子，或尚未结算的生物上一拍所在的格子。
    const heldByOthers = (cell: Cell): boolean => {
      for (let other = 0; other < creatures.length; other++) {
        if (other === index) continue
        const at = other < index ? settled[other]!.cell : previousOf.get(creatures[other]!.id)?.cell ?? null
        if (sameCell(at, cell)) return true
      }
      return false
    }
    const free = (cell: Cell): boolean => !villagerCells.has(key(cell)) && !heldByOthers(cell)
    const legal = (cell: Cell): boolean => free(cell) && isAmbientCellAllowed(layout, rules, creature, cell, decor)
    const move = (cell: Cell, facing: string): SceneAmbient => ({ id: creature.id, species: creature.species, cell, facing, moving: true })
    // 过期格检查（ambient-collision 的 staleCell），先于让位、同 tick 守卫与常规步进：上一拍 cell 在当前布局下既不是允许格
    // 也不等于当前锚点（团队规模变化后小镇重排，旧格过期），或上一场景根本没有该生物的记录 → 视同没有上一拍，
    // 落在当前锚点不动，随后照常让位。
    const stale = prev === undefined || (prev.cell !== null && !sameCell(prev.cell, creature.anchor) && !isAmbientCellAllowed(layout, rules, creature, prev.cell, decor))
    const current: Cell | null = stale ? creature.anchor : prev.cell
    const facing = stale ? rules.facingDefault : prev.facing
    // 让位：当前格被村民占用，立即挪走（同 tick 重建也让位）。
    if (current !== null && villagerCells.has(key(current))) {
      const neighbour = rules.relocateOrder.find((dir) => legal({ x: current.x + DELTAS[dir]!.x, y: current.y + DELTAS[dir]!.y }))
      if (neighbour !== undefined) {
        settled.push(move({ x: current.x + DELTAS[neighbour]!.x, y: current.y + DELTAS[neighbour]!.y }, neighbour))
        continue
      }
      const candidates: Cell[] = []
      for (let dy = -creature.radius; dy <= creature.radius; dy++) {
        for (let dx = -(creature.radius - Math.abs(dy)); dx <= creature.radius - Math.abs(dy); dx++) {
          const at = { x: creature.anchor.x + dx, y: creature.anchor.y + dy }
          if (isAmbientCellAllowed(layout, rules, creature, at, decor) && free(at)) candidates.push(at)
        }
      }
      const target = nearest(current, candidates)
      if (target !== null) {
        settled.push(move(target, directionToward(current, target)))
        continue
      }
      settled.push(stay(null, facing))
      continue
    }
    if (previousTick >= tick) {
      settled.push({ id: creature.id, species: creature.species, cell: current, facing, moving: stale ? false : (prev?.moving ?? false) })
      continue
    }
    if (current === null) {
      settled.push(stay(free(creature.anchor) ? creature.anchor : null, facing))
      continue
    }
    if (!stale && creature.behavior === 'patrol' && tick % rules.stepIntervalTicks === 0) {
      const stepIndex = String(Math.floor(tick / rules.stepIntervalTicks))
      const hash = fnv1a32(rules.hashIdFirst ? `${creature.id}${rules.hashSeparator}${stepIndex}` : `${stepIndex}${rules.hashSeparator}${creature.id}`)
      const dir = rules.directionOrder[hash % rules.directionOrder.length]!
      const next = { x: current.x + DELTAS[dir]!.x, y: current.y + DELTAS[dir]!.y }
      settled.push(legal(next) ? move(next, dir) : stay(current, facing))
      continue
    }
    settled.push(stay(current, facing))
  }
  return settled
}
