// 昼夜与四季纯逻辑测试（electron-office-daylight t2）：24 小时 × 12 月档位与季节穷举、越界按模、
// 季节瓦片映射、叠加与预混合取色，以及装饰树 / 路灯的确定性位次（真实小镇夹具上锁定具体坐标，灯格跳树格）。
import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas, tileImage } from '../../main/scene/atlas'
import { CELL_OPEN_FLOOR, CELL_CORRIDOR, cellKind, type FloorLayout } from '../../main/scene/layout'
import { buildScene } from '../../main/scene/scene'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import type { Rgba } from './blit'
import {
  DAYLIGHT_COLORS,
  DAYLIGHT_COLOR_KEYS,
  DAY_PHASES,
  DUSK_ALPHA,
  daylightOverlay,
  hexToRgba,
  isTownMeadow,
  isTownTreeCell,
  LAMP_GLOW_CENTER_ALPHA,
  LAMP_GLOW_RING_ALPHA,
  lampGlow,
  mixPalette,
  mixRgba,
  NIGHT_ALPHA,
  phaseAtHour,
  SEASONS,
  seasonAtMonth,
  seasonGroundTile,
  seasonTreeTile,
  TOWN_LAMP_COLUMN_STRIDE,
  townLampCells,
  townTreeCells
} from './daylight'
import { townAlertCell } from './town'

const { atlas, spec } = await loadTownFixture()

/** 与 draw-town.test.ts 同款：经非字面量的动态 import 读仓库根的真实图集与场景规格（渲染层 tsconfig 不带 node 类型）。 */
async function loadTownFixture(): Promise<{ atlas: Atlas; spec: SceneSpec }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return {
    atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))),
    spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json'))
  }
}

/**
 * 两个街区（A 三栋、B 四栋，都是双人房）的首帧布局：37×17，一条主路行 y=8，广场在左下。
 * 房间成员写 Bot 的会话 id（带 bot- 前缀）：对不上任何房间成员的 Bot 会被算作广场开放工位，广场随之变高。
 */
function fixtureLayout(): FloorLayout {
  const members = ['a1a', 'a1b', 'a2a', 'a2b', 'a3a', 'a3b', 'b1a', 'b1b', 'b2a', 'b2b', 'b3a', 'b3b', 'b4a', 'b4b']
  const rooms = [
    { id: 'room-a1', members: ['bot-a1a', 'bot-a1b'] },
    { id: 'room-a2', members: ['bot-a2a', 'bot-a2b'] },
    { id: 'room-a3', members: ['bot-a3a', 'bot-a3b'] },
    { id: 'room-b1', members: ['bot-b1a', 'bot-b1b'] },
    { id: 'room-b2', members: ['bot-b2a', 'bot-b2b'] },
    { id: 'room-b3', members: ['bot-b3a', 'bot-b3b'] },
    { id: 'room-b4', members: ['bot-b4a', 'bot-b4b'] }
  ]
  const state = {
    mainBotIds: [] as string[],
    sections: [{ id: 'sec-a', name: '研发' }, { id: 'sec-b', name: '运营' }],
    rooms: rooms.map((room) => ({ ...room, sectionId: room.id.startsWith('room-a') ? 'sec-a' : 'sec-b', sessionId: room.id })),
    bots: members.map((member) => ({ id: `bot-${member}`, name: `Bot ${member}`, sectionId: null, sessionId: `bot-${member}`, role: '工程师' })),
    agents: []
  }
  return buildScene(spec, atlas, state, null, null, 0).layouts.values().next().value as FloorLayout
}

const key = (x: number, y: number): string => `${x},${y}`
const inRoom = (layout: FloorLayout, x: number, y: number): boolean =>
  layout.rooms.some((room) => x >= room.x && x < room.x + room.width && y >= room.y && y < room.y + room.height)

describe('daylight > 时段与季节', () => {
  it('24 小时 × 12 个月穷举：6–17 白天、18–20 傍晚、21–5 夜晚；3–5 春、6–8 夏、9–11 秋、12–2 冬', () => {
    for (let hour = 0; hour < 24; hour++) {
      const expectedPhase = hour >= 6 && hour <= 17 ? 'day' : hour >= 18 && hour <= 20 ? 'dusk' : 'night'
      expect(phaseAtHour(hour), `hour ${hour}`).toBe(expectedPhase)
    }
    for (let month = 1; month <= 12; month++) {
      const expectedSeason = month >= 3 && month <= 5 ? 'spring' : month >= 6 && month <= 8 ? 'summer' : month >= 9 && month <= 11 ? 'autumn' : 'winter'
      expect(seasonAtMonth(month), `month ${month}`).toBe(expectedSeason)
    }
    expect(DAY_PHASES).toEqual(['day', 'dusk', 'night'])
    expect(SEASONS).toEqual(['spring', 'summer', 'autumn', 'winter'])
  })

  it('边界：小时 5 / 6 / 17 / 18 / 20 / 21，月份 2 / 3 / 5 / 6 / 8 / 9 / 11 / 12', () => {
    expect([5, 6, 17, 18, 20, 21].map(phaseAtHour)).toEqual(['night', 'day', 'day', 'dusk', 'dusk', 'night'])
    expect([2, 3, 5, 6, 8, 9, 11, 12].map(seasonAtMonth)).toEqual(['winter', 'spring', 'spring', 'summer', 'summer', 'autumn', 'autumn', 'winter'])
  })

  it('越界与负数按模归一；非整数截断；NaN 与无穷报错', () => {
    expect([24, 30, 47, -1, -6, -18].map(phaseAtHour)).toEqual(['night', 'day', 'night', 'night', 'dusk', 'day'])
    expect([13, 0, -1, 14, 15].map(seasonAtMonth)).toEqual(['winter', 'winter', 'autumn', 'winter', 'spring'])
    expect(phaseAtHour(6.9)).toBe('day')
    expect(phaseAtHour(18.5)).toBe('dusk')
    expect(seasonAtMonth(5.9)).toBe('spring')
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(() => phaseAtHour(bad)).toThrow(RangeError)
      expect(() => seasonAtMonth(bad)).toThrow(RangeError)
    }
  })
})

describe('daylight > 季节瓦片', () => {
  it('春 / 夏沿用杂草哈希（0 → weeds-a、1 → weeds-b，其余当季草地）；秋 / 冬全用当季草地；哈希按模 7 归一', () => {
    for (const season of ['spring', 'summer'] as const) {
      expect(seasonGroundTile(season, 0)).toBe('town-grass-weeds-a')
      expect(seasonGroundTile(season, 1)).toBe('town-grass-weeds-b')
      for (let hash = 2; hash < 7; hash++) expect(seasonGroundTile(season, hash)).toBe(`town-grass-${season}`)
      expect(seasonGroundTile(season, 7)).toBe('town-grass-weeds-a')
      expect(seasonGroundTile(season, 8)).toBe('town-grass-weeds-b')
      expect(seasonGroundTile(season, -1)).toBe(`town-grass-${season}`)
    }
    for (const season of ['autumn', 'winter'] as const) {
      for (let hash = -2; hash < 9; hash++) expect(seasonGroundTile(season, hash)).toBe(`town-grass-${season}`)
    }
  })

  it('季节树用 town-tree-b-<season>，四季瓦片都在图集里', () => {
    for (const season of SEASONS) {
      expect(seasonTreeTile(season)).toBe(`town-tree-b-${season}`)
      expect(tileImage(atlas, seasonTreeTile(season)), season).not.toBeNull()
      expect(tileImage(atlas, `town-grass-${season}`), season).not.toBeNull()
    }
  })
})

describe('daylight > 叠加与预混合', () => {
  it('内嵌三色：恰为 dusk / night / lamp，小写 #rrggbb 且互不重复', () => {
    expect(Object.keys(DAYLIGHT_COLORS)).toEqual([...DAYLIGHT_COLOR_KEYS])
    const values = Object.values(DAYLIGHT_COLORS)
    for (const value of values) expect(value).toMatch(/^#[0-9a-f]{6}$/)
    expect(new Set(values).size).toBe(3)
  })

  it('hexToRgba：井号六位十六进制 → RGBA；其它写法报错', () => {
    expect(hexToRgba('#4a4e73')).toEqual({ r: 74, g: 78, b: 115, a: 255 })
    expect(hexToRgba('#f2c66d')).toEqual({ r: 242, g: 198, b: 109, a: 255 })
    for (const bad of ['#4A4E', '4a4e73', '#zzzzzz', '']) expect(() => hexToRgba(bad)).toThrow(RangeError)
  })

  it('白天不叠加；傍晚用 dusk 色、夜晚用 night 色，透明度固定且都在 design 给的约值附近', () => {
    expect(daylightOverlay('day')).toBeNull()
    const dusk = daylightOverlay('dusk')
    const night = daylightOverlay('night')
    expect(dusk).toEqual({ color: hexToRgba(DAYLIGHT_COLORS.dusk), alpha: DUSK_ALPHA })
    expect(night).toEqual({ color: hexToRgba(DAYLIGHT_COLORS.night), alpha: NIGHT_ALPHA })
    expect(DUSK_ALPHA).toBeGreaterThan(0.25)
    expect(DUSK_ALPHA).toBeLessThan(0.3)
    expect(NIGHT_ALPHA).toBeGreaterThan(0.5)
    expect(NIGHT_ALPHA).toBeLessThan(0.55)
    expect(NIGHT_ALPHA).toBeGreaterThan(DUSK_ALPHA)
  })

  it('mixRgba 按 (1 − alpha) 与 alpha 线性混合后取整、透明项保持透明、alpha 夹到 0–1', () => {
    const base: Rgba = { r: 116, g: 178, b: 62, a: 255 }
    const tint: Rgba = { r: 74, g: 78, b: 115, a: 255 }
    expect(mixRgba(base, tint, DUSK_ALPHA)).toEqual({ r: 104, g: 150, b: 77, a: 255 })
    expect(mixRgba(base, tint, 0)).toEqual(base)
    expect(mixRgba(base, tint, 1)).toEqual({ r: 74, g: 78, b: 115, a: 255 })
    expect(mixRgba(base, tint, 5)).toEqual(mixRgba(base, tint, 1))
    expect(mixRgba(base, tint, -1)).toEqual(base)
    expect(mixRgba({ r: 1, g: 2, b: 3, a: 0 }, tint, NIGHT_ALPHA)).toEqual({ r: 1, g: 2, b: 3, a: 0 })
  })

  it('mixPalette 逐项预混合、长度不变、透明槽位原样保留', () => {
    const palette: Rgba[] = [
      { r: 0, g: 0, b: 0, a: 0 },
      { r: 230, g: 225, b: 214, a: 255 },
      { r: 38, g: 38, b: 46, a: 128 }
    ]
    const tint = hexToRgba(DAYLIGHT_COLORS.night)
    const mixed = mixPalette(palette, tint, NIGHT_ALPHA)
    expect(mixed).toHaveLength(palette.length)
    expect(mixed[0]).toEqual(palette[0])
    expect(mixed[1]).toEqual(mixRgba(palette[1] as Rgba, tint, NIGHT_ALPHA))
    expect(mixed[2]).toEqual(mixRgba(palette[2] as Rgba, tint, NIGHT_ALPHA))
    expect(mixed[2]?.a).toBe(128)
  })

  it('lampGlow：白天不亮；傍晚 / 夜晚用 daylight.lamp，本格比四周一圈更亮', () => {
    const lamp = hexToRgba(DAYLIGHT_COLORS.lamp)
    expect(lampGlow('day', lamp)).toBeNull()
    for (const phase of ['dusk', 'night'] as const) {
      expect(lampGlow(phase, lamp)).toEqual({ color: lamp, centerAlpha: LAMP_GLOW_CENTER_ALPHA, ringAlpha: LAMP_GLOW_RING_ALPHA })
    }
    expect(LAMP_GLOW_CENTER_ALPHA).toBeGreaterThan(LAMP_GLOW_RING_ALPHA)
    expect(LAMP_GLOW_RING_ALPHA).toBeGreaterThan(0)
  })
})

describe('daylight > 装饰树与路灯的确定性位次', () => {
  const layout = fixtureLayout()
  const alerts = new Set(layout.rooms.map((room) => key(townAlertCell(room).x, townAlertCell(room).y)))
  const trees = townTreeCells(layout)
  const lamps = townLampCells(layout)
  const treeKeys = new Set(trees.map((at) => key(at.x, at.y)))

  it('夹具布局 37×17、一条主路行（y=8，x 5–36）、七个「!」格', () => {
    expect([layout.width, layout.height]).toEqual([37, 17])
    expect(layout.corridorRows).toEqual([{ xFrom: 5, xTo: 36, y: 8 }])
    expect(alerts).toEqual(new Set(['9,-1', '9,8', '17,-1', '25,-1', '25,8', '33,-1', '33,8']))
  })

  it('装饰树锁定在 10 格（哈希 (x*13+y*29)%17 命中的镇外草地，避开「!」格），两次调用与顺序都确定', () => {
    expect(trees.map((at) => key(at.x, at.y))).toEqual(['0,0', '3,1', '29,4', '21,7', '13,10', '16,11', '2,12', '19,12', '5,13', '14,16'])
    expect(townTreeCells(layout)).toEqual(trees)
    // 按 y 再 x 升序
    const ordered = [...trees].sort((a, b) => a.y - b.y || a.x - b.x)
    expect(ordered).toEqual(trees)
  })

  it('每棵树都在镇外草地上：不可走、不在建筑包围盒、不是道路 / 广场、不在「!」格；与独立重算逐格一致', () => {
    for (const at of trees) {
      expect(cellKind(layout, at.x, at.y), key(at.x, at.y)).toBe(0)
      expect(inRoom(layout, at.x, at.y), key(at.x, at.y)).toBe(false)
      expect(alerts.has(key(at.x, at.y)), key(at.x, at.y)).toBe(false)
      expect((at.x * 13 + at.y * 29) % 17, key(at.x, at.y)).toBe(0)
    }
    // 与实现无关的独立重算：全部格里满足「镇外草地 ∧ 非「!」格 ∧ 哈希为 0」的集合
    const recomputed: string[] = []
    for (let y = 0; y < layout.height; y++) {
      for (let x = 0; x < layout.width; x++) {
        if (cellKind(layout, x, y) === 0 && !alerts.has(key(x, y)) && (x * 13 + y * 29) % 17 === 0) recomputed.push(key(x, y))
      }
    }
    expect(recomputed).toEqual(trees.map((at) => key(at.x, at.y)))
    expect(recomputed.length).toBeGreaterThan(0)
    // 道路、广场与建筑格一律不是树
    expect(isTownTreeCell(layout, 9, 8)).toBe(false)
    expect(isTownTreeCell(layout, 2, 8)).toBe(false)
    expect(isTownTreeCell(layout, 8, 3)).toBe(false)
    expect(isTownMeadow(layout, 2, 8)).toBe(false)
    expect(isTownMeadow(layout, 8, 3)).toBe(false)
    expect(isTownMeadow(layout, -1, 0)).toBe(false)
  })

  it('路灯锁定在 7 格：主路两侧每 6 列一盏（先北侧 y=7 后南侧 y=9），(21,7) 是树格所以不立灯', () => {
    expect(lamps.map((at) => key(at.x, at.y))).toEqual(['5,7', '13,7', '29,7', '5,9', '13,9', '17,9', '29,9'])
    expect(townLampCells(layout)).toEqual(lamps)
    expect(treeKeys.has('21,7')).toBe(true)
    expect(lamps.some((at) => at.x === 21 && at.y === 7)).toBe(false)
  })

  it('每盏灯都紧邻主路、在镇外草地上、不在「!」格也不在树格；每 6 列段每侧至多一盏，且是该段第一块可用草地', () => {
    for (const at of lamps) {
      expect(Math.abs(at.y - 8), key(at.x, at.y)).toBe(1)
      expect(at.x >= 5 && at.x <= 36, key(at.x, at.y)).toBe(true)
      expect(isTownMeadow(layout, at.x, at.y), key(at.x, at.y)).toBe(true)
      expect(alerts.has(key(at.x, at.y)), key(at.x, at.y)).toBe(false)
      expect(treeKeys.has(key(at.x, at.y)), key(at.x, at.y)).toBe(false)
    }
    // 与实现无关的独立重算：每段 [x0, x0+5] 内取第一块「非建筑 / 非道路 / 非广场 / 非「!」/ 非树」的草地
    const recomputed: string[] = []
    for (const y of [7, 9]) {
      for (let x0 = 5; x0 <= 36; x0 += TOWN_LAMP_COLUMN_STRIDE) {
        for (let x = x0; x <= Math.min(36, x0 + TOWN_LAMP_COLUMN_STRIDE - 1); x++) {
          const usable = cellKind(layout, x, y) === 0 && !alerts.has(key(x, y)) && !treeKeys.has(key(x, y))
          if (usable) {
            recomputed.push(key(x, y))
            break
          }
        }
      }
    }
    expect(recomputed).toEqual(lamps.map((at) => key(at.x, at.y)))
    expect(new Set(recomputed).size).toBe(recomputed.length)
    // 段 [17, 22] 北侧：17–20 是 room-a3、21 是树、22 是 room-b1，整段没有可立灯的草地
    expect(recomputed.filter((k) => k.endsWith(',7') && Number(k.slice(0, k.indexOf(','))) >= 17 && Number(k.slice(0, k.indexOf(','))) <= 22)).toEqual([])
    // 树与灯不共格
    expect(lamps.filter((at) => treeKeys.has(key(at.x, at.y)))).toEqual([])
    // 广场与建筑格不是装饰用地
    expect(isTownMeadow(layout, 2, 8)).toBe(false)
    expect(cellKind(layout, 2, 8)).toBe(CELL_OPEN_FLOOR)
    expect(cellKind(layout, 10, 8)).toBe(CELL_CORRIDOR)
  })
})
