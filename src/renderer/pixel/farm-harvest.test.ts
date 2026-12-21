import { describe, expect, it } from 'vitest'
import { CROP_SPECIES, type CropSpecies, type CropStatus, type FarmCrop, type FarmCrops, type FarmPlot, type FarmTree } from './farm-crops'
import { buildFarmLayout, FARM_FIRST_PLOT_ROW, orderedFarmPlots } from './farm-map'
import {
  cropHarvestState,
  farmAdjacentInteractables,
  farmBinCounts,
  farmBlockedCells,
  farmCropEntries,
  farmFacingForKey,
  farmHarvestView,
  farmStep,
  farmWalkable,
  FARM_SPAWN,
  FARM_SPAWN_FACING,
  HARVEST_AUTOBIN_DAYS,
  HARVEST_AUTOBIN_MS,
  HARVEST_KEEP_DAYS,
  HARVEST_KEEP_MS,
  harvestMarkKept,
  localDayKey,
  previousDayKey,
  type FarmInteractable
} from './farm-harvest'

const DAY = 86400000
const HOUR = 3600000
/** 本地日历日构造：测试不依赖固定时区，今天 / 昨天 / 跨月都用本地 Date 构造。 */
const local = (year: number, month: number, day: number, hour = 12): number => new Date(year, month, day, hour).getTime()
const NOW = local(2026, 11, 19, 15)

const crop = (id: string, status: CropStatus = 'done', updatedAt = NOW - HOUR, species: CropSpecies = 'wheat'): FarmCrop => ({
  id,
  species,
  status,
  form: status === 'done' ? 'mature' : 'seedling',
  marker: null,
  labelKey: `key-${status}`,
  updatedAt
})
const tree = (): FarmTree => ({ form: 'leafy', labelKey: 'key-tree', complete: false })
const plot = (roomId: string, crops: readonly FarmCrop[], withTree: FarmTree | null = null): FarmPlot => ({ roomId, crops, tree: withTree })
const farmOf = (plots: readonly FarmPlot[], garden: readonly FarmCrop[] = []): FarmCrops => ({ plots, garden })
const layoutOf = (farm: FarmCrops, order: readonly string[]) => buildFarmLayout({ rooms: [] }, farm, order)
const at = (cell: { x: number; y: number } | null): string => (cell === null ? 'null' : `${cell.x},${cell.y}`)
const ids = (items: readonly FarmInteractable[]): string[] => items.map((item) => (item.kind === 'bin' ? `bin@${at(item.cell)}` : `${item.taskId}@${at(item.cell)}`))
const set = (values: Iterable<string>): string[] => [...new Set(values)].sort()

describe('时长常量与边界（farm-map-harvest-local-markers-and-autobin）', () => {
  it('自动入箱 3 天、标记保留 30 天', () => {
    expect(HARVEST_AUTOBIN_MS).toBe(3 * DAY)
    expect(HARVEST_KEEP_MS).toBe(30 * DAY)
    expect(HARVEST_AUTOBIN_DAYS).toBe(3)
    expect(HARVEST_KEEP_DAYS).toBe(30)
  })

  it('done 作物：updatedAt + 3 天前 1 毫秒仍可收获，恰满 3 天即自动入箱', () => {
    const fresh = crop('c', 'done', NOW - 3 * DAY + 1)
    const edge = crop('c', 'done', NOW - 3 * DAY)
    expect(cropHarvestState(fresh, new Set(), NOW)).toBe('harvestable')
    expect(cropHarvestState(edge, new Set(), NOW)).toBe('autobin')
    expect(cropHarvestState(crop('c', 'done', NOW - 4 * DAY), new Set(), NOW)).toBe('autobin')
  })

  it('本机标记：updatedAt 距 now 前 1 毫秒满 30 天仍保留，恰满 30 天即淘汰', () => {
    expect(harvestMarkKept(NOW - 30 * DAY + 1, NOW)).toBe(true)
    expect(harvestMarkKept(NOW - 30 * DAY, NOW)).toBe(false)
    expect(harvestMarkKept(NOW - 31 * DAY, NOW)).toBe(false)
  })

  it('非 done 作物没有收获入口：任何标记与时间下都是 none', () => {
    const statuses: readonly CropStatus[] = ['active', 'review', 'blocked', 'cancelled']
    for (const status of statuses) {
      expect(cropHarvestState(crop('x', status), new Set(['x']), NOW)).toBe('none')
      expect(cropHarvestState(crop('x', status, NOW - 100 * DAY), new Set(), NOW)).toBe('none')
    }
  })

  it('本机已标记优先于自动入箱：标记过的 done 作物是 marked 而不是 autobin', () => {
    expect(cropHarvestState(crop('m', 'done', NOW - 10 * DAY), new Set(['m']), NOW)).toBe('marked')
    expect(cropHarvestState(crop('m', 'done', NOW - 10 * DAY), new Set(), NOW)).toBe('autobin')
  })
})

describe('收获视图：可收获与隐藏（farm-map-harvest-click-and-animation）', () => {
  const farm = farmOf(
    [plot('r-1', [crop('fresh'), crop('active', 'active'), crop('marked', 'done', NOW - HOUR), crop('autobin', 'done', NOW - 3 * DAY)]), plot('r-2', [])],
    [crop('g-fresh'), crop('g-autobin', 'done', NOW - 9 * DAY)]
  )

  it('fresh 可收获；本机标记与自动入箱隐藏；非 done 不在任何集合里', () => {
    const view = farmHarvestView(farm, new Set(['marked']), NOW)
    expect(set(view.harvestable)).toEqual(['fresh', 'g-fresh'])
    expect(set(view.hidden)).toEqual(['autobin', 'g-autobin', 'marked'])
    expect(set(view.autobinned)).toEqual(['autobin', 'g-autobin'])
    expect(view.hidden.has('active')).toBe(false)
    expect(view.harvestable.has('active')).toBe(false)
  })

  it('清除本机标记后，未自动入箱的成熟作物恢复可收获，已自动入箱的不恢复', () => {
    const view = farmHarvestView(farm, new Set(), NOW)
    expect(set(view.harvestable)).toEqual(['fresh', 'g-fresh', 'marked'])
    expect(set(view.hidden)).toEqual(['autobin', 'g-autobin'])
  })

  it('空农场与全部非 done：三个集合都为空', () => {
    const view = farmHarvestView(farmOf([], []), new Set(), NOW)
    expect(view.harvestable.size).toBe(0)
    expect(view.hidden.size).toBe(0)
    expect(view.autobinned.size).toBe(0)
    const growing = farmHarvestView(farmOf([plot('r', [crop('a', 'active'), crop('b', 'review'), crop('c', 'blocked')])]), new Set(), NOW)
    expect(growing.harvestable.size + growing.hidden.size).toBe(0)
  })
})

describe('出货箱今天 / 昨天按种类计数（farm-map-bin-panel-counts）', () => {
  it('本地日历日键与前一天：跨月、跨年、闰年由本地 Date 处理；非有限数按 0', () => {
    expect(localDayKey(local(2026, 11, 19))).toBe('2026-11-19')
    expect(previousDayKey(local(2026, 11, 19))).toBe('2026-11-18')
    expect(previousDayKey(local(2026, 2, 1))).toBe('2026-1-28')
    expect(previousDayKey(local(2027, 0, 1))).toBe('2026-11-31')
    expect(previousDayKey(local(2024, 2, 1))).toBe('2024-1-29')
    expect(localDayKey(Number.NaN)).toBe(localDayKey(0))
    expect(previousDayKey(Number.POSITIVE_INFINITY)).toBe(previousDayKey(0))
  })

  it('只统计 done 作物、按有效 updatedAt 的本地日归入今天或昨天，前天与明天都不计', () => {
    const farm = farmOf(
      [
        plot('r-1', [
          crop('today', 'done', local(2026, 11, 19, 0)),
          crop('yesterday', 'done', local(2026, 11, 18, 23)),
          crop('two-days', 'done', local(2026, 11, 17, 23)),
          crop('tomorrow', 'done', local(2026, 11, 20, 1)),
          crop('not-done', 'active', local(2026, 11, 19, 10))
        ])
      ],
      [crop('g-yesterday', 'done', local(2026, 11, 18, 1), 'carrot')]
    )
    const counts = farmBinCounts(farm, NOW)
    expect(counts.today).toEqual([{ species: 'wheat', count: 1 }])
    // 种类顺序固定为 CROP_SPECIES（wheat 在 carrot 之前），不按出现先后
    expect(counts.yesterday).toEqual([{ species: 'wheat', count: 1 }, { species: 'carrot', count: 1 }])
  })

  it('按固定种类顺序（wheat/carrot/tomato/corn/pumpkin/radish）列出 count>0 的种类，同种累加', () => {
    const crops = [
      crop('a', 'done', NOW, 'radish'),
      crop('b', 'done', NOW, 'wheat'),
      crop('c', 'done', NOW, 'pumpkin'),
      crop('d', 'done', NOW, 'wheat'),
      crop('e', 'done', NOW, 'corn'),
      crop('f', 'done', NOW, 'tomato'),
      crop('g', 'done', NOW, 'carrot'),
      crop('h', 'done', NOW, 'radish')
    ]
    expect(CROP_SPECIES).toEqual(['wheat', 'carrot', 'tomato', 'corn', 'pumpkin', 'radish'])
    expect(farmBinCounts(farmOf([plot('r', crops)]), NOW).today).toEqual([
      { species: 'wheat', count: 2 },
      { species: 'carrot', count: 1 },
      { species: 'tomato', count: 1 },
      { species: 'corn', count: 1 },
      { species: 'pumpkin', count: 1 },
      { species: 'radish', count: 2 }
    ])
  })

  it('跨月：3 月 1 日的昨天是 2 月 28 日（2026 非闰年）', () => {
    const now = local(2026, 2, 1, 9)
    const farm = farmOf([plot('r', [crop('feb', 'done', local(2026, 1, 28, 20)), crop('mar', 'done', local(2026, 2, 1, 0))])])
    expect(farmBinCounts(farm, now)).toEqual({ today: [{ species: 'wheat', count: 1 }], yesterday: [{ species: 'wheat', count: 1 }] })
  })

  it('空日：没有今天或昨天的 done 作物时对应分组为空数组；空农场两组都空', () => {
    expect(farmBinCounts(farmOf([plot('r', [crop('old', 'done', NOW - 5 * DAY)])]), NOW)).toEqual({ today: [], yesterday: [] })
    expect(farmBinCounts(farmOf([], []), NOW)).toEqual({ today: [], yesterday: [] })
    expect(farmBinCounts(farmOf([plot('r', [crop('today', 'done', NOW)])]), NOW)).toEqual({ today: [{ species: 'wheat', count: 1 }], yesterday: [] })
  })

  it('计数只由任务数据推导：接口不接触本机标记，今天 / 昨天各按本地日历日', () => {
    // 本机标记不进入 farmBinCounts 的参数；同一任务数据下结果恒等
    const farm = farmOf([plot('r', [crop('t', 'done', local(2026, 11, 19, 3)), crop('y', 'done', local(2026, 11, 18, 3))])])
    // 真断言：参数只有任务数据与时钟，结果逐项等于按本地日历日分组的种类计数（今天一株、昨天一株，都是 wheat）
    expect(farmBinCounts(farm, NOW)).toEqual({ today: [{ species: 'wheat', count: 1 }], yesterday: [{ species: 'wheat', count: 1 }] })
    // 23:59 与次日 00:00 分属两天
    const late = local(2026, 11, 19, 23)
    const next = local(2026, 11, 20, 0)
    expect(farmBinCounts(farmOf([plot('r', [crop('l', 'done', late)])]), next).yesterday).toEqual([{ species: 'wheat', count: 1 }])
    expect(farmBinCounts(farmOf([plot('r', [crop('l', 'done', late)])]), next).today).toEqual([])
  })
})

describe('可通行格与农场化身（farm-map-harvest-avatar-walk）', () => {
  const farm = farmOf([plot('r-1', [crop('a'), crop('b', 'active')]), plot('r-2', [], tree()), plot('r-3', [crop('c'), crop('d'), crop('e')])], [crop('g-0')])
  const layout = layoutOf(farm, ['r-1', 'r-2', 'r-3'])
  const blocked = farmBlockedCells(layout)

  it('出生格固定 (1,2) 朝下，落在菜园行后的走道行上且可通行', () => {
    expect(FARM_SPAWN).toEqual({ x: 1, y: 2 })
    expect(FARM_SPAWN_FACING).toBe('down')
    expect(FARM_FIRST_PLOT_ROW).toBe(3)
    expect(farmWalkable(layout, FARM_SPAWN)).toBe(true)
  })

  it('农舍、出货箱、所有木牌、土垄（作物与果树）、菜园土垄不可通行；走道行与空地可通行', () => {
    expect(blocked.has('0,0')).toBe(true)
    expect(blocked.has('2,0')).toBe(true)
    expect(blocked.has('0,3')).toBe(true)
    expect(blocked.has('1,3')).toBe(true)
    expect(blocked.has('2,3')).toBe(true)
    expect(blocked.has('0,5')).toBe(true)
    expect(blocked.has('1,5')).toBe(true)
    expect(blocked.has('0,7')).toBe(true)
    expect(blocked.has('1,7')).toBe(true)
    expect(blocked.has('3,7')).toBe(true)
    expect(blocked.has('0,1')).toBe(true)
    expect(blocked.has('1,1')).toBe(true)
    expect(blocked.has('3,1')).toBe(true)
    for (const cell of [{ x: 0, y: 2 }, { x: 1, y: 4 }, { x: 5, y: 4 }, { x: 2, y: 5 }, { x: 1, y: 6 }, { x: 1, y: 0 }, { x: 4, y: 1 }]) {
      expect(farmWalkable(layout, cell), at(cell)).toBe(true)
    }
  })

  it('越界与地界边缘：负数、等于宽高、非整数一律不可通行；最后一行最后一列仍可通行', () => {
    expect(farmWalkable(layout, { x: -1, y: 2 })).toBe(false)
    expect(farmWalkable(layout, { x: 0, y: -1 })).toBe(false)
    expect(farmWalkable(layout, { x: layout.width, y: 2 })).toBe(false)
    expect(farmWalkable(layout, { x: 0, y: layout.height })).toBe(false)
    expect(farmWalkable(layout, { x: 1.5, y: 2 })).toBe(false)
    expect(farmWalkable(layout, { x: 1, y: 2.5 })).toBe(false)
    expect(farmWalkable(layout, { x: layout.width - 1, y: layout.height - 1 })).toBe(true)
    // 空田：没有任何作物与果树时整条空田土垄不可通行
    const empty = layoutOf(farmOf([], []), [])
    expect(farmWalkable(empty, { x: 2, y: 3 })).toBe(false)
    expect(farmWalkable(empty, { x: 6, y: 3 })).toBe(true)
  })

  it('逐格移动：目标格可通行则移动一格，否则原地不动（不点击寻路）', () => {
    expect(farmStep(layout, { x: 1, y: 2 }, 'right')).toEqual({ x: 2, y: 2 })
    expect(farmStep(layout, { x: 1, y: 2 }, 'left')).toEqual({ x: 0, y: 2 })
    // 上方是菜园土垄、下方是 r-1 的作物：都不动
    expect(farmStep(layout, { x: 1, y: 2 }, 'up')).toEqual({ x: 1, y: 2 })
    expect(farmStep(layout, { x: 1, y: 2 }, 'down')).toEqual({ x: 1, y: 2 })
    // 从 r-1 走道 (2,4) 往下到 (2,5)（r-2 垄行上木牌与果树之外的空地）可走，再往下 (2,6) 走道可走
    expect(farmStep(layout, { x: 2, y: 4 }, 'down')).toEqual({ x: 2, y: 5 })
    expect(farmStep(layout, { x: 2, y: 5 }, 'down')).toEqual({ x: 2, y: 6 })
    // 从 (1,4) 往下是果树：不动
    expect(farmStep(layout, { x: 1, y: 4 }, 'down')).toEqual({ x: 1, y: 4 })
    // 走到右边界外：不动
    expect(farmStep(layout, { x: layout.width - 1, y: 2 }, 'right')).toEqual({ x: layout.width - 1, y: 2 })
  })

  it('方向键与 WASD（大小写）到朝向的映射；其它键不是方向', () => {
    expect(farmFacingForKey('ArrowDown')).toBe('down')
    expect(farmFacingForKey('s')).toBe('down')
    expect(farmFacingForKey('S')).toBe('down')
    expect(farmFacingForKey('ArrowUp')).toBe('up')
    expect(farmFacingForKey('w')).toBe('up')
    expect(farmFacingForKey('W')).toBe('up')
    expect(farmFacingForKey('ArrowLeft')).toBe('left')
    expect(farmFacingForKey('a')).toBe('left')
    expect(farmFacingForKey('A')).toBe('left')
    expect(farmFacingForKey('ArrowRight')).toBe('right')
    expect(farmFacingForKey('d')).toBe('right')
    expect(farmFacingForKey('D')).toBe('right')
    expect(farmFacingForKey('KeyW')).toBe('up')
    expect(farmFacingForKey('KeyA')).toBe('left')
    expect(farmFacingForKey('KeyS')).toBe('down')
    expect(farmFacingForKey('KeyD')).toBe('right')
    for (const key of ['Enter', 'Escape', ' ', 'x', 'arrowdown', '']) expect(farmFacingForKey(key)).toBeNull()
  })
})

describe('作物对位与相邻交互候选（farm-map-harvest-avatar-walk）', () => {
  const farm = farmOf(
    [plot('r-1', [crop('t-a'), crop('t-b', 'active'), crop('t-c', 'done', NOW - HOUR)]), plot('r-2', [crop('t-d', 'done', NOW - 4 * DAY)]), plot('r-3', [crop('t-e'), crop('t-f')])],
    [crop('g-0', 'done', NOW - 2 * HOUR), crop('g-1', 'done', NOW - HOUR), crop('g-2')]
  )
  const order = ['r-1', 'r-2', 'r-3']
  const layout = layoutOf(farm, order)
  const plots = orderedFarmPlots({ rooms: [] }, farm, order)
  const harvested = new Set(['t-c'])

  it('farmCropEntries：菜园先、再按 farmLayout.plots 同序各垄，第 i 垄第 j 格是第 i 群第 j 株', () => {
    const entries = farmCropEntries(layout, plots, farm)
    expect(entries.map((entry) => `${entry.crop.id}@${at(entry.cell)}/${entry.roomId}`)).toEqual([
      'g-0@0,1/null',
      'g-1@1,1/null',
      'g-2@2,1/null',
      't-a@1,3/r-1',
      't-b@2,3/r-1',
      't-c@3,3/r-1',
      't-d@1,5/r-2',
      't-e@1,7/r-3',
      't-f@2,7/r-3'
    ])
  })

  it('相邻可收获的成熟作物给出收获候选；active、本机已标记与自动入箱的相邻作物不算', () => {
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 1, y: 4 }))).toEqual(['t-a@1,3'])
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 2, y: 4 }))).toEqual([])
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 3, y: 4 }))).toEqual([])
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 1, y: 6 }))).toEqual(['t-e@1,7'])
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 2, y: 6 }))).toEqual(['t-f@2,7'])
    // 清除标记后 t-c 恢复可收获
    expect(ids(farmAdjacentInteractables(layout, plots, farm, new Set(), NOW, { x: 3, y: 4 }))).toEqual(['t-c@3,3'])
  })

  it('相邻出货箱给出出货箱候选（左右上下四个方向）', () => {
    // (1,0)：右邻出货箱、下方是菜园里成熟的 g-1 → 按 y 升序 bin 在前
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 1, y: 0 }))).toEqual(['bin@2,0', 'g-1@1,1'])
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 3, y: 0 }))).toEqual(['bin@2,0'])
    // (2,1) 在菜园行：上方是出货箱、左邻是成熟的 g-1 → 按 y 升序 bin 在前
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 2, y: 1 }))).toEqual(['bin@2,0', 'g-1@1,1'])
    // (2,2) 走道：上方 (2,1) 是成熟的 g-2 → 只有收获候选，没有出货箱
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 2, y: 2 }))).toEqual(['g-2@2,1'])
    // 农舍相邻不算出货箱：只邻农舍 (0,0) 的 (1,0) 之外，(0,1) 也不邻出货箱
    expect(ids(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 0, y: 1 }))).not.toContain('bin@2,0')
  })

  it('多个候选按 y 升序、x 升序排列', () => {
    // (1,1) 在菜园里：左 (0,1) g-0、右 (2,1) g-2 都成熟 → 按 x 升序
    expect(ids(farmAdjacentInteractables(layout, plots, farm, new Set(), NOW, { x: 1, y: 1 }))).toEqual(['g-0@0,1', 'g-2@2,1'])
    // (1,2)：上 (1,1) g-1、下 (1,3) t-a → 按 y 升序
    expect(ids(farmAdjacentInteractables(layout, plots, farm, new Set(), NOW, { x: 1, y: 2 }))).toEqual(['g-1@1,1', 't-a@1,3'])
    // 四邻都没有可交互对象：空数组
    expect(farmAdjacentInteractables(layout, plots, farm, harvested, NOW, { x: 5, y: 6 })).toEqual([])
  })
})

describe('纯逻辑约束', () => {
  it('farm-harvest.ts 的非注释行没有中文字面量（文案留给 I18n）', async () => {
    const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
    const source = new TextDecoder().decode(fs.readFileSync(new URL('farm-harvest.ts', import.meta.url)))
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\/\/.*$/gm, '')
    expect(/[\u4e00-\u9fff]+/.exec(code)?.[0] ?? null).toBeNull()
  })

  it('不读 Date.now / Math.random，不依赖 node、Electron 或 DOM，不读任务正文字段', async () => {
    const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
    const source = new TextDecoder().decode(fs.readFileSync(new URL('farm-harvest.ts', import.meta.url)))
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
    expect(code).not.toMatch(/Date\.now/)
    expect(code).not.toMatch(/Math\.random/)
    expect(code).not.toMatch(/from\s+['"](node|electron|path|fs)/)
    expect(code).not.toMatch(/\b(document|window|localStorage|fetch|XMLHttpRequest|require)\b/)
    for (const field of ['title', 'goal', 'progress', 'result', 'summary', 'objective', 'note', 'error']) {
      expect(code, field).not.toMatch(new RegExp(`\\b${field}\\b`))
    }
    // 只从 farm-crops / farm-map / 场景规格的码点比较导入
    expect(code.match(/^import .*$/gm)).toEqual([
      "import { codepointCompare } from '../../main/scene/spec'",
      "import { CROP_SPECIES, type CropSpecies, type FarmCrop, type FarmCrops, type FarmPlot } from './farm-crops'",
      "import { type Cell, type FarmLayout } from './farm-map'"
    ])
  })
})
