import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas } from '../../main/scene/atlas'
import { CELL_CORRIDOR, CELL_OPEN_FLOOR, type Cell, cellKind, type FloorLayout, openAreaSeat } from '../../main/scene/layout'
import { buildScene, type Scene } from '../../main/scene/scene'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import { bulletinBoardCells } from './bulletin-board'
import { calendarBoardCells } from './town-calendar'
import { townLampCells } from './daylight'
import { farmSignCell } from './farm-map'
import { SHELL_STRINGS } from './i18n'
import type { LedgerStorage } from './town-ledger'
import {
  CELEBRATED_STORAGE_PREFIX,
  TOWN_PROJECTS_SCHEMA,
  celebrationStorageKey,
  newlyUnlockedProjects,
  nextProject,
  parseTownProjects,
  projectBoardCell,
  projectBoardInteractables,
  projectProgress,
  readTownCelebrated,
  resolveProjectTiles,
  sanitizeTotalCompleted,
  unlockedProjects,
  writeTownCelebrated,
  type TownProject
} from './town-development'

const { atlas, spec, table, source } = await loadFixture()

/** 仓库根的真实图集、场景规格与项目表（测试在 node 里跑）：渲染层 tsconfig 不带 node 类型，经非字面量的动态 import 读文件。 */
async function loadFixture(): Promise<{ atlas: Atlas; spec: SceneSpec; table: unknown; source: string }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return {
    atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))),
    spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json')),
    table: JSON.parse(text('assets/pixel/town-projects.json')) as unknown,
    source: text('src/renderer/pixel/town-development.ts')
  }
}

interface Team {
  sections: { id: string; name?: string }[]
  rooms: { id: string; sectionId: string | null; members: string[]; name?: string }[]
  open?: string[]
  agents?: string[]
}
/** 手工团队快照：按场景管线建出首帧场景，取小镇布局（广场宽度随开放工位数变化）。 */
function layoutOfTeam(team: Team): FloorLayout {
  const bots: Record<string, unknown>[] = []
  for (const room of team.rooms) for (const memberId of room.members) bots.push({ id: memberId, name: `Bot ${memberId}`, sectionId: null, sessionId: memberId, role: '工程师' })
  for (const openId of team.open ?? []) bots.push({ id: openId, name: `Bot ${openId}`, sectionId: null, sessionId: openId, role: '工程师' })
  const state = {
    mainBotIds: [] as string[],
    sections: team.sections,
    rooms: team.rooms.map((room) => ({ id: room.id, name: room.name, members: room.members, sectionId: room.sectionId, sessionId: room.id })),
    bots,
    agents: (team.agents ?? []).map((id) => ({ id, name: `Agent ${id}` }))
  }
  const scene: Scene = buildScene(spec, atlas, state, null, null, 0)
  return scene.layouts.values().next().value as FloorLayout
}
const town = (openCount: number, roomCount = 1): Team => ({
  sections: [{ id: 'sec-a', name: '研发' }],
  rooms: Array.from({ length: roomCount }, (_, index) => ({ id: `room-${index}`, name: `房间 ${index}`, sectionId: 'sec-a', members: [`m-${index}`] })),
  open: Array.from({ length: openCount }, (_, index) => `open-${index}`),
  agents: []
})

const key = (cell: Cell): string => `${cell.x},${cell.y}`
const byKey = <T extends { x: number; y: number }>(tiles: readonly T[]): Record<string, T> => Object.fromEntries(tiles.map((tile) => [key(tile), tile]))
const projects = parseTownProjects(table)
const TOTALS = [0, 9, 10, 29, 30, 59, 60, 99, 100, 149, 150, 249, 250, 999]

function memoryStorage(initial: Record<string, string> = {}): LedgerStorage & { data: Map<string, string>; writes: number } {
  const store = {
    data: new Map(Object.entries(initial)),
    writes: 0,
    getItem(storageKey: string): string | null {
      return store.data.get(storageKey) ?? null
    },
    setItem(storageKey: string, value: string): void {
      store.writes += 1
      store.data.set(storageKey, value)
    }
  }
  return store
}

/** 手写最小布局替身：给定广场宽高、主路行与房间，其余格为空；用于冲突省略与缺布局分支。 */
function stubLayout(opts: { openArea?: { x: number; y: number; width: number; height: number }; road?: { xFrom: number; xTo: number; y: number }; rooms?: FloorLayout['rooms']; width?: number; height?: number; seats?: number }): FloorLayout {
  const width = opts.width ?? 24
  const height = opts.height ?? 12
  const cells = new Uint8Array(width * height)
  const openArea = opts.openArea
  if (openArea !== undefined) {
    for (let y = openArea.y; y < openArea.y + openArea.height; y += 1) for (let x = openArea.x; x < openArea.x + openArea.width; x += 1) cells[y * width + x] = CELL_OPEN_FLOOR
  }
  if (opts.road !== undefined) for (let x = opts.road.xFrom; x <= opts.road.xTo; x += 1) cells[opts.road.y * width + x] = CELL_CORRIDOR
  return {
    rules: { openWallThickness: 1, seatColumns: 4, seatColumnStride: 3, seatRowStride: 2 } as unknown as FloorLayout['rules'],
    floorId: 'stub',
    width,
    height,
    rooms: opts.rooms ?? [],
    corridorColumns: [],
    corridorRows: opts.road === undefined ? [] : [{ xFrom: opts.road.xFrom, xTo: opts.road.xTo, y: opts.road.y }],
    openArea: openArea ?? { x: 4, y: 2, width: 5, height: 4 },
    openSeatCount: opts.seats ?? 0,
    cells
  }
}

describe('parseTownProjects：严格解析项目表，任一违例整体为空', () => {
  it('真实 assets/pixel/town-projects.json 解析为基准六项，schema 与顺序门槛一致', () => {
    expect(projects.map((project) => project.id)).toEqual(['fountain', 'slabs', 'lamps', 'flowerbeds', 'signs', 'arch'])
    expect(projects.map((project) => project.threshold)).toEqual([10, 30, 60, 100, 150, 250])
    expect(projects.map((project) => project.placement)).toEqual(['plaza-bottom-center', 'main-road-row', 'lamp-cells', 'plaza-bottom-corners', 'building-sign-rows', 'main-road-entry'])
    expect(projects[5]?.tiles).toEqual(['town-arch-left', 'town-arch-right'])
    expect((table as { schema: string }).schema).toBe(TOWN_PROJECTS_SCHEMA)
  })

  it('非对象、schema 错、顶层多键或缺 projects、projects 为空或非数组都返回 []', () => {
    for (const bad of [null, undefined, 'x', 7, [], {}, { schema: TOWN_PROJECTS_SCHEMA }, { schema: 'other/v1', projects: projects }, { schema: TOWN_PROJECTS_SCHEMA, projects: [] }, { schema: TOWN_PROJECTS_SCHEMA, projects: 'x' }, { schema: TOWN_PROJECTS_SCHEMA, projects: projects, extra: 1 }]) {
      expect(parseTownProjects(bad), JSON.stringify(bad)).toEqual([])
    }
  })

  it('任一项缺键 / 多键、id 非 kebab-case、重复 id / nameKey / placement、门槛非正整数或不递增、非法 placement、tiles 为空或片数不符都返回 []', () => {
    const valid = (): Record<string, unknown>[] => [
      { id: 'a', nameKey: 'kA', placement: 'plaza-bottom-center', threshold: 10, tiles: ['town-fountain'] },
      { id: 'b', nameKey: 'kB', placement: 'main-road-row', threshold: 20, tiles: ['town-slab-straight'] },
      { id: 'c', nameKey: 'kC', placement: 'main-road-entry', threshold: 30, tiles: ['town-arch-left', 'town-arch-right'] }
    ]
    const wrap = (list: unknown[]): unknown => ({ schema: TOWN_PROJECTS_SCHEMA, projects: list })
    const mutate = (index: number, change: (item: Record<string, unknown>) => void): unknown => {
      const list = valid()
      change(list[index] as Record<string, unknown>)
      return wrap(list)
    }
    expect(parseTownProjects(wrap(valid()))).toHaveLength(3)
    for (const bad of [
      mutate(0, (item) => delete item['nameKey']),
      mutate(0, (item) => (item['extra'] = 1)),
      mutate(0, (item) => (item['id'] = 'Bad Id')),
      mutate(1, (item) => (item['id'] = 'a')),
      mutate(1, (item) => (item['nameKey'] = 'kA')),
      mutate(1, (item) => (item['placement'] = 'plaza-bottom-center')),
      mutate(1, (item) => (item['placement'] = 'nowhere')),
      mutate(1, (item) => (item['threshold'] = 0)),
      mutate(1, (item) => (item['threshold'] = 10)),
      mutate(1, (item) => (item['threshold'] = 20.5)),
      mutate(1, (item) => (item['threshold'] = '20')),
      mutate(0, (item) => (item['tiles'] = [])),
      mutate(0, (item) => (item['tiles'] = ['town-fountain', 'town-slab-straight'])),
      mutate(2, (item) => (item['tiles'] = ['town-arch-left'])),
      mutate(2, (item) => (item['tiles'] = ['town-arch-left', ''])),
      mutate(1, (item) => (item['nameKey'] = '  ')),
      wrap([{ ...valid()[0] }, 'not-an-object', valid()[2]]),
      wrap([valid()[0], valid()[1], { ...valid()[2], id: 'd', threshold: 20 }])
    ]) {
      expect(parseTownProjects(bad), JSON.stringify(bad)).toEqual([])
    }
  })
})

describe('解锁 / 下一个 / 进度：只按 threshold ≤ totalCompleted 推算，非有限或负数按 0、向下取整', () => {
  it('sanitizeTotalCompleted：负数 / NaN / Infinity / 非数字按 0，小数向下取整', () => {
    expect(sanitizeTotalCompleted(-5)).toBe(0)
    expect(sanitizeTotalCompleted(NaN)).toBe(0)
    expect(sanitizeTotalCompleted(Infinity)).toBe(0)
    expect(sanitizeTotalCompleted('12' as unknown)).toBe(0)
    expect(sanitizeTotalCompleted(null)).toBe(0)
    expect(sanitizeTotalCompleted(10.9)).toBe(10)
    expect(sanitizeTotalCompleted(250)).toBe(250)
  })

  it('各累计数下已解锁集合按表顺序、nextProject 为首个未达门槛、进度 current 夹在 0..threshold', () => {
    const expectedUnlocked: Record<number, string[]> = { 0: [], 9: [], 10: ['fountain'], 29: ['fountain'], 30: ['fountain', 'slabs'], 59: ['fountain', 'slabs'], 60: ['fountain', 'slabs', 'lamps'], 99: ['fountain', 'slabs', 'lamps'], 100: ['fountain', 'slabs', 'lamps', 'flowerbeds'], 149: ['fountain', 'slabs', 'lamps', 'flowerbeds'], 150: ['fountain', 'slabs', 'lamps', 'flowerbeds', 'signs'], 249: ['fountain', 'slabs', 'lamps', 'flowerbeds', 'signs'], 250: ['fountain', 'slabs', 'lamps', 'flowerbeds', 'signs', 'arch'], 999: ['fountain', 'slabs', 'lamps', 'flowerbeds', 'signs', 'arch'] }
    for (const total of TOTALS) {
      expect(unlockedProjects(projects, total).map((project) => project.id), String(total)).toEqual(expectedUnlocked[total])
      const next = nextProject(projects, total)
      const expectedNext = projects.find((project) => project.threshold > total)?.id ?? null
      expect(next?.id ?? null, String(total)).toBe(expectedNext)
      if (next !== null) {
        const progress = projectProgress(next, total)
        expect(progress.threshold).toBe(next.threshold)
        expect(progress.current).toBe(Math.min(Math.max(total, 0), next.threshold))
      }
    }
    expect(unlockedProjects(projects, -1)).toEqual([])
    expect(unlockedProjects(projects, NaN)).toEqual([])
    expect(unlockedProjects(projects, 9.99).map((project) => project.id)).toEqual([])
    expect(unlockedProjects(projects, 10.9).map((project) => project.id)).toEqual(['fountain'])
    expect(projectProgress(projects[0] as TownProject, 999)).toEqual({ current: 10, threshold: 10 })
    expect(projectProgress(projects[0] as TownProject, -3)).toEqual({ current: 0, threshold: 10 })
  })

  it('空项目表：已解锁为空、没有下一个项目', () => {
    expect(unlockedProjects([], 999)).toEqual([])
    expect(nextProject([], 999)).toBeNull()
  })
})

describe('resolveProjectTiles：按布局给出已解锁项目的瓦片，冲突 / 越界 / 缺布局省略，后者覆盖前者', () => {
  const layout = layoutOfTeam(town(0, 2))
  const area = layout.openArea
  const bottom = area.y + area.height - 1

  it('totalCompleted=0 或缺布局时没有任何项目瓦片', () => {
    expect(resolveProjectTiles(projects, layout, 0)).toEqual([])
    expect(resolveProjectTiles(projects, null, 250)).toEqual([])
    expect(resolveProjectTiles(projects, undefined, 250)).toEqual([])
    expect(resolveProjectTiles([], layout, 250)).toEqual([])
  })

  it('fountain 在广场底行中央；slabs 替换主路行全部道路格；lamps 在既有路灯格；flowerbeds 在广场底行两角；signs 在每栋建筑门列正上方屋顶行；arch 在主路行最西端两格并盖住石板', () => {
    const at10 = byKey(resolveProjectTiles(projects, layout, 10))
    const fountainCell = { x: area.x + Math.floor((area.width - 1) / 2), y: bottom }
    expect(at10[key(fountainCell)]).toMatchObject({ tile: 'town-fountain', projectId: 'fountain', placement: 'plaza-bottom-center' })
    expect(Object.values(at10)).toHaveLength(1)

    const at30 = byKey(resolveProjectTiles(projects, layout, 30))
    const road = layout.corridorRows[0] as { xFrom: number; xTo: number; y: number }
    for (let x = road.xFrom; x <= road.xTo; x += 1) {
      if (cellKind(layout, x, road.y) !== CELL_CORRIDOR) continue
      expect(at30[key({ x, y: road.y })], `slab at ${x}`).toMatchObject({ tile: 'town-slab-straight', projectId: 'slabs' })
    }
    expect(Object.values(at30).filter((tile) => tile.projectId === 'slabs').length).toBeGreaterThan(2)
    expect(at30[key(fountainCell)]).toMatchObject({ tile: 'town-fountain' })

    const at60 = byKey(resolveProjectTiles(projects, layout, 60))
    const lamps = townLampCells(layout)
    expect(lamps.length).toBeGreaterThan(0)
    for (const lamp of lamps) expect(at60[key(lamp)], `lamp at ${key(lamp)}`).toMatchObject({ tile: 'town-lamp-lit', projectId: 'lamps', placement: 'lamp-cells' })

    const at100 = byKey(resolveProjectTiles(projects, layout, 100))
    expect(at100[key({ x: area.x, y: bottom })]).toMatchObject({ tile: 'town-flowerbed', projectId: 'flowerbeds' })
    expect(at100[key({ x: area.x + area.width - 1, y: bottom })]).toMatchObject({ tile: 'town-flowerbed', projectId: 'flowerbeds' })

    const at150 = byKey(resolveProjectTiles(projects, layout, 150))
    expect(layout.rooms).toHaveLength(2)
    for (const room of layout.rooms) {
      const y = room.y + room.height - 3
      expect(at150[key({ x: room.door.x, y })], `sign at room ${room.roomId}`).toMatchObject({ tile: 'town-sign-gold', projectId: 'signs', placement: 'building-sign-rows' })
    }

    const at250 = resolveProjectTiles(projects, layout, 250)
    const at250ByKey = byKey(at250)
    expect(at250ByKey[key({ x: road.xFrom, y: road.y })]).toMatchObject({ tile: 'town-arch-left', projectId: 'arch', placement: 'main-road-entry' })
    expect(at250ByKey[key({ x: road.xFrom + 1, y: road.y })]).toMatchObject({ tile: 'town-arch-right', projectId: 'arch' })
    // 拱门叠在同格石板之上：同一格有两条记录，按表顺序石板在前、拱门在后（画时后者盖住前者，透明处露出石板）
    const sameCell = at250.filter((tile) => tile.y === road.y && tile.x === road.xFrom)
    expect(sameCell.map((tile) => tile.projectId)).toEqual(['slabs', 'arch'])
    // 表顺序：每个项目的记录连续出现，顺序与项目表一致
    const order = at250.map((tile) => tile.projectId).filter((id, index, all) => all[index - 1] !== id)
    expect(order).toEqual(['fountain', 'slabs', 'lamps', 'flowerbeds', 'signs', 'arch'])
    // 不与农场路牌重叠
    const sign = farmSignCell(layout)
    if (sign !== null) expect(at250ByKey[key(sign)]?.placement).not.toBe('main-road-entry')
  })

  it('冲突省略：窄广场上喷泉撞长椅不画、花坛两角仍画；主路行不足 3 个道路格不画拱门；拱门与农场路牌重叠不画', () => {
    // 宽 3：长椅在 x+1（两处去重），喷泉中央也是 x+1 → 省略；花坛在 x 与 x+2 → 画出
    const narrow = stubLayout({ openArea: { x: 4, y: 2, width: 3, height: 3 } })
    const narrowTiles = byKey(resolveProjectTiles(projects, narrow, 100))
    expect(narrowTiles[key({ x: 5, y: 4 })]).toBeUndefined()
    expect(narrowTiles[key({ x: 4, y: 4 })]).toMatchObject({ tile: 'town-flowerbed' })
    expect(narrowTiles[key({ x: 6, y: 4 })]).toMatchObject({ tile: 'town-flowerbed' })
    // 宽 1：喷泉先占底行唯一格，花坛两角都撞上喷泉 → 只剩喷泉一条
    const one = stubLayout({ openArea: { x: 4, y: 2, width: 1, height: 2 } })
    expect(resolveProjectTiles(projects, one, 100)).toEqual([{ x: 4, y: 3, tile: 'town-fountain', projectId: 'fountain', placement: 'plaza-bottom-center' }])
    // 主路行只有 2 个道路格 → 拱门省略，石板仍铺
    const shortRoad = stubLayout({ road: { xFrom: 2, xTo: 3, y: 8 } })
    const shortTiles = resolveProjectTiles(projects, shortRoad, 250)
    expect(shortTiles.some((tile) => tile.projectId === 'arch')).toBe(false)
    expect(shortTiles.filter((tile) => tile.projectId === 'slabs')).toHaveLength(2)
    // 3 格主路行、最东格是农场路牌：拱门在最西两格，不与路牌重叠
    const road3 = stubLayout({ road: { xFrom: 2, xTo: 4, y: 8 } })
    expect(farmSignCell(road3)).toEqual({ x: 4, y: 8 })
    const road3Tiles = byKey(resolveProjectTiles(projects, road3, 250))
    expect(road3Tiles[key({ x: 2, y: 8 })]).toMatchObject({ tile: 'town-arch-left' })
    expect(road3Tiles[key({ x: 3, y: 8 })]).toMatchObject({ tile: 'town-arch-right' })
    // 主路行越界部分不计
    const clipped = stubLayout({ road: { xFrom: 20, xTo: 30, y: 8 }, width: 24 })
    expect(resolveProjectTiles(projects, clipped, 30).every((tile) => tile.x < 24)).toBe(true)
    // 开放工位（座位公式 x = area.x + 厚度 + 1、y = area.y + 厚度 + 1）恰好落在广场底行中央 → 喷泉省略，花坛两角仍画
    const seated = stubLayout({ openArea: { x: 2, y: 1, width: 5, height: 3 }, seats: 1 })
    expect(openAreaSeat(seated, 0)).toEqual({ x: 4, y: 3 })
    const seatedTiles = byKey(resolveProjectTiles(projects, seated, 100))
    expect(seatedTiles[key({ x: 4, y: 3 })]).toBeUndefined()
    expect(seatedTiles[key({ x: 2, y: 3 })]).toMatchObject({ tile: 'town-flowerbed' })
    expect(seatedTiles[key({ x: 6, y: 3 })]).toMatchObject({ tile: 'town-flowerbed' })
  })

  it('每条记录都带 projectId / placement / tile，且 tile 来自项目表', () => {
    for (const tile of resolveProjectTiles(projects, layout, 999)) {
      const project = projects.find((item) => item.id === tile.projectId) as TownProject
      expect(project.tiles).toContain(tile.tile)
      expect(tile.placement).toBe(project.placement)
    }
  })
})

describe('社区告示：广场顶行最左格，与公告栏 / 日历牌重叠或缺开放区时不生成；化身交互物与之同格', () => {
  it('真实布局：在 (openArea.x, openArea.y)，不与公告栏两格或日历牌重叠', () => {
    const layout = layoutOfTeam(town(0))
    const cell = projectBoardCell(layout)
    expect(cell).toEqual({ x: layout.openArea.x, y: layout.openArea.y })
    const taken = [...bulletinBoardCells(layout), ...calendarBoardCells(layout)].map(key)
    expect(taken).not.toContain(key(cell as Cell))
    expect(projectBoardInteractables(layout)).toEqual([{ id: 'project-board', cell, prompt: 'avatarProjects', action: { type: 'open-projects' } }])
  })

  it('宽 1 可生成；宽 2 / 宽 3 被公告栏或日历牌占住不生成；缺 openArea 为 null / 空', () => {
    expect(projectBoardCell(stubLayout({ openArea: { x: 4, y: 2, width: 1, height: 2 } }))).toEqual({ x: 4, y: 2 })
    expect(projectBoardCell(stubLayout({ openArea: { x: 4, y: 2, width: 2, height: 3 } }))).toBeNull()
    expect(projectBoardCell(stubLayout({ openArea: { x: 4, y: 2, width: 3, height: 3 } }))).toBeNull()
    expect(projectBoardCell(stubLayout({ openArea: { x: 4, y: 2, width: 5, height: 3 } }))).toEqual({ x: 4, y: 2 })
    expect(projectBoardCell(null)).toBeNull()
    expect(projectBoardCell(undefined)).toBeNull()
    expect(projectBoardCell({ openArea: undefined as unknown as FloorLayout['openArea'] })).toBeNull()
    expect(projectBoardInteractables(null)).toEqual([])
  })
})

describe('已庆祝存储：按主机隔离、只存 id、缺失 / 损坏 / 版本不符按空、写去重码点序且静默', () => {
  const HOST_A = 'a'.repeat(64)
  const HOST_B = 'b'.repeat(64)
  const KEY_A = `${CELEBRATED_STORAGE_PREFIX}${HOST_A}`

  it('键名 = 前缀 + hostId；A/B 互不可见', () => {
    expect(CELEBRATED_STORAGE_PREFIX).toBe('dsh.pixel.townCelebrated.')
    expect(celebrationStorageKey(HOST_A)).toBe(KEY_A)
    const storage = memoryStorage()
    expect(writeTownCelebrated(storage, HOST_A, ['slabs', 'fountain'])).toBe(true)
    expect(readTownCelebrated(storage, HOST_A)).toEqual(['fountain', 'slabs'])
    expect(readTownCelebrated(storage, HOST_B)).toEqual([])
    expect([...storage.data.keys()]).toEqual([KEY_A])
    expect(storage.data.get(KEY_A)).toBe('{"projects":["fountain","slabs"],"version":1}')
  })

  it('读：缺失、非字符串、JSON 损坏、版本不符、多余键、projects 非数组、含空串都为空且不抛错', () => {
    const raw = (text: string | null): LedgerStorage => ({ getItem: () => text, setItem: () => {} })
    for (const bad of [null, '', '{bad', '[]', '"x"', '{"projects":["a"],"version":2}', '{"projects":["a"],"version":1,"extra":1}', '{"version":1}', '{"projects":"a","version":1}', '{"projects":["a",""],"version":1}', '{"projects":["a",7],"version":1}']) {
      expect(readTownCelebrated(raw(bad), HOST_A), JSON.stringify(bad)).toEqual([])
    }
    expect(readTownCelebrated(raw('{"projects":["b","a","b"],"version":1}'), HOST_A)).toEqual(['a', 'b'])
    const throwing: LedgerStorage = { getItem: () => { throw new Error('denied') }, setItem: () => {} }
    expect(readTownCelebrated(throwing, HOST_A)).toEqual([])
  })

  it('写：去重码点升序、只写 version 与 projects；序列化不变不重写（返回 false、setItem 不调）；存储抛错返回 false 不抛；非法 hostId 读写皆空 / false', () => {
    const storage = memoryStorage()
    expect(writeTownCelebrated(storage, HOST_A, ['arch', 'fountain', 'arch', 'fountain'])).toBe(true)
    expect(storage.writes).toBe(1)
    expect(storage.data.get(KEY_A)).toBe('{"projects":["arch","fountain"],"version":1}')
    expect(writeTownCelebrated(storage, HOST_A, ['fountain', 'arch'])).toBe(false)
    expect(storage.writes).toBe(1)
    expect(writeTownCelebrated(storage, HOST_A, ['fountain', 'arch', ''])).toBe(false)
    expect(writeTownCelebrated(storage, HOST_A, ['fountain', 'lamps'])).toBe(true)
    expect(storage.writes).toBe(2)
    const throwing: LedgerStorage = { getItem: () => null, setItem: () => { throw new Error('QuotaExceeded') } }
    expect(writeTownCelebrated(throwing, HOST_A, ['fountain'])).toBe(false)
    for (const badHost of ['', 'has/slash', 'x'.repeat(3) + ':', null as unknown as string, undefined as unknown as string]) {
      expect(readTownCelebrated(storage, badHost)).toEqual([])
      expect(writeTownCelebrated(storage, badHost, ['fountain'])).toBe(false)
    }
    expect(storage.writes).toBe(2)
  })

  it('newlyUnlockedProjects：按表顺序返回未庆祝的已解锁项目；清除已庆祝键后同一累计数全部重新视为新解锁', () => {
    const storage = memoryStorage()
    expect(newlyUnlockedProjects(projects, 0, [])).toEqual([])
    expect(newlyUnlockedProjects(projects, 60, []).map((project) => project.id)).toEqual(['fountain', 'slabs', 'lamps'])
    expect(writeTownCelebrated(storage, HOST_A, newlyUnlockedProjects(projects, 60, readTownCelebrated(storage, HOST_A)).map((project) => project.id))).toBe(true)
    expect(newlyUnlockedProjects(projects, 60, readTownCelebrated(storage, HOST_A))).toEqual([])
    expect(newlyUnlockedProjects(projects, 100, readTownCelebrated(storage, HOST_A)).map((project) => project.id)).toEqual(['flowerbeds'])
    // 清除键：同一累计数重新返回全部已解锁，但解锁集合本身不变
    storage.data.delete(KEY_A)
    const again = newlyUnlockedProjects(projects, 100, readTownCelebrated(storage, HOST_A))
    expect(again.map((project) => project.id)).toEqual(['fountain', 'slabs', 'lamps', 'flowerbeds'])
    expect(unlockedProjects(projects, 100).map((project) => project.id)).toEqual(['fountain', 'slabs', 'lamps', 'flowerbeds'])
    // 已庆祝集合里不在表中的 id 被忽略
    expect(newlyUnlockedProjects(projects, 10, ['ghost', 'fountain'])).toEqual([])
  })
})

describe('项目名文案与源码边界', () => {
  it('六个 nameKey 在 SHELL_STRINGS 的 zh / en 都是非空字符串且 en 无 CJK', () => {
    const cjk = /[\u3400-\u9fff\uf900-\ufaff]/
    for (const project of projects) {
      const zh = (SHELL_STRINGS['zh'] as unknown as Record<string, string>)[project.nameKey]
      const en = (SHELL_STRINGS['en'] as unknown as Record<string, string>)[project.nameKey]
      expect(zh, project.nameKey).toBeTruthy()
      expect(en, project.nameKey).toBeTruthy()
      expect(en, project.nameKey).not.toMatch(cjk)
    }
    expect((SHELL_STRINGS['en'] as unknown as Record<string, string>)['avatarProjects']).not.toMatch(cjk)
  })

  it('源码不读宿主时钟 / 随机 / 网络 / 控制台 / 全局存储或 DOM，不出现中文', () => {
    for (const forbidden of ['Date.now', 'new Date(', 'Math.random', 'console', 'fetch', 'localStorage', 'window', 'document', 'require(']) expect(source, forbidden).not.toContain(forbidden)
    expect(source).not.toMatch(/[\u3400-\u9fff\uf900-\ufaff]/)
  })
})
