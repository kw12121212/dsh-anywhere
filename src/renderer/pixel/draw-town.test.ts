// 小镇全景绘制的纯逻辑测试（pixel-town-map t1）：往 PixelBuffer 里画小镇，按瓦片像素逐格比对。
// 覆盖地面（草地 / 道路 / 广场与杂草哈希）、建筑 3/4 俯视外观（屋顶、窗行、门立面，南北同向）与屋顶奇偶、
// 有人工作亮窗、等待处理「!」、广场工位家具、建筑包围盒内无室内家具与进度像素、全镇室外小人与状态图标、
// 跨街区首拍插值、减少动态效果、建筑高亮框与整数倍放大。
import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas, readImageIndices, tileImage } from '../../main/scene/atlas'
import { CELL_CORRIDOR, CELL_OPEN_FLOOR, cellKind, type Cell, type FloorLayout, openAreaSeat, type RoomBox } from '../../main/scene/layout'
import { buildScene, type Scene } from '../../main/scene/scene'
// 环境生物（electron-office-ambient-actors）：渲染层与场景逻辑共用同一组长椅 / 锚点纯函数，测试可跨层 import 做一致性核对
import { benchCells, type SceneAmbient } from '../../main/scene/ambient'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import type { PixelBuffer, Rgba } from './blit'
import { doneEffectFor } from './done-effect'
import { placeOpenAreaFurniture, placeRoomFurniture, TILE_PX, type AvatarDrawState } from './draw-floor'
import { avatarAppearance } from '../../main/scene/appearance'
import { drawFloor } from './draw-floor'
import { drawTown } from './draw-town'
import { bulletinBoardCells, bulletinBoardTiles } from './bulletin-board'
import { CALENDAR_BOARD_TILE, calendarBoardCells } from './town-calendar'
import { buildingIndexMap, townAlertCell, workingRoomIds } from './town'
import { farmSignCell } from './farm-map'
import { townBuildingTile, townRoofTile } from './draw-town'
import { parseTownProjects, projectBoardCell, resolveProjectTiles, type TownProject } from './town-development'
import { openAreaFriendshipDecorations } from './town-friendship'
import { MAILBOX_FLAG_TILE, MAILBOX_TILE, mailboxCell } from './town-daily-news'
import {
  DAYLIGHT_COLORS,
  type DayPhase,
  hexToRgba,
  LAMP_GLOW_CENTER_ALPHA,
  LAMP_GLOW_RING_ALPHA,
  type Season,
  townLampCells,
  townTreeCells
} from './daylight'

const { atlas, spec, projectsTable } = await loadTownFixture()
const palette = atlas.palette.map((p) => p.rgba)
/** 真实项目表（assets/pixel/town-projects.json）解析出的基准六项（pixel-town-development）。 */
const PROJECTS: readonly TownProject[] = parseTownProjects(projectsTable)
const BACKGROUND: Rgba = { r: 6, g: 7, b: 15, a: 255 }
/** 视口四周留白（物理像素）：世界格 (gx, gy) 落在缓冲 (PAD + gx×16, PAD + gy×16)，顶行「!」所在的第 −1 行也在缓冲内。 */
const PAD = 32

/**
 * 仓库根的真实图集与场景规格（测试在 node 里跑）。渲染层 tsconfig 不带 node 类型，也不 import main 侧的 testkit，
 * 所以经非字面量的动态 import 读文件：类型上只当它是「读出字节的函数」。
 */
async function loadTownFixture(): Promise<{ atlas: Atlas; spec: SceneSpec; projectsTable: unknown }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return {
    atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))),
    spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json')),
    projectsTable: JSON.parse(text('assets/pixel/town-projects.json')) as unknown
  }
}
interface Team {
  sections: { id: string; name?: string }[]
  rooms: { id: string; sectionId: string | null; members: string[]; name?: string }[]
  open?: string[]
  agents?: string[]
}

/** 手工团队快照：每个成员一名 Bot（带会话 id），按场景管线建出首帧场景。 */
function makeScene(team: Team, live: Record<string, unknown> | null = null): Scene {
  const bots: Record<string, unknown>[] = []
  for (const room of team.rooms) {
    for (const memberId of room.members) bots.push({ id: memberId, name: `Bot ${memberId}`, sectionId: null, sessionId: memberId, role: '工程师' })
  }
  for (const openId of team.open ?? []) bots.push({ id: openId, name: `Bot ${openId}`, sectionId: null, sessionId: openId, role: '工程师' })
  const state = {
    mainBotIds: [] as string[],
    sections: team.sections,
    rooms: team.rooms.map((room) => ({ id: room.id, name: room.name, members: room.members, sectionId: room.sectionId, sessionId: room.id })),
    bots,
    agents: (team.agents ?? []).map((id) => ({ id, name: `Agent ${id}` }))
  }
  return buildScene(spec, atlas, state, live, null, 0)
}

const layoutOf = (scene: Scene): FloorLayout => scene.layouts.values().next().value as FloorLayout
const byId = (scene: Scene, roomId: string): RoomBox => {
  const room = layoutOf(scene).rooms.find((box) => box.roomId === roomId)
  if (room === undefined) throw new Error(`布局里没有 ${roomId}`)
  return room
}
const view = (layout: { width: number; height: number }, scale = 1): DrawView => ({
  width: PAD * 2 + layout.width * TILE_PX * scale,
  height: PAD * 2 + layout.height * TILE_PX * scale,
  scrollX: -PAD,
  scrollY: -PAD,
  scale
})
type DrawView = Parameters<typeof drawTown>[0]['view']
const render = (scene: Scene, extra: Partial<Parameters<typeof drawTown>[0]> = {}, scale = 1): PixelBuffer =>
  drawTown({ scene, atlas, view: view(layoutOf(scene), scale), background: BACKGROUND, ...extra })

// —— 像素比对助手 ——

const pixelAt = (buffer: PixelBuffer, x: number, y: number): Rgba => {
  const o = (y * buffer.width + x) * 4
  return { r: buffer.data[o] as number, g: buffer.data[o + 1] as number, b: buffer.data[o + 2] as number, a: buffer.data[o + 3] as number }
}
const same = (a: Rgba, b: Rgba): boolean => a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a

/** 某瓦片在缓冲格 (gx, gy) 上不相符的像素数：只比对该瓦片的不透明像素（透明处露出下层，不参与比对）。 */
function mismatches(buffer: PixelBuffer, tileId: string, gx: number, gy: number, scale = 1, originX = PAD): number {
  const image = tileImage(atlas, tileId)
  if (image === null) throw new Error(`图集没有瓦片 ${tileId}`)
  const indices = readImageIndices(atlas, image)
  const cell = TILE_PX * scale
  let count = 0
  for (let ty = 0; ty < image.height; ty++) {
    for (let tx = 0; tx < image.width; tx++) {
      const want = palette[indices[ty * image.width + tx] as number] as Rgba
      if (want.a === 0) continue
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          const px = originX + gx * cell + tx * scale + dx
          const py = PAD + gy * cell + ty * scale + dy
          if (px < 0 || py < 0 || px >= buffer.width || py >= buffer.height || !same(pixelAt(buffer, px, py), want)) count++
        }
      }
    }
  }
  return count
}
const tileAt = (buffer: PixelBuffer, tileId: string, gx: number, gy: number, scale = 1, originX = PAD): void => {
  expect(mismatches(buffer, tileId, gx, gy, scale, originX), `${tileId} 应完整落在格 (${gx}, ${gy})`).toBe(0)
}

interface Rect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 两幅缓冲在矩形内不相符的像素数（矩形缺省为整幅）。 */
function diffCount(a: PixelBuffer, b: PixelBuffer, rect?: Rect): number {
  expect([a.width, a.height]).toEqual([b.width, b.height])
  const x0 = rect?.x ?? 0
  const y0 = rect?.y ?? 0
  const x1 = rect?.x !== undefined ? rect.x + rect.width : a.width
  const y1 = rect?.y !== undefined ? rect.y + rect.height : a.height
  let count = 0
  for (let y = Math.max(0, y0); y < Math.min(a.height, y1); y++) {
    for (let x = Math.max(0, x0); x < Math.min(a.width, x1); x++) {
      if (!same(pixelAt(a, x, y), pixelAt(b, x, y))) count++
    }
  }
  return count
}
/** 两幅缓冲里出现差异的格坐标（按 16 源像素对齐，scale 1）。 */
function diffCells(a: PixelBuffer, b: PixelBuffer): string[] {
  const out: string[] = []
  for (let gy = -1; gy * TILE_PX + PAD < a.height; gy++) {
    for (let gx = 0; gx * TILE_PX + PAD < a.width; gx++) {
      if (diffCount(a, b, { x: PAD + gx * TILE_PX, y: PAD + gy * TILE_PX, width: TILE_PX, height: TILE_PX }) > 0) out.push(`${gx},${gy}`)
    }
  }
  return out
}
function bytesEqual(a: PixelBuffer, b: PixelBuffer): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false
  for (let i = 0; i < a.data.length; i++) if (a.data[i] !== b.data[i]) return false
  return true
}
/** 小人帧（32×48）落在某格时的缓冲矩形，连同头顶上方 16 源像素的状态图标带。 */
const spriteZone = (cell: Cell): Rect => ({ x: PAD + cell.x * TILE_PX - 8, y: PAD + (cell.y + 1) * TILE_PX - 64, width: 32, height: 64 })

// —— 场景 ——

// 两个街区：A 三栋、B 四栋（都是双人房，包围盒 7×8）；没有开放工位 Bot 与 Agent 时全景里没有室外小人。
const TWO_BLOCKS: Team = {
  sections: [
    { id: 'sec-a', name: '研发' },
    { id: 'sec-b', name: '运营' }
  ],
  rooms: [
    { id: 'room-a1', sectionId: 'sec-a', members: ['bot-a1a', 'bot-a1b'], name: '后端组' },
    { id: 'room-a2', sectionId: 'sec-a', members: ['bot-a2a', 'bot-a2b'] },
    { id: 'room-a3', sectionId: 'sec-a', members: ['bot-a3a', 'bot-a3b'] },
    { id: 'room-b1', sectionId: 'sec-b', members: ['bot-b1a', 'bot-b1b'] },
    { id: 'room-b2', sectionId: 'sec-b', members: ['bot-b2a', 'bot-b2b'] },
    { id: 'room-b3', sectionId: 'sec-b', members: ['bot-b3a', 'bot-b3b'] },
    { id: 'room-b4', sectionId: 'sec-b', members: ['bot-b4a', 'bot-b4b'] }
  ]
}
/** 把某些 Bot 挪到指定格（floorId 一并改），其余不动；cell 传 null 表示该 Bot 不在画面上。 */
function relocate(scene: Scene, where: Record<string, { cell: Cell | null; floorId: string; moving?: boolean; target?: Cell | null }>): Scene {
  return { ...scene, bots: scene.bots.map((bot) => {
    const to = where[bot.botId]
    return to === undefined ? bot : { ...bot, cell: to.cell, floorId: to.floorId, moving: to.moving ?? false, targetCell: to.target ?? to.cell }
  }) }
}

// —— 环境生物（electron-office-ambient-actors）的测试助手 ——
/** 同一场景去掉画面内的环境生物（其余字段逐项不变）：用来核对被生物占格的地面 / 树 / 建筑规则。 */
const withoutCreatures = (scene: Scene): Scene => ({ ...scene, ambient: scene.ambient.map((creature) => ({ ...creature, cell: null })) })
/** 蝴蝶只在春 / 夏显示（daylight 缺省按春），其余物种常显。 */
const shownInSeason = (species: string, season: Season): boolean => species !== 'butterfly' || season === 'spring' || season === 'summer'
/** 该格上当季显示的环境生物（没有则 null）：生物画在地面与季节装饰之上，占了所在格。 */
const creatureShownAt = (scene: Scene, gx: number, gy: number, season: Season = 'spring'): SceneAmbient | null =>
  scene.ambient.find((creature) => creature.cell !== null && creature.cell.x === gx && creature.cell.y === gy && shownInSeason(creature.species, season)) ?? null
/** 把某些环境生物挪到指定格（cell 传 null 表示本拍不显示），其余不动。 */
function relocateCreatures(scene: Scene, where: Record<string, Cell | null>): Scene {
  return { ...scene, ambient: scene.ambient.map((creature) => (creature.id in where ? { ...creature, cell: where[creature.id] ?? null } : creature)) }
}

describe('draw-town > 地面与广场', () => {
  it('道路画 town-path、广场开放区画 town-plaza、其余格草地并按 (x*7+y*13) 哈希取杂草变体；第 −1 行留给「!」，是底色', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const buffer = render(scene)
    // 【适配理由：electron-office-ambient-actors 起广场与街道上画着环境生物，画在地面之上、占了所在格；
    //   被生物占据的格改用去掉生物的同一画面核对地面瓦片，地面规则与下面的断言原样保留】
    const bare = render(withoutCreatures(scene))
    const boxes = layout.rooms
    let roads = 0
    let plaza = 0
    let grass = 0
    let voidGrass = 0
    for (let gy = 0; gy < layout.height; gy++) {
      for (let gx = 0; gx < layout.width; gx++) {
        if (boxes.some((r) => gx >= r.x && gx < r.x + r.width && gy >= r.y && gy < r.y + r.height)) continue
        const kind = cellKind(layout, gx, gy)
        if (kind === CELL_CORRIDOR) {
          // 【适配理由：pixel-town-farm-map 起主路行最东格画着农场路牌（叠在 town-path 之上），这一格改核对路牌瓦片；地面规则不变】
          if (isFarmSignCell(layout, gx, gy)) {
            tileAt(buffer, 'town-farm-sign', gx, gy)
            roads++
            continue
          }
          if (creatureShownAt(scene, gx, gy) !== null) {
            tileAt(bare, 'town-path', gx, gy)
            roads++
            continue
          }
          tileAt(buffer, 'town-path', gx, gy)
          roads++
        } else if (kind === CELL_OPEN_FLOOR) {
          // 【适配理由：广场底行两处现在画着 town-bench（画在 town-plaza 之上），这两格改核对长椅瓦片】
          if (benchCells(layout).some((bench) => bench.x === gx && bench.y === gy)) {
            tileAt(buffer, 'town-bench', gx, gy)
            plaza++
            continue
          }
          // 【适配理由：广场开放区顶行居中两格现在画着公告栏空白板（不传 bulletinBoardPending 时的默认），这两格改核对公告栏瓦片】
          const bulletinTile = bulletinTileAt(layout, gx, gy)
          if (bulletinTile !== null) {
            tileAt(buffer, bulletinTile, gx, gy)
            plaza++
            continue
          }
          // 【适配理由：广场开放区顶行最右一格现在画着日历牌，这一格改核对日历牌瓦片】
          if (calendarTileAt(layout, gx, gy) !== null) {
            tileAt(buffer, CALENDAR_BOARD_TILE, gx, gy)
            plaza++
            continue
          }
          // 【适配理由：pixel-town-development 起广场开放区顶行最左一格画着静态的社区告示牌（单片 town-project-board，画在 town-plaza 之上），
          //   这一格改核对告示牌瓦片（只比对其不透明像素，透明处仍是 town-plaza）；地面规则不变】
          if (isProjectBoardCell(layout, gx, gy)) {
            tileAt(buffer, 'town-project-board', gx, gy)
            plaza++
            continue
          }
          // 【适配理由：pixel-town-daily-news 起广场开放区顶行倒数第二格常驻信箱（不传 mailboxUnread 时的默认 town-mailbox，画在 town-plaza 之上），
          //   这一格改核对信箱瓦片（只比对其不透明像素，透明处仍是 town-plaza）；地面规则不变】
          if (isMailboxCell(layout, gx, gy)) {
            tileAt(buffer, MAILBOX_TILE, gx, gy)
            plaza++
            continue
          }
          if (creatureShownAt(scene, gx, gy) !== null) {
            tileAt(bare, 'town-plaza', gx, gy)
            plaza++
            continue
          }
          tileAt(buffer, 'town-plaza', gx, gy)
          plaza++
        } else {
          if (creatureShownAt(scene, gx, gy) !== null) {
            const bareHash = (gx * 7 + gy * 13) % 7
            tileAt(bare, bareHash === 0 ? 'town-grass-weeds-a' : bareHash === 1 ? 'town-grass-weeds-b' : 'town-grass', gx, gy)
            grass++
            if (kind === 0) voidGrass++
            continue
          }
          // 与实现无关的独立重算：哈希 0 → 杂草 a，1 → 杂草 b，其余纯草地
          const hash = (gx * 7 + gy * 13) % 7
          tileAt(buffer, hash === 0 ? 'town-grass-weeds-a' : hash === 1 ? 'town-grass-weeds-b' : 'town-grass', gx, gy)
          grass++
          if (kind === 0) voidGrass++
        }
      }
    }
    expect(roads).toBeGreaterThan(0)
    expect(plaza).toBeGreaterThan(0)
    expect(grass).toBeGreaterThan(0)
    expect(voidGrass).toBeGreaterThan(0) // 包围盒之外的角落（小镇范围外的格）也铺草地
    // 同一座小镇至少出现两种杂草变体（哈希确实在选变体）
    const variants = new Set<string>()
    for (let gy = 0; gy < layout.height && variants.size < 2; gy++) {
      for (let gx = 0; gx < layout.width; gx++) {
        if (cellKind(layout, gx, gy) !== 0) continue
        const hash = (gx * 7 + gy * 13) % 7
        variants.add(mismatches(buffer, 'town-grass-weeds-a', gx, gy) === 0 ? 'a' : mismatches(buffer, 'town-grass-weeds-b', gx, gy) === 0 ? 'b' : 'grass')
      }
    }
    expect(variants.size).toBe(2)
    // 第 −1 行（建筑上方「!」的位置）不是草地：与底色一致
    const corner = pixelAt(buffer, PAD, PAD - TILE_PX)
    expect(same(corner, BACKGROUND)).toBe(true)
  })

  it('广场开放工位按既有摆放规则画工位桌与显示器，不被广场上的小人遮挡', () => {
    const scene = makeScene({ ...TWO_BLOCKS, open: ['bot-o1', 'bot-o2'], agents: ['agent-dsh'] })
    const items = placeOpenAreaFurniture(layoutOf(scene))
    expect(items.length).toBeGreaterThan(0)
    expect(items.some((item) => item.tiles.includes('desk'))).toBe(true)
    expect(items.some((item) => item.tiles.includes('monitor'))).toBe(true)
    const buffer = render(scene)
    for (const item of items) {
      for (const tileId of item.tiles) tileAt(buffer, tileId, item.x, item.y)
    }
  })
})

describe('draw-town > 建筑外观', () => {
  it('统一 3/4 俯视：屋顶在上、窗行在中（门列与门列 ±2）、门/墙立面在下；南北侧建筑同向，门列取 layout 门列；屋顶按编号奇偶取色', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const index = buildingIndexMap(layout, scene)
    const buffer = render(scene)
    const north = layout.rooms.find((r) => r.door.y === r.y + r.height - 1)
    const south = layout.rooms.find((r) => r.door.y === r.y)
    expect(north, '场景里有北侧建筑').toBeDefined()
    expect(south, '场景里有南侧建筑').toBeDefined()
    for (const room of layout.rooms) {
      const roof = (index.get(room.roomId) ?? 0) % 2 === 0 ? 'town-roof' : 'town-roof-alt'
      const facade = room.y + room.height - 1
      const windows = facade - 1
      for (let gy = room.y; gy <= facade; gy++) {
        for (let gx = room.x; gx < room.x + room.width; gx++) {
          let want: string
          if (gy === facade) want = gx === room.door.x ? 'town-door' : 'town-wall'
          else if (gy === windows) want = Math.abs(gx - room.door.x) === 2 || gx === room.door.x ? 'town-window-dark' : 'town-wall'
          else want = roof
          tileAt(buffer, want, gx, gy)
        }
      }
    }
    // 南侧建筑（门在顶墙）：画面上的门仍在底行、顶行是屋顶——不按 door.y 翻转
    for (const room of [north as RoomBox, south as RoomBox]) {
      tileAt(buffer, 'town-door', room.door.x, room.y + room.height - 1)
      expect(mismatches(buffer, 'town-door', room.door.x, room.y)).toBeGreaterThan(0)
      tileAt(buffer, 'town-window-dark', room.door.x, room.y + room.height - 2)
      tileAt(buffer, 'town-window-dark', room.door.x - 2, room.y + room.height - 2)
      tileAt(buffer, 'town-window-dark', room.door.x + 2, room.y + room.height - 2)
      tileAt(buffer, 'town-wall', room.door.x - 1, room.y + room.height - 2)
      expect(room.y + room.height - 2).toBeGreaterThan(room.y) // 屋顶至少一行
    }
    // 两个街区屋顶奇偶翻转：A 北侧 room-a1（#0）用 town-roof，B 北侧 room-b1（#3）用 town-roof-alt
    tileAt(buffer, 'town-roof', byId(scene, 'room-a1').x, byId(scene, 'room-a1').y)
    tileAt(buffer, 'town-roof-alt', byId(scene, 'room-b1').x, byId(scene, 'room-b1').y)
  })

  it('建筑包围盒内不画室内家具，也不出现进度像素：整幅画面没有任何一格等于白板 / 目标条 / 便签墙 / 沙发 / 绿植', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    // 同一布局在楼层视图里是摆得下室内家具的（对照：全景确实把它们省掉了）
    expect(layout.rooms.every((room) => placeRoomFurniture(room).some((item) => item.id === 'whiteboard'))).toBe(true)
    const buffer = render(scene)
    const forbidden = ['whiteboard', 'goal-bar', 'sticky-wall', 'sofa', 'plant']
    let hits: string[] = []
    for (let gy = -1; gy < layout.height; gy++) {
      for (let gx = 0; gx < layout.width; gx++) {
        for (const tileId of forbidden) if (mismatches(buffer, tileId, gx, gy) === 0) hits.push(`${tileId}@${gx},${gy}`)
      }
    }
    expect(hits).toEqual([])
  })

  it('有人工作的建筑窗行画亮窗（门列与门列 ±2），其它建筑保持暗窗；两幅画面只有这三格不同', () => {
    const idle = makeScene(TWO_BLOCKS)
    const working = makeScene(TWO_BLOCKS, { work: { bots: { 'bot-a1b': {} } } })
    const room = byId(working, 'room-a1')
    const windows = room.y + room.height - 2
    const lit = render(working, { workingRoomIds: workingRoomIds(working) })
    for (const dx of [-2, 0, 2]) tileAt(lit, 'town-window-lit', room.door.x + dx, windows)
    const other = byId(working, 'room-a2')
    tileAt(lit, 'town-window-dark', other.door.x, other.y + other.height - 2)
    const dark = render(idle)
    tileAt(dark, 'town-window-dark', room.door.x, windows)
    expect(diffCells(dark, lit)).toEqual([`${room.door.x - 2},${windows}`, `${room.door.x},${windows}`, `${room.door.x + 2},${windows}`])
  })

  it('等待处理的建筑在顶行正上方的门列画 town-alert；没有等待处理时不画，其余画面不变', () => {
    const scene = makeScene(TWO_BLOCKS)
    const room = byId(scene, 'room-a2')
    const alert = townAlertCell(room)
    expect(alert).toEqual({ x: room.door.x, y: room.y - 1 })
    const withAlert = render(scene, { pendingRoomIds: new Set(['room-a2']) })
    tileAt(withAlert, 'town-alert', alert.x, alert.y)
    const without = render(scene)
    expect(mismatches(without, 'town-alert', alert.x, alert.y)).toBeGreaterThan(0)
    expect(diffCells(without, withAlert)).toEqual([`${alert.x},${alert.y}`])
  })
})

describe('draw-town > 小人', () => {
  it('画全镇所有室外小人（不按 floorId 过滤）并带头顶状态图标；室内工位上的小人在屋顶之下，不画', () => {
    const scene = makeScene(TWO_BLOCKS)
    const road = layoutOf(scene).corridorRows[0]
    if (road === undefined) throw new Error('布局里没有道路')
    const cellA: Cell = { x: road.xFrom + 1, y: road.y }
    const cellB: Cell = { x: road.xTo - 1, y: road.y }
    const moved = relocate(scene, { 'bot-a1a': { cell: cellA, floorId: 'sec-a' }, 'bot-b1a': { cell: cellB, floorId: 'sec-b' } })
    const gone = relocate(scene, { 'bot-a1a': { cell: null, floorId: 'sec-a' }, 'bot-b1a': { cell: null, floorId: 'sec-b' } })
    const withBots = render(moved)
    const without = render(gone)
    for (const cell of [cellA, cellB]) {
      // 小人身体（格上方 48 源像素）与头顶状态图标带（再向上 16 源像素）都有像素
      const body: Rect = { x: PAD + cell.x * TILE_PX - 8, y: PAD + (cell.y + 1) * TILE_PX - 48, width: 32, height: 48 }
      const icon: Rect = { x: body.x, y: body.y - TILE_PX, width: 32, height: TILE_PX }
      expect(diffCount(withBots, without, body), `身体 @${cell.x},${cell.y}`).toBeGreaterThan(40)
      expect(diffCount(withBots, without, icon), `状态图标 @${cell.x},${cell.y}`).toBeGreaterThan(0)
    }
    // 画面其余部分完全一致
    const zones = [cellA, cellB].map(spriteZone)
    const total = diffCount(withBots, without)
    expect(zones.reduce((sum, zone) => sum + diffCount(withBots, without, zone), 0)).toBe(total)
    // 室内的小人：把工位上的 Bot 挪走，画面逐字节不变（它在屋顶之下）
    const seatedGone = relocate(scene, { 'bot-a1a': { cell: null, floorId: 'sec-a' } })
    expect(bytesEqual(render(scene), render(seatedGone))).toBe(true)
  })

  it('街上的小人画在它上方那排建筑之前：脚在街道行、身体盖住北侧建筑的窗行与立面行', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    // 主路行上方紧邻北侧建筑的格子
    const north = layout.rooms.find((r) => r.door.y === r.y + r.height - 1) as RoomBox
    const road = layout.corridorRows.find((row) => row.y === north.door.y + 1)
    if (road === undefined) throw new Error('北侧建筑门前没有道路行')
    const cell: Cell = { x: north.door.x, y: road.y }
    const moved = relocate(scene, { 'bot-a1a': { cell, floorId: 'sec-a' } })
    const gone = relocate(scene, { 'bot-a1a': { cell: null, floorId: 'sec-a' } })
    const buffer = render(moved)
    const baseline = render(gone)
    // 建筑立面行与窗行（门列）被小人身体改写，门瓦片不再完整
    expect(mismatches(buffer, 'town-door', north.door.x, north.y + north.height - 1)).toBeGreaterThan(0)
    expect(mismatches(baseline, 'town-door', north.door.x, north.y + north.height - 1)).toBe(0)
    expect(diffCount(buffer, baseline)).toBeGreaterThan(40)
  })

  it('跨街区首拍：上一拍在相邻格且 floorId 不同，仍按节拍进度在两格之间插值；进度到 1 对齐当前格', () => {
    const scene = makeScene(TWO_BLOCKS)
    const road = layoutOf(scene).corridorRows[0]
    if (road === undefined) throw new Error('布局里没有道路')
    const from: Cell = { x: road.xTo - 2, y: road.y }
    const to: Cell = { x: road.xTo - 1, y: road.y }
    const cur = relocate(scene, { 'bot-b1a': { cell: to, floorId: 'sec-b', moving: true, target: { x: to.x + 1, y: to.y } } })
    const prevSameBlock = relocate(scene, { 'bot-b1a': { cell: from, floorId: 'sec-b' } })
    const prevOtherBlock = relocate(scene, { 'bot-b1a': { cell: from, floorId: 'sec-a' } })
    const halfSame = render(cur, { prevScene: prevSameBlock, stepProgress: 0.5 })
    const halfOther = render(cur, { prevScene: prevOtherBlock, stepProgress: 0.5 })
    expect(bytesEqual(halfSame, halfOther)).toBe(true) // floorId 是否变化不影响插值
    const done = render(cur, { prevScene: prevOtherBlock, stepProgress: 1 })
    const baseline = render(relocate(scene, { 'bot-b1a': { cell: null, floorId: 'sec-b' } }))
    // 进度 1：对齐当前格（身体左缘在当前格左缘）；进度 0.5：向左多伸出 8 源像素
    const bodyLeftStrip: Rect = { x: PAD + to.x * TILE_PX - 8, y: PAD + (to.y + 1) * TILE_PX - 48, width: 8, height: 48 }
    expect(diffCount(done, baseline, bodyLeftStrip)).toBe(0)
    expect(diffCount(halfOther, baseline, bodyLeftStrip)).toBeGreaterThan(0)
    expect(diffCount(done, baseline)).toBeGreaterThan(40)
    // 首帧（没有上一拍）不插值
    expect(bytesEqual(render(cur, { stepProgress: 0.5 }), done)).toBe(true)
  })

  it('减少动态效果或 quiet：走动中的小人直接画在目标格，不插值', () => {
    const scene = makeScene(TWO_BLOCKS)
    const road = layoutOf(scene).corridorRows[0]
    if (road === undefined) throw new Error('布局里没有道路')
    const from: Cell = { x: road.xTo - 3, y: road.y }
    const to: Cell = { x: road.xTo - 2, y: road.y }
    const target: Cell = { x: road.xTo - 1, y: road.y }
    const moving = relocate(scene, { 'bot-b1a': { cell: to, floorId: 'sec-b', moving: true, target } })
    const prev = relocate(scene, { 'bot-b1a': { cell: from, floorId: 'sec-a' } })
    const still = relocate(scene, { 'bot-b1a': { cell: target, floorId: 'sec-b' } })
    const reduced = render(moving, { prevScene: prev, stepProgress: 0.3, reducedMotion: true })
    const quiet = render(moving, { prevScene: prev, stepProgress: 0.3, quiet: true })
    // 静态态取首帧：与「直接站在目标格、静态态」的画面一致
    expect(bytesEqual(reduced, render(still, { prevScene: prev, stepProgress: 0.3, reducedMotion: true }))).toBe(true)
    expect(bytesEqual(quiet, render(still, { prevScene: prev, stepProgress: 0.3, quiet: true }))).toBe(true)
    // 与非静态态下「从 from 走向 to」的画面不同（那一幅在两格之间、且取走路帧）
    expect(bytesEqual(reduced, render(moving, { prevScene: prev, stepProgress: 0.3 }))).toBe(false)
    expect(bytesEqual(reduced, render(moving, { prevScene: prev, stepProgress: 0.3, quiet: true }))).toBe(true)
  })
})

describe('draw-town > 高亮与放大', () => {
  it('highlight 为建筑时在包围盒画高亮框（外圈调色板最暗色、内圈最亮色），框外画面不变；highlight 为小人不画', () => {
    const scene = makeScene(TWO_BLOCKS)
    const room = byId(scene, 'room-a1')
    const base = render(scene)
    const lit = render(scene, { highlight: { kind: 'room', id: 'room-a1' } })
    const box: Rect = { x: PAD + room.x * TILE_PX, y: PAD + room.y * TILE_PX, width: room.width * TILE_PX, height: room.height * TILE_PX }
    expect(diffCount(base, lit)).toBeGreaterThan(0)
    expect(diffCount(base, lit, box)).toBe(diffCount(base, lit))
    const opaque = palette.filter((c) => c.a !== 0)
    const sum = (c: Rgba): number => c.r + c.g + c.b
    const darkest = opaque.reduce((a, b) => (sum(b) < sum(a) ? b : a))
    const brightest = opaque.reduce((a, b) => (sum(b) > sum(a) ? b : a))
    expect(same(pixelAt(lit, box.x, box.y), darkest)).toBe(true)
    expect(same(pixelAt(lit, box.x + 1, box.y + 1), brightest)).toBe(true)
    expect(same(pixelAt(base, box.x, box.y), darkest)).toBe(false)
    expect(bytesEqual(base, render(scene, { highlight: { kind: 'bot', id: 'bot-a1a' } }))).toBe(true)
    expect(bytesEqual(base, render(scene, { highlight: null }))).toBe(true)
  })

  it('整数倍放大：2 倍时每格 32 物理像素，瓦片逐像素放大；视口外的格不画', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const room = byId(scene, 'room-a1')
    // 【适配理由：electron-office-ambient-actors 起主路最左格 (road.xFrom, road.y) 是街区狗的锚点，环境生物画在道路之上；
    //   本条核对的是瓦片逐像素放大，改用去掉环境生物的同一场景渲染，放大规则与下面的断言原样保留
    //   （生物在 2 倍放大下的绘制另由「环境生物」用例覆盖）】
    const zoomed = render(withoutCreatures(scene), {}, 2)
    tileAt(zoomed, 'town-roof', room.x, room.y, 2)
    tileAt(zoomed, 'town-door', room.door.x, room.y + room.height - 1, 2)
    tileAt(zoomed, 'town-window-dark', room.door.x, room.y + room.height - 2, 2)
    const road = layout.corridorRows[0]
    if (road === undefined) throw new Error('布局里没有道路')
    tileAt(zoomed, 'town-path', road.xFrom, road.y, 2)
    // 最右一列里挑一个草地格（不在道路上、也不在建筑包围盒里）；最右一列没有就取最靠右的草地格所在列
    let grass: Cell | null = null
    for (let gy = 0; gy < layout.height; gy++) {
      for (let gx = layout.width - 1; gx >= 0; gx--) {
        const kind = cellKind(layout, gx, gy)
        if (kind === CELL_CORRIDOR || kind === CELL_OPEN_FLOOR) continue
        if (layout.rooms.some((r) => gx >= r.x && gx < r.x + r.width && gy >= r.y && gy < r.y + r.height)) continue
        if (grass === null || gx > grass.x) grass = { x: gx, y: gy }
        break
      }
    }
    if (grass === null) throw new Error('布局里没有草地格')
    // 视口只有一格宽：让草地格落在缓冲 x = PAD 处（scrollX = 该格左边界的物理像素 − PAD），其余格都在视口外
    const narrow: DrawView = { width: PAD * 2 + TILE_PX * 2, height: PAD * 2 + layout.height * TILE_PX * 2, scrollX: grass.x * TILE_PX * 2 - PAD, scrollY: -PAD, scale: 2 }
    const sliver = drawTown({ scene, atlas, view: narrow, background: BACKGROUND })
    const hash = (grass.x * 7 + grass.y * 13) % 7
    tileAt(sliver, hash === 0 ? 'town-grass-weeds-a' : hash === 1 ? 'town-grass-weeds-b' : 'town-grass', grass.x, grass.y, 2, PAD - grass.x * TILE_PX * 2)
    expect(same(pixelAt(sliver, 0, 0), BACKGROUND)).toBe(true) // 第 −1 行始终是底色
  })
})

// —— 昼夜与四季（electron-office-daylight）——

const PHASES: DayPhase[] = ['day', 'dusk', 'night']
const SEASON_LIST: Season[] = ['spring', 'summer', 'autumn', 'winter']
const DAY_SCENE = makeScene(TWO_BLOCKS)
const DAY_LAYOUT = layoutOf(DAY_SCENE)
/** 装饰格与路灯四周一圈的光晕格：这些格的地面会被树 / 灯 / 光晕改写，不参与「纯地面」比对。 */
const GROUND_BLOCKED = new Set<string>()
/** 路灯光晕环（含灯格）：傍晚 / 夜晚环内先画的树也会被染暖，不参与「单纯预混合」比对。 */
const LAMP_RING = new Set<string>()
for (const at of [...townTreeCells(DAY_LAYOUT), ...townLampCells(DAY_LAYOUT)]) {
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) GROUND_BLOCKED.add(`${at.x + dx},${at.y + dy}`)
}
for (const at of townLampCells(DAY_LAYOUT)) {
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) LAMP_RING.add(`${at.x + dx},${at.y + dy}`)
}
const LIT_TREES = townTreeCells(DAY_LAYOUT).filter((at) => LAMP_RING.has(`${at.x},${at.y}`))
const DARK_TREES = townTreeCells(DAY_LAYOUT).filter((at) => !LAMP_RING.has(`${at.x},${at.y}`))
// 【适配理由：pixel-town-bulletin-board 起广场开放区顶行居中两格画着公告栏（画在 town-plaza 之上、参与昼夜预混合），
//   这两格不再是裸地面取样对象，与树、路灯及其四周一样排除；公告栏两格另由「公告栏」用例逐像素核对】
const BULLETIN_CELLS = bulletinBoardCells(DAY_LAYOUT)
for (const at of BULLETIN_CELLS) GROUND_BLOCKED.add(`${at.x},${at.y}`)
/** 该格若画着公告栏的左 / 右半，返回对应瓦片 id（按空白板 / 贴纸张），否则 null。 */
const bulletinTileAt = (layout: FloorLayout, gx: number, gy: number, pending = false): string | null => {
  const index = bulletinBoardCells(layout).findIndex((at) => at.x === gx && at.y === gy)
  return index < 0 ? null : bulletinBoardTiles(pending)[index]!
}
// 【适配理由：pixel-town-calendar 起广场开放区顶行最右一格画着日历牌（单片 town-calendar-board，画在 town-plaza 之上、参与昼夜预混合），
//   这一格不再是裸地面取样对象；另由「小镇日历」用例逐像素核对】
const CALENDAR_CELL = calendarBoardCells(DAY_LAYOUT)[0]
if (CALENDAR_CELL !== undefined) GROUND_BLOCKED.add(`${CALENDAR_CELL.x},${CALENDAR_CELL.y}`)
// 【适配理由：pixel-town-development 起广场开放区顶行最左一格画着静态的社区告示牌（单片 town-project-board，画在 town-plaza 之上、参与昼夜预混合），
//   这一格不再是裸地面取样对象，与公告栏、日历牌一样排除；另由「地面与广场」用例与「小镇发展」用例逐像素核对】
const PROJECT_BOARD_CELL = projectBoardCell(DAY_LAYOUT)
if (PROJECT_BOARD_CELL !== null) GROUND_BLOCKED.add(`${PROJECT_BOARD_CELL.x},${PROJECT_BOARD_CELL.y}`)
/** 该格是否画着社区告示牌（位置只读布局：广场开放区顶行最左一格）。 */
const isProjectBoardCell = (layout: FloorLayout, gx: number, gy: number): boolean => {
  const at = projectBoardCell(layout)
  return at !== null && at.x === gx && at.y === gy
}
// 【适配理由：pixel-town-daily-news 起广场开放区顶行倒数第二格常驻信箱（town-mailbox，未读时 town-mailbox-flag；画在 town-plaza 之上、参与昼夜预混合），
//   这一格不再是裸地面取样对象，与公告栏、日历牌、社区告示牌一样排除；另由「信箱」用例逐像素核对】
const MAILBOX_CELL = mailboxCell(DAY_LAYOUT)
if (MAILBOX_CELL !== null) GROUND_BLOCKED.add(`${MAILBOX_CELL.x},${MAILBOX_CELL.y}`)
/** 该格是否画着信箱（位置只读布局：广场开放区顶行倒数第二格）。 */
const isMailboxCell = (layout: FloorLayout, gx: number, gy: number): boolean => {
  const at = mailboxCell(layout)
  return at !== null && at.x === gx && at.y === gy
}
/** 该格若画着日历牌，返回瓦片 id，否则 null。 */
const calendarTileAt = (layout: FloorLayout, gx: number, gy: number): string | null =>
  calendarBoardCells(layout).some((at) => at.x === gx && at.y === gy) ? CALENDAR_BOARD_TILE : null
// 【适配理由：pixel-town-farm-map 起小镇全景东侧主路行最东格画着农场路牌（单片 town-farm-sign，画在 town-path 之上、参与昼夜预混合），
//   这一格不再是裸地面取样对象，与公告栏、日历牌一样排除；另由「地面与广场」用例核对路牌瓦片、由 PixelShell 与 e2e 核对入口】
const FARM_SIGN_CELL = farmSignCell(DAY_LAYOUT)
if (FARM_SIGN_CELL !== null) GROUND_BLOCKED.add(`${FARM_SIGN_CELL.x},${FARM_SIGN_CELL.y}`)
/** 该格是否画着农场路牌（位置只读布局：主路行最东格）。 */
const isFarmSignCell = (layout: FloorLayout, gx: number, gy: number): boolean => {
  const at = farmSignCell(layout)
  return at !== null && at.x === gx && at.y === gy
}
const renderAt = (scene: Scene, phase: DayPhase, season: Season, extra: Partial<Parameters<typeof drawTown>[0]> = {}): PixelBuffer =>
  render(scene, { ...extra, daylight: { phase, season } })

/** 与实现无关的地面规则：道路 / 广场不分季节；草地按季节取瓦片，春 / 夏保留杂草哈希 0 / 1。 */
function expectedGround(gx: number, gy: number, season: Season): string {
  const kind = cellKind(DAY_LAYOUT, gx, gy)
  if (kind === CELL_CORRIDOR) return 'town-path'
  if (kind === CELL_OPEN_FLOOR) return 'town-plaza'
  const hash = (gx * 7 + gy * 13) % 7
  const weeds = season === 'spring' || season === 'summer'
  if (weeds && hash === 0) return 'town-grass-weeds-a'
  if (weeds && hash === 1) return 'town-grass-weeds-b'
  return `town-grass-${season}`
}
/** 小镇范围内、不在建筑包围盒里的非装饰格（地面直接可见）。 */
function openGroundCells(): Cell[] {
  const out: Cell[] = []
  for (let gy = 0; gy < DAY_LAYOUT.height; gy++) {
    for (let gx = 0; gx < DAY_LAYOUT.width; gx++) {
      if (GROUND_BLOCKED.has(`${gx},${gy}`)) continue
      if (DAY_LAYOUT.rooms.some((r) => gx >= r.x && gx < r.x + r.width && gy >= r.y && gy < r.y + r.height)) continue
      out.push({ x: gx, y: gy })
    }
  }
  return out
}
/** 独立的预混合：原色按 (1 − alpha) 与叠加色按 alpha 线性混合后取整（不用实现的 mixRgba）。 */
function premix(base: Rgba, tint: Rgba, alpha: number): Rgba {
  return {
    r: Math.round(base.r * (1 - alpha) + tint.r * alpha),
    g: Math.round(base.g * (1 - alpha) + tint.g * alpha),
    b: Math.round(base.b * (1 - alpha) + tint.b * alpha),
    a: base.a
  }
}
/** 某瓦片在该格上与「原色预混合」不相符的像素数（只比对该瓦片的不透明像素）。 */
function mixedMismatches(buffer: PixelBuffer, tileId: string, gx: number, gy: number, tint: Rgba, alpha: number): number {
  const image = tileImage(atlas, tileId)
  if (image === null) throw new Error(`图集没有瓦片 ${tileId}`)
  const indices = readImageIndices(atlas, image)
  let count = 0
  for (let ty = 0; ty < image.height; ty++) {
    for (let tx = 0; tx < image.width; tx++) {
      const want = palette[indices[ty * image.width + tx] as number] as Rgba
      if (want.a === 0) continue
      if (!same(pixelAt(buffer, PAD + gx * TILE_PX + tx, PAD + gy * TILE_PX + ty), premix(want, tint, alpha))) count++
    }
  }
  return count
}
const isGroundSlot = (index: number): boolean => (atlas.palette[index]?.name ?? '').startsWith('grass.')

/**
 * 路灯格逐像素核对（独立重算）：路灯瓦片自带的草地底色让位给该格的季节地面（有叠加时地面已预混合），
 * 灯柱与灯头用原调色板（不预混合）；有光晕时整格再与 daylight.lamp 按本格透明度混合。
 */
function lampCellMismatches(buffer: PixelBuffer, gx: number, gy: number, season: Season, tint: Rgba | null, alpha: number, glow: boolean, tileId: 'town-lamp' | 'town-lamp-lit' = 'town-lamp'): number {
  const lamp = tileImage(atlas, tileId)
  const ground = tileImage(atlas, expectedGround(gx, gy, season))
  if (lamp === null || ground === null) throw new Error('图集缺路灯或地面瓦片')
  const lampIdx = readImageIndices(atlas, lamp)
  const groundIdx = readImageIndices(atlas, ground)
  const lampTint = hexToRgba(DAYLIGHT_COLORS.lamp)
  let count = 0
  for (let ty = 0; ty < lamp.height; ty++) {
    for (let tx = 0; tx < lamp.width; tx++) {
      const i = ty * lamp.width + tx
      const slot = lampIdx[i] as number
      const lampColor = palette[slot] as Rgba
      const groundColor = palette[groundIdx[i] as number] as Rgba
      const isGround = isGroundSlot(slot) || lampColor.a === 0
      let want = isGround ? groundColor : lampColor
      if (tint !== null && isGround) want = premix(want, tint, alpha)
      if (glow) want = premix(want, lampTint, LAMP_GLOW_CENTER_ALPHA)
      if (!same(pixelAt(buffer, PAD + gx * TILE_PX + tx, PAD + gy * TILE_PX + ty), want)) count++
    }
  }
  return count
}

describe('draw-town > 昼夜与四季', () => {
  it('不传 daylight（或传 null / undefined）逐像素保持既有基线', () => {
    const base = render(DAY_SCENE)
    expect(bytesEqual(base, render(DAY_SCENE, { daylight: null }))).toBe(true)
    expect(bytesEqual(base, render(DAY_SCENE, { daylight: undefined }))).toBe(true)
  })

  it('白天按季节铺草地：冬季全用 town-grass-winter，春 / 夏保留杂草哈希，秋季全用季节草地；道路与广场不分季节', () => {
    const cells = openGroundCells()
    expect(cells.length).toBeGreaterThan(100)
    for (const season of SEASON_LIST) {
      const buffer = renderAt(DAY_SCENE, 'day', season)
      for (const cell of cells) tileAt(buffer, expectedGround(cell.x, cell.y, season), cell.x, cell.y)
    }
    const winter = renderAt(DAY_SCENE, 'day', 'winter')
    const kindOf = (cell: Cell): number => cellKind(DAY_LAYOUT, cell.x, cell.y)
    const grassCells = cells.filter((cell) => kindOf(cell) !== CELL_CORRIDOR && kindOf(cell) !== CELL_OPEN_FLOOR)
    expect(grassCells.length).toBeGreaterThan(50)
    for (const cell of grassCells) expect(mismatches(winter, 'town-grass-winter', cell.x, cell.y), `winter @${cell.x},${cell.y}`).toBe(0)
    // 不传 daylight 时这些格仍是既有基线的 town-grass（哈希 0 / 1 为杂草）
    const base = render(DAY_SCENE)
    const sample = grassCells[0] as Cell
    expect(mismatches(base, 'town-grass-winter', sample.x, sample.y)).toBeGreaterThan(0)
  })

  it('装饰树画当季 town-tree-b-<season>；白天不混合，逐像素等于瓦片原色', () => {
    const trees = townTreeCells(DAY_LAYOUT)
    expect(trees.length).toBeGreaterThan(0)
    expect(LIT_TREES.map((at) => `${at.x},${at.y}`)).toEqual(['13,10'])
    for (const season of SEASON_LIST) {
      const buffer = renderAt(DAY_SCENE, 'day', season)
      // 【适配理由：electron-office-ambient-actors 起树格上停着环境生物（鸟四季常显、蝴蝶春夏显示），画在树之上；
      //   被当季显示的生物占据的树格改用去掉生物的同一画面核对树瓦片，其余树格与断言原样保留】
      const bare = renderAt(withoutCreatures(DAY_SCENE), 'day', season)
      for (const at of trees) {
        if (creatureShownAt(DAY_SCENE, at.x, at.y, season) !== null) {
          tileAt(bare, `town-tree-b-${season}`, at.x, at.y)
          continue
        }
        tileAt(buffer, `town-tree-b-${season}`, at.x, at.y)
      }
    }
  })

  it('daylight-lamp 路灯：白天灯柱灯头为原调色板、瓦片自带的草地底让位给季节地面；夜晚整格叠 lamp 光晕', () => {
    const lamps = townLampCells(DAY_LAYOUT)
    expect(lamps.length).toBeGreaterThan(0)
    for (const season of SEASON_LIST) {
      const day = renderAt(DAY_SCENE, 'day', season)
      for (const at of lamps) {
        expect(lampCellMismatches(day, at.x, at.y, season, null, 0, false), `day ${season} lamp @${at.x},${at.y}`).toBe(0)
        // 草地底没有残留路灯瓦片自带的默认草色：把整格当 town-lamp 比对必然不相符
        expect(mismatches(day, 'town-lamp', at.x, at.y)).toBeGreaterThan(0)
      }
    }
    const nightTint = hexToRgba(DAYLIGHT_COLORS.night)
    const night = renderAt(DAY_SCENE, 'night', 'winter')
    for (const at of lamps) {
      expect(lampCellMismatches(night, at.x, at.y, 'winter', nightTint, 0.52, true), `night lamp @${at.x},${at.y}`).toBe(0)
      // 不叠光晕就不相符：光晕确实把整格染暖了
      expect(lampCellMismatches(night, at.x, at.y, 'winter', nightTint, 0.52, false)).toBeGreaterThan(0)
    }
  })

  it('路灯光晕：四周一圈按 ringAlpha 染暖，叠在地面之上、随后被建筑盖住', () => {
    const lamp = { x: 5, y: 7 }
    expect(townLampCells(DAY_LAYOUT).some((at) => at.x === lamp.x && at.y === lamp.y)).toBe(true)
    const night = renderAt(DAY_SCENE, 'night', 'summer')
    const tint = hexToRgba(DAYLIGHT_COLORS.night)
    const lampTint = hexToRgba(DAYLIGHT_COLORS.lamp)
    // 环上的广场格 (4,7) 只属于这一盏灯：广场先按夜晚预混合，再按 ringAlpha 与 lamp 混合
    //（正下方的主路格 (5,8) 同时在南侧那盏灯的环里，会被染两次，不用它核对）
    expect(mixedMismatches(night, 'town-plaza', 4, 7, tint, 0.52)).toBeGreaterThan(0)
    const plaza = tileImage(atlas, 'town-plaza')
    if (plaza === null) throw new Error('图集没有 town-plaza')
    const plazaIdx = readImageIndices(atlas, plaza)
    let ringChecked = 0
    for (let ty = 0; ty < plaza.height; ty++) {
      for (let tx = 0; tx < plaza.width; tx++) {
        const want = premix(premix(palette[plazaIdx[ty * plaza.width + tx] as number] as Rgba, tint, 0.52), lampTint, LAMP_GLOW_RING_ALPHA)
        if (same(pixelAt(night, PAD + 4 * TILE_PX + tx, PAD + 7 * TILE_PX + ty), want)) ringChecked++
      }
    }
    expect(ringChecked).toBe(256)
    // 环上的建筑格 (6,7) 是 room-a1 的立面：被后画的建筑整体盖住，不带光晕
    const room = byId(DAY_SCENE, 'room-a1')
    expect(room.y + room.height - 1).toBe(7)
    expect(mixedMismatches(night, 'town-wall', 6, 7, tint, 0.52)).toBe(0)
    // 离路灯远的草地不受光晕影响：仍是单纯的夜晚预混合
    const far = openGroundCells().find((cell) => cellKind(DAY_LAYOUT, cell.x, cell.y) !== CELL_CORRIDOR && cellKind(DAY_LAYOUT, cell.x, cell.y) !== CELL_OPEN_FLOOR) as Cell
    expect(mixedMismatches(night, expectedGround(far.x, far.y, 'summer'), far.x, far.y, tint, 0.52)).toBe(0)
  })

  it('傍晚 / 夜晚：地面、树、建筑与广场家具按 daylight 色预混合（像素来自 tokens），12 组合两两不同、与白天差异可见', () => {
    const cells = openGroundCells()
    const trees = townTreeCells(DAY_LAYOUT)
    const room = byId(DAY_SCENE, 'room-a1')
    const openScene = makeScene({ ...TWO_BLOCKS, open: ['bot-o1'] })
    const furniture = placeOpenAreaFurniture(layoutOf(openScene))
    expect(furniture.length).toBeGreaterThan(0)
    const combos = new Map<string, PixelBuffer>()
    for (const phase of PHASES) {
      for (const season of SEASON_LIST) combos.set(`${phase}-${season}`, renderAt(DAY_SCENE, phase, season))
    }
    const keys = [...combos.keys()]
    expect(keys).toHaveLength(12)
    for (let i = 0; i < keys.length; i++) {
      for (let j = i + 1; j < keys.length; j++) {
        expect(bytesEqual(combos.get(keys[i] as string) as PixelBuffer, combos.get(keys[j] as string) as PixelBuffer), `${keys[i]} vs ${keys[j]}`).toBe(false)
      }
    }
    expect(diffCount(combos.get('day-spring') as PixelBuffer, combos.get('night-spring') as PixelBuffer)).toBeGreaterThan(2000)
    expect(diffCount(combos.get('day-spring') as PixelBuffer, combos.get('dusk-spring') as PixelBuffer)).toBeGreaterThan(2000)
    // 布局外与第 −1 行始终是底色：场景外底色不参与叠加
    for (const buffer of combos.values()) {
      expect(same(pixelAt(buffer, 0, 0), BACKGROUND)).toBe(true)
      expect(same(pixelAt(buffer, PAD, PAD - TILE_PX), BACKGROUND)).toBe(true)
      expect(same(pixelAt(buffer, buffer.width - 1, buffer.height - 1), BACKGROUND)).toBe(true)
    }
    for (const [phase, alpha] of [['dusk', 0.28], ['night', 0.52]] as const) {
      const tint = hexToRgba(phase === 'dusk' ? DAYLIGHT_COLORS.dusk : DAYLIGHT_COLORS.night)
      for (const season of SEASON_LIST) {
        const buffer = combos.get(`${phase}-${season}`) as PixelBuffer
        for (const cell of cells) {
          expect(mixedMismatches(buffer, expectedGround(cell.x, cell.y, season), cell.x, cell.y, tint, alpha), `${phase} ${season} @${cell.x},${cell.y}`).toBe(0)
        }
        // 光晕环外的树只做预混合；(13,10) 在路灯 (13,9) 的环里，预混合之后还会被光晕染暖，单独核对
        expect(DARK_TREES.length).toBeGreaterThan(0)
        // 【适配理由：electron-office-ambient-actors 起光晕环外的树格上停着环境生物（鸟四季常显、蝴蝶春夏显示），画在树之上；
        //   被当季显示的生物占据的树格改用去掉生物的同一画面核对「只做预混合」，其余树格与断言原样保留】
        const bareMixed = renderAt(withoutCreatures(DAY_SCENE), phase, season)
        for (const at of DARK_TREES) {
          if (creatureShownAt(DAY_SCENE, at.x, at.y, season) !== null) {
            expect(mixedMismatches(bareMixed, `town-tree-b-${season}`, at.x, at.y, tint, alpha), `${phase} ${season} 光晕环外的树 @${at.x},${at.y}`).toBe(0)
            continue
          }
          expect(mixedMismatches(buffer, `town-tree-b-${season}`, at.x, at.y, tint, alpha)).toBe(0)
        }
        const litTree = LIT_TREES[0] as Cell
        const treeTile = tileImage(atlas, `town-tree-b-${season}`)
        if (treeTile === null) throw new Error(`图集没有瓦片 town-tree-b-${season}`)
        const treeIdx = readImageIndices(atlas, treeTile)
        const lampTint = hexToRgba(DAYLIGHT_COLORS.lamp)
        let litMatched = 0
        for (let ty = 0; ty < treeTile.height; ty++) {
          for (let tx = 0; tx < treeTile.width; tx++) {
            const base = palette[treeIdx[ty * treeTile.width + tx] as number] as Rgba
            const want = premix(premix(base, tint, alpha), lampTint, LAMP_GLOW_RING_ALPHA)
            if (same(pixelAt(buffer, PAD + litTree.x * TILE_PX + tx, PAD + litTree.y * TILE_PX + ty), want)) litMatched++
          }
        }
        expect(litMatched, `${phase} ${season} lit tree`).toBe(256)
      }
      // 建筑（屋顶、门、暗窗）与广场工位家具同样预混合
      const buffer = combos.get(`${phase}-spring`) as PixelBuffer
      expect(mixedMismatches(buffer, 'town-roof', room.x, room.y, tint, alpha)).toBe(0)
      expect(mixedMismatches(buffer, 'town-door', room.door.x, room.y + room.height - 1, tint, alpha)).toBe(0)
      const open = renderAt(openScene, phase, 'spring')
      for (const item of furniture) {
        for (const tileId of item.tiles) expect(mixedMismatches(open, tileId, item.x, item.y, tint, alpha), `${tileId} @${item.x},${item.y}`).toBe(0)
      }
    }
  })

  it('有人工作的亮窗是灯光：夜晚仍逐像素等于原调色板的 town-window-lit（保持窗框、不用 lamp 色替代），暗窗随建筑预混合', () => {
    const working = makeScene(TWO_BLOCKS, { work: { bots: { 'bot-a1b': {} } } })
    const room = byId(working, 'room-a1')
    const windows = room.y + room.height - 2
    const lit = { workingRoomIds: workingRoomIds(working) }
    const day = renderAt(working, 'day', 'autumn', lit)
    for (const dx of [-2, 0, 2]) tileAt(day, 'town-window-lit', room.door.x + dx, windows)
    const night = renderAt(working, 'night', 'autumn', lit)
    for (const dx of [-2, 0, 2]) {
      const cell: Rect = { x: PAD + (room.door.x + dx) * TILE_PX, y: PAD + windows * TILE_PX, width: TILE_PX, height: TILE_PX }
      // 与白天同一格逐像素一致：亮窗没被压暗、也没被换成 lamp 色
      expect(diffCount(day, night, cell), `lit window @${room.door.x + dx}`).toBe(0)
      tileAt(night, 'town-window-lit', room.door.x + dx, windows)
    }
    const other = byId(working, 'room-a2')
    expect(mixedMismatches(night, 'town-window-dark', other.door.x, other.y + other.height - 2, hexToRgba(DAYLIGHT_COLORS.night), 0.52)).toBe(0)
  })

  it('town-alert「!」在夜晚与白天逐像素一致（原调色板、最后画，不被预混合压暗）', () => {
    const pending = { pendingRoomIds: new Set(['room-a2', 'room-b2']) }
    const day = renderAt(DAY_SCENE, 'day', 'winter', pending)
    const night = renderAt(DAY_SCENE, 'night', 'winter', pending)
    for (const id of ['room-a2', 'room-b2']) {
      const alert = townAlertCell(byId(DAY_SCENE, id))
      const cell: Rect = { x: PAD + alert.x * TILE_PX, y: PAD + alert.y * TILE_PX, width: TILE_PX, height: TILE_PX }
      tileAt(night, 'town-alert', alert.x, alert.y)
      expect(diffCount(day, night, cell), `alert @${id}`).toBe(0)
    }
    // 没有等待处理时夜晚不画「!」
    const quiet = renderAt(DAY_SCENE, 'night', 'winter')
    const alert = townAlertCell(byId(DAY_SCENE, 'room-a2'))
    expect(mismatches(quiet, 'town-alert', alert.x, alert.y)).toBeGreaterThan(0)
  })

  it('小人与头顶状态图标不因叠加层变暗或染色：傍晚 / 夜晚画面里小人的每个像素都与白天相同', () => {
    const road = DAY_LAYOUT.corridorRows[0]
    if (road === undefined) throw new Error('布局里没有道路')
    const cellA: Cell = { x: road.xFrom + 1, y: road.y }
    const cellB: Cell = { x: road.xTo - 1, y: road.y }
    const moved = relocate(DAY_SCENE, { 'bot-a1a': { cell: cellA, floorId: 'sec-a' }, 'bot-b1a': { cell: cellB, floorId: 'sec-b' } })
    const gone = relocate(DAY_SCENE, { 'bot-a1a': { cell: null, floorId: 'sec-a' }, 'bot-b1a': { cell: null, floorId: 'sec-b' } })
    const dayWith = renderAt(moved, 'day', 'summer')
    const dayWithout = renderAt(gone, 'day', 'summer')
    for (const [phase, color, alpha] of [['dusk', DAYLIGHT_COLORS.dusk, 0.28], ['night', DAYLIGHT_COLORS.night, 0.52]] as const) {
      const darkWith = renderAt(moved, phase, 'summer')
      let spritePixels = 0
      let kept = 0
      for (let y = 0; y < dayWith.height; y++) {
        for (let x = 0; x < dayWith.width; x++) {
          if (same(pixelAt(dayWith, x, y), pixelAt(dayWithout, x, y))) continue
          spritePixels++
          if (same(pixelAt(dayWith, x, y), pixelAt(darkWith, x, y))) kept++
        }
      }
      expect(spritePixels, phase).toBeGreaterThan(80)
      expect(kept, `${phase} 把小人或状态图标染色了`).toBe(spritePixels)
      // 小人脚下的道路确实被压暗了（叠加层只作用于场景）：取一格不在路灯光晕环里的主路格核对
      const under = renderAt(gone, phase, 'summer')
      const clearRoad = { x: road.xFrom + 4, y: road.y }
      expect(GROUND_BLOCKED.has(`${clearRoad.x},${clearRoad.y}`)).toBe(false)
      expect(mixedMismatches(under, 'town-path', clearRoad.x, clearRoad.y, hexToRgba(color), alpha)).toBe(0)
    }
  })

  it('传 daylight 只是呈现：不改场景对象；静态态（减少动态效果）夜晚里小人与状态图标同样保持原色', () => {
    const before = JSON.stringify(DAY_SCENE)
    const road = DAY_LAYOUT.corridorRows[0]
    if (road === undefined) throw new Error('布局里没有道路')
    const target: Cell = { x: road.xFrom + 2, y: road.y }
    const moving = relocate(DAY_SCENE, { 'bot-a1a': { cell: target, floorId: 'sec-a', moving: true, target } })
    const still = relocate(DAY_SCENE, { 'bot-a1a': { cell: null, floorId: 'sec-a' } })
    const reducedDay = renderAt(moving, 'day', 'spring', { reducedMotion: true })
    const reducedNight = renderAt(moving, 'night', 'spring', { reducedMotion: true })
    const stillDay = renderAt(still, 'day', 'spring', { reducedMotion: true })
    expect(JSON.stringify(DAY_SCENE)).toBe(before)
    // 白天「有小人 / 无小人」的差异像素就是小人加状态图标；夜晚静态态里这些像素必须原色保留
    let mask = 0
    let kept = 0
    for (let y = 0; y < reducedDay.height; y++) {
      for (let x = 0; x < reducedDay.width; x++) {
        const dayPixel = pixelAt(reducedDay, x, y)
        if (same(dayPixel, pixelAt(stillDay, x, y))) continue
        mask++
        if (same(dayPixel, pixelAt(reducedNight, x, y))) kept++
      }
    }
    expect(mask).toBeGreaterThan(80)
    expect(kept).toBe(mask)
  })
})

// —— 环境生物（electron-office-ambient-actors）——————————————————————————————————————————————
// 长椅与环境生物画在小镇全景：长椅在广场底行两处，生物各在自己当前的格上画 16×16 母版帧。
// 渲染层与场景逻辑共用 ambient.ts 的同一组长椅 / 锚点纯函数；这里逐像素核对位置、帧、季节、静态帧与昼夜口径。

/** 某幅母版帧在该格上与原调色板不相符的像素数（只比对不透明像素）。 */
function imageMismatches(buffer: PixelBuffer, imageId: string, gx: number, gy: number, scale = 1): number {
  const image = atlas.images.get(imageId)
  if (image === undefined) throw new Error(`图集没有图像 ${imageId}`)
  const indices = readImageIndices(atlas, image)
  const cell = TILE_PX * scale
  let count = 0
  for (let ty = 0; ty < image.height; ty++) {
    for (let tx = 0; tx < image.width; tx++) {
      const want = palette[indices[ty * image.width + tx] as number] as Rgba
      if (want.a === 0) continue
      for (let dy = 0; dy < scale; dy++) {
        for (let dx = 0; dx < scale; dx++) {
          if (!same(pixelAt(buffer, PAD + gx * cell + tx * scale + dx, PAD + gy * cell + ty * scale + dy), want)) count++
        }
      }
    }
  }
  return count
}
const spriteOf = (species: string) => {
  const sprite = atlas.ambient.find((item) => item.id === species)
  if (sprite === undefined) throw new Error(`帧表没有物种 ${species}`)
  return sprite
}
const frameOf = (species: string, index: number): string => {
  const frame = spriteOf(species).frames[index]
  if (frame === undefined) throw new Error(`物种 ${species} 没有第 ${index} 帧`)
  return frame
}
const creatureOf = (scene: Scene, id: string): SceneAmbient & { cell: Cell } => {
  const creature = scene.ambient.find((item) => item.id === id)
  if (creature === undefined || creature.cell === null) throw new Error(`场景里没有显示中的环境生物 ${id}`)
  return { ...creature, cell: creature.cell }
}
const cellRect = (cell: Cell, scale = 1): Rect => ({ x: PAD + cell.x * TILE_PX * scale, y: PAD + cell.y * TILE_PX * scale, width: TILE_PX * scale, height: TILE_PX * scale })
const pixelKeyOf = (imageId: string): string => {
  const image = atlas.images.get(imageId)
  if (image === undefined) throw new Error(`图集没有图像 ${imageId}`)
  return readImageIndices(atlas, image).join(',')
}
/** 三个街区、每街区两栋双人房：街区循环出狗 / 蝴蝶 / 狗，再加上广场的猫与鸟。 */
const THREE_BLOCKS: Team = {
  sections: [{ id: 'sec-a', name: '研发' }, { id: 'sec-b', name: '运营' }, { id: 'sec-c', name: '设计' }],
  rooms: [
    { id: 'room-a1', sectionId: 'sec-a', members: ['bot-a1a', 'bot-a1b'] },
    { id: 'room-a2', sectionId: 'sec-a', members: ['bot-a2a', 'bot-a2b'] },
    { id: 'room-b1', sectionId: 'sec-b', members: ['bot-b1a', 'bot-b1b'] },
    { id: 'room-b2', sectionId: 'sec-b', members: ['bot-b2a', 'bot-b2b'] },
    { id: 'room-c1', sectionId: 'sec-c', members: ['bot-c1a', 'bot-c1b'] },
    { id: 'room-c2', sectionId: 'sec-c', members: ['bot-c2a', 'bot-c2b'] }
  ]
}

describe('draw-town > 环境生物（electron-office-ambient-actors）', () => {
  it('长椅画在广场底行两处（都是广场开放区格上的 town-bench）；四类环境生物各在自己当前的格上，逐像素等于母版首帧的原色', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const buffer = render(scene)
    const benches = benchCells(layout)
    expect(benches.length).toBeGreaterThan(0)
    for (const bench of benches) {
      expect(cellKind(layout, bench.x, bench.y), `长椅 @${bench.x},${bench.y}`).toBe(CELL_OPEN_FLOOR)
      tileAt(buffer, 'town-bench', bench.x, bench.y)
    }
    expect([...new Set(scene.ambient.map((creature) => creature.species))].sort()).toEqual(['bird', 'butterfly', 'cat', 'dog'])
    for (const creature of scene.ambient) {
      if (creature.cell === null) throw new Error(`${creature.id} 不在画面上`)
      const sprite = spriteOf(creature.species)
      expect([sprite.width, sprite.height], creature.species).toEqual([16, 16])
      expect(sprite.frames, creature.species).toHaveLength(2)
      expect(imageMismatches(buffer, frameOf(creature.species, 0), creature.cell.x, creature.cell.y), creature.id).toBe(0)
    }
  })

  it('生物只改变自己所在的格：有生物与没有生物的两幅画面，差异恰是各生物的当前格（帧铺满当前格、不伸进邻格）；2 倍放大同理', () => {
    const scene = makeScene(THREE_BLOCKS)
    const layout = layoutOf(scene)
    const shown = scene.ambient.filter((creature) => creature.cell !== null)
    expect(shown.length).toBeGreaterThanOrEqual(5)
    expect(new Set(shown.map((creature) => `${creature.cell?.x},${creature.cell?.y}`)).size).toBe(shown.length) // 各占一格
    const bare = render(withoutCreatures(scene))
    expect(diffCells(render(scene), bare).sort()).toEqual(shown.map((creature) => `${creature.cell?.x},${creature.cell?.y}`).sort())
    const zoomed = render(scene, {}, 2)
    const zoomedBare = render(withoutCreatures(scene), {}, 2)
    const whole = diffCount(zoomed, zoomedBare)
    expect(whole).toBeGreaterThan(0)
    let inside = 0
    for (const creature of shown) {
      if (creature.cell === null) continue
      inside += diffCount(zoomed, zoomedBare, cellRect(creature.cell, 2))
      expect(imageMismatches(zoomed, frameOf(creature.species, 0), creature.cell.x, creature.cell.y, 2), `${creature.id} ×2`).toBe(0)
    }
    expect(inside).toBe(whole) // 差异全部落在各生物所在格的 32×32 物理像素里
    expect(layout.rooms.length).toBe(6)
  })

  it('两帧轮换：animPhase 奇偶各取一帧母版（两帧像素确实不同）', () => {
    const scene = makeScene(TWO_BLOCKS)
    const first = render(scene, { animPhase: 0 })
    const second = render(scene, { animPhase: 1 })
    for (const creature of scene.ambient) {
      if (creature.cell === null) throw new Error(`${creature.id} 不在画面上`)
      const frame0 = frameOf(creature.species, 0)
      const frame1 = frameOf(creature.species, 1)
      expect(pixelKeyOf(frame0), creature.species).not.toBe(pixelKeyOf(frame1)) // 两帧母版不同，轮换才看得出来
      expect(imageMismatches(first, frame0, creature.cell.x, creature.cell.y), creature.id).toBe(0)
      expect(imageMismatches(second, frame1, creature.cell.x, creature.cell.y), creature.id).toBe(0)
      expect(imageMismatches(second, frame0, creature.cell.x, creature.cell.y), creature.id).toBeGreaterThan(0)
      expect(imageMismatches(first, frame1, creature.cell.x, creature.cell.y), creature.id).toBeGreaterThan(0)
    }
  })

  it('蝴蝶只在春 / 夏显示：秋 / 冬不画（那一格等于没有生物的画面），不传 daylight 按春；其余物种四季常显', () => {
    const scene = makeScene(TWO_BLOCKS)
    const butterfly = scene.ambient.find((creature) => creature.species === 'butterfly')
    if (butterfly === undefined || butterfly.cell === null) throw new Error('场景里没有显示中的蝴蝶')
    for (const season of SEASON_LIST) {
      const buffer = renderAt(scene, 'day', season)
      const bare = renderAt(withoutCreatures(scene), 'day', season)
      for (const creature of scene.ambient) {
        if (creature.cell === null) throw new Error(`${creature.id} 不在画面上`)
        const label = `${creature.species} ${season} @${creature.cell.x},${creature.cell.y}`
        if (shownInSeason(creature.species, season)) {
          expect(imageMismatches(buffer, frameOf(creature.species, 0), creature.cell.x, creature.cell.y), label).toBe(0)
        } else {
          expect(diffCount(buffer, bare, cellRect(creature.cell)), label).toBe(0)
        }
      }
    }
    // 对照：同一格在夏天确有差异——秋 / 冬为零是因为蝴蝶没画，不是像素碰巧相同
    const butterflyRect = cellRect(butterfly.cell)
    expect(diffCount(renderAt(scene, 'day', 'summer'), renderAt(withoutCreatures(scene), 'day', 'summer'), butterflyRect)).toBeGreaterThan(0)
    // 不传 daylight 按春：蝴蝶照常显示
    expect(imageMismatches(render(scene), frameOf('butterfly', 0), butterfly.cell.x, butterfly.cell.y)).toBe(0)
  })

  it('减少动态效果 / quiet：恒取首帧（animPhase=1 也画第 0 帧）；位置始终是当前格，不做格间插值', () => {
    const scene = makeScene(TWO_BLOCKS)
    const dog = creatureOf(scene, 'ambient-block-0-dog')
    const frame0 = frameOf('dog', 0)
    const frame1 = frameOf('dog', 1)
    expect(imageMismatches(render(scene, { animPhase: 1 }), frame1, dog.cell.x, dog.cell.y)).toBe(0)
    for (const still of [{ reducedMotion: true }, { quiet: true }]) {
      const buffer = render(scene, { animPhase: 1, ...still })
      const label = JSON.stringify(still)
      expect(imageMismatches(buffer, frame0, dog.cell.x, dog.cell.y), label).toBe(0)
      expect(imageMismatches(buffer, frame1, dog.cell.x, dog.cell.y), label).toBeGreaterThan(0)
    }
    // 上一拍场景里狗在别的格、本拍进度只走了一半：画面仍按当前格画，旧格没有残影
    const ahead: Cell = { x: dog.cell.x + 1, y: dog.cell.y }
    const moved = relocateCreatures(scene, { [dog.id]: ahead })
    const half = drawTown({ scene: moved, atlas, view: view(layoutOf(scene)), background: BACKGROUND, prevScene: scene, stepProgress: 0.5 })
    expect(imageMismatches(half, frame0, ahead.x, ahead.y)).toBe(0)
    expect(diffCount(half, render(moved), cellRect(dog.cell))).toBe(0)
  })

  it('长椅与生物位置跟场景纯函数同一来源：不同布局里长椅格都画 town-bench、其余广场格仍是 town-plaza，每只生物都画在 scene.ambient 给的格上', () => {
    for (const team of [TWO_BLOCKS, THREE_BLOCKS, { ...TWO_BLOCKS, open: ['bot-o1', 'bot-o2'] }]) {
      const scene = makeScene(team)
      const layout = layoutOf(scene)
      const buffer = render(scene)
      const label = `${team.sections.length} 街区`
      const benchKeys = new Set(benchCells(layout).map((at) => `${at.x},${at.y}`))
      // 广场开放工位家具（工位桌、显示器）同样画在 town-plaza 之上，由既有用例核对，这里跳过
      const furnitureKeys = new Set(placeOpenAreaFurniture(layout).map((item) => `${item.x},${item.y}`))
      // 广场开放工位 Bot 的小人帧（比一格高）同样盖住脚下的广场格，也跳过
      const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
      const underSprite = (gx: number, gy: number): boolean => scene.bots.some((bot) => bot.cell !== null && overlaps(cellRect({ x: gx, y: gy }), spriteZone(bot.cell)))
      expect(benchKeys.size, label).toBeGreaterThan(0)
      let plaza = 0
      for (let gy = 0; gy < layout.height; gy++) {
        for (let gx = 0; gx < layout.width; gx++) {
          if (cellKind(layout, gx, gy) !== CELL_OPEN_FLOOR) continue
          if (benchKeys.has(`${gx},${gy}`)) {
            tileAt(buffer, 'town-bench', gx, gy)
          } else if (bulletinTileAt(layout, gx, gy) !== null) {
            // 【适配理由：广场开放区顶行居中两格现在画着公告栏空白板，改核对公告栏瓦片；被生物或小人占格时同地面一样跳过（它们画在公告栏之上）】
            if (creatureShownAt(scene, gx, gy) === null && !underSprite(gx, gy)) {
              const index = bulletinBoardCells(layout).findIndex((at) => at.x === gx && at.y === gy)
              tileAt(buffer, bulletinBoardTiles(false)[index]!, gx, gy)
            }
          } else if (calendarTileAt(layout, gx, gy) !== null) {
            // 【适配理由：广场开放区顶行最右一格现在画着日历牌，改核对日历牌瓦片；被生物或小人占格时同地面一样跳过（它们画在日历牌之上）】
            if (creatureShownAt(scene, gx, gy) === null && !underSprite(gx, gy)) tileAt(buffer, CALENDAR_BOARD_TILE, gx, gy)
          } else if (isProjectBoardCell(layout, gx, gy)) {
            // 【适配理由：pixel-town-development 起广场开放区顶行最左一格画着静态的社区告示牌，改核对告示牌瓦片；被生物或小人占格时同样跳过】
            if (creatureShownAt(scene, gx, gy) === null && !underSprite(gx, gy)) tileAt(buffer, 'town-project-board', gx, gy)
          } else if (isMailboxCell(layout, gx, gy)) {
            // 【适配理由：pixel-town-daily-news 起广场开放区顶行倒数第二格常驻信箱（默认 town-mailbox），改核对信箱瓦片；被生物或小人占格时同样跳过】
            if (creatureShownAt(scene, gx, gy) === null && !underSprite(gx, gy)) tileAt(buffer, MAILBOX_TILE, gx, gy)
          } else if (creatureShownAt(scene, gx, gy) === null && !furnitureKeys.has(`${gx},${gy}`) && !underSprite(gx, gy)) {
            tileAt(buffer, 'town-plaza', gx, gy)
            plaza++
          }
        }
      }
      expect(plaza, label).toBeGreaterThan(0)
      for (const creature of scene.ambient) {
        if (creature.cell === null) continue
        expect(imageMismatches(buffer, frameOf(creature.species, 0), creature.cell.x, creature.cell.y), `${creature.id}（${label}）`).toBe(0)
      }
    }
  })

  it('规格 ambient-anchors 的落点：猫的初始格在第一张长椅右一格，鸟停在树格锚点上；渲染不自己算位置——把猫挪到广场另一格，帧跟着走、原格回到广场瓦片', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const buffer = render(scene)
    const bench0 = benchCells(layout)[0] as Cell
    const cat = creatureOf(scene, 'ambient-plaza-cat')
    const bird = creatureOf(scene, 'ambient-plaza-bird')
    expect(cat.cell).toEqual({ x: bench0.x + 1, y: bench0.y })
    expect(townTreeCells(layout).some((at) => at.x === bird.cell.x && at.y === bird.cell.y)).toBe(true)
    tileAt(buffer, 'town-bench', bench0.x, bench0.y)
    expect(imageMismatches(buffer, frameOf('cat', 0), cat.cell.x, cat.cell.y)).toBe(0)
    // 渲染只认 scene.ambient 的 cell
    const spot = openGroundCells().find(
      (at) => cellKind(layout, at.x, at.y) === CELL_OPEN_FLOOR && creatureShownAt(scene, at.x, at.y) === null && !benchCells(layout).some((bench) => bench.x === at.x && bench.y === at.y)
    )
    if (spot === undefined) throw new Error('广场上找不到空格')
    expect(spot).not.toEqual(cat.cell)
    const moved = render(relocateCreatures(scene, { [cat.id]: spot }))
    expect(imageMismatches(moved, frameOf('cat', 0), spot.x, spot.y)).toBe(0)
    tileAt(moved, 'town-plaza', cat.cell.x, cat.cell.y)
  })

  it('cell 为 null 的生物不画；cell 落在建筑包围盒里的生物也不画（在屋顶之下）：画面与它不在场时逐字节相同', () => {
    const scene = makeScene(TWO_BLOCKS)
    const cat = creatureOf(scene, 'ambient-plaza-cat')
    const gone = relocateCreatures(scene, Object.fromEntries(scene.ambient.map((creature) => [creature.id, null])))
    expect(gone.ambient.every((creature) => creature.cell === null)).toBe(true)
    expect(bytesEqual(render(gone), render(withoutCreatures(scene)))).toBe(true)
    const room = byId(scene, 'room-a1')
    const indoors = relocateCreatures(scene, { [cat.id]: { x: room.x + 1, y: room.y + 1 } })
    expect(bytesEqual(render(indoors), render(relocateCreatures(scene, { [cat.id]: null })))).toBe(true)
  })

  it('傍晚 / 夜晚：环境生物逐像素保持原色（不被叠加层压暗，与小人口径一致）；长椅与广场家具一样参与预混合', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const benches = benchCells(layout)
    // 用例前提：长椅不在路灯光晕环里（环内的格还会被光晕染暖，不是单纯的预混合）
    expect(benches.some((bench) => LAMP_RING.has(`${bench.x},${bench.y}`))).toBe(false)
    for (const [phase, alpha] of [['dusk', 0.28], ['night', 0.52]] as const) {
      const tint = hexToRgba(phase === 'dusk' ? DAYLIGHT_COLORS.dusk : DAYLIGHT_COLORS.night)
      const dark = renderAt(scene, phase, 'summer')
      for (const creature of scene.ambient) {
        if (creature.cell === null) continue
        expect(imageMismatches(dark, frameOf(creature.species, 0), creature.cell.x, creature.cell.y), `${phase} ${creature.id}`).toBe(0)
      }
      for (const bench of benches) {
        const label = `${phase} 长椅 @${bench.x},${bench.y}`
        expect(mixedMismatches(dark, 'town-bench', bench.x, bench.y, tint, alpha), label).toBe(0)
        expect(mismatches(dark, 'town-bench', bench.x, bench.y), `${label}：原色`).toBeGreaterThan(0) // 确实被压暗了，不是没参与叠加
      }
    }
  })

  it('房间视图（drawFloor）不画环境生物：同一场景有没有环境生物，各楼层画面逐字节相同', () => {
    const scene = makeScene({ ...TWO_BLOCKS, open: ['bot-o1'] })
    const bare = withoutCreatures(scene)
    expect(scene.ambient.length).toBeGreaterThan(0)
    // 对照：全景下两者确实不同（去掉生物改变了场景），房间视图下必须没有差别
    expect(bytesEqual(render(scene), render(bare))).toBe(false)
    for (const [floorId, layout] of scene.layouts) {
      const floorView = { width: layout.width * TILE_PX, height: layout.height * TILE_PX, scrollX: 0, scrollY: 0, scale: 1 }
      const drawn = drawFloor({ scene, floorId, atlas, view: floorView, background: BACKGROUND })
      const drawnBare = drawFloor({ scene: bare, floorId, atlas, view: floorView, background: BACKGROUND })
      expect(bytesEqual(drawn, drawnBare), floorId).toBe(true)
    }
  })
})

// —— 玩家化身（pixel-office-player-avatar）——

describe('小镇全景的玩家化身（pixel-office-player-avatar）', () => {
  const appearance = avatarAppearance(atlas, 'pixel-avatar')
  const scene = makeScene(TWO_BLOCKS)
  const layout = layoutOf(scene)
  const plaza = { x: layout.openArea.x + 1, y: layout.openArea.y + 1 }
  const avatar: AvatarDrawState = { cell: plaza, prevCell: null, facing: 'down', moving: false, roomId: null, appearance }
  /** 缓冲里与 baseline 不同的像素数，以及是否都落在某格的小人帧矩形里（视口四周有 PAD 留白）。 */
  const diffIn = (drawn: PixelBuffer, baseline: PixelBuffer, cell: Cell): { changed: number; insideFrame: boolean } => {
    const x0 = PAD + cell.x * TILE_PX - 8
    const y0 = PAD + (cell.y + 1) * TILE_PX - 48
    let changed = 0
    let insideFrame = true
    for (let y = 0; y < drawn.height; y++) {
      for (let x = 0; x < drawn.width; x++) {
        const o = (y * drawn.width + x) * 4
        if (drawn.data[o] === baseline.data[o] && drawn.data[o + 1] === baseline.data[o + 1] && drawn.data[o + 2] === baseline.data[o + 2]) continue
        changed += 1
        if (x < x0 || x >= x0 + 32 || y < y0 || y >= y0 + 48) insideFrame = false
      }
    }
    return { changed, insideFrame }
  }

  it('不传或传 null 时输出逐字节不变；传入室外化身时像素只在该格的小人帧矩形里变化；在建筑里的化身不画在全景上', () => {
    const baseline = render(scene)
    expect(bytesEqual(render(scene, { avatar: null }), baseline)).toBe(true)
    const { changed, insideFrame } = diffIn(render(scene, { avatar }), baseline, plaza)
    expect(changed).toBeGreaterThan(40)
    expect(insideFrame, '化身像素不伸进别的格').toBe(true)
    const room = layout.rooms[0]!
    const indoors: AvatarDrawState = { ...avatar, cell: { x: room.interior.x, y: room.interior.y }, roomId: room.roomId }
    expect(bytesEqual(render(scene, { avatar: indoors }), baseline), '在建筑里的化身不画在屋顶上').toBe(true)
  })

  it('走动取 walk 帧（迈步帧随动画相位变化），减少动态效果或 quiet 取首帧并直接画在目标格、不插值；不画状态图标', () => {
    const idle = render(scene, { avatar })
    const walking = render(scene, { avatar: { ...avatar, moving: true } })
    expect(bytesEqual(walking, idle), 'walk 第 0 帧是站立姿势').toBe(true)
    // animPhase 同时驱动小人与环境生物的帧轮换：比对时基线取同一相位
    const stepping = diffIn(render(scene, { avatar: { ...avatar, moving: true }, animPhase: 1 }), render(scene, { animPhase: 1 }), plaza)
    expect(stepping.changed, 'walk 第 1 帧是迈步帧，与待机首帧不同').toBeGreaterThan(0)
    expect(stepping.insideFrame).toBe(true)
    expect(bytesEqual(render(scene, { avatar: { ...avatar, moving: true }, reducedMotion: true }), idle)).toBe(true)
    expect(bytesEqual(render(scene, { avatar: { ...avatar, moving: true }, quiet: true }), idle)).toBe(true)
    // 移动中从上一格插值到目标格：进度 0 落在上一格、1 对齐目标格
    const from = { x: plaza.x, y: plaza.y - 1 }
    expect(bytesEqual(render(scene, { avatar: { ...avatar, moving: true, prevCell: from }, stepProgress: 0 }), render(scene, { avatar: { ...avatar, cell: from, moving: true } }))).toBe(true)
    expect(bytesEqual(render(scene, { avatar: { ...avatar, moving: true, prevCell: from }, stepProgress: 1 }), walking)).toBe(true)
    // 不画状态图标：同一相位下差异全在小人帧矩形里（状态图标画在帧上方的上一行，矩形之外）
    const { changed, insideFrame } = diffIn(render(scene, { avatar: { ...avatar, moving: true }, animPhase: 1 }), render(scene, { animPhase: 1 }), plaza)
    expect(changed).toBeGreaterThan(0)
    expect(insideFrame).toBe(true)
  })
})

describe('draw-town > 村民互动（electron-office-actor-interaction）：室外完成态的打勾跳动与粒子，全景不做举手朝向覆盖', () => {
  const base = withoutCreatures(makeScene(TWO_BLOCKS))
  const town = layoutOf(base)
  const doneColour = atlas.paletteByName.get('status.done')!.rgba
  const patchBot = (scene: Scene, botId: string, patch: Partial<Scene['bots'][number]>): Scene => ({ ...scene, bots: scene.bots.map((bot) => (bot.botId === botId ? { ...bot, ...patch } : bot)) })
  /** 主路行上的一格：室外，小人画在全景里。 */
  const road: Cell = (() => {
    for (let y = 0; y < town.height; y++) {
      for (let x = 0; x < town.width; x++) {
        if (cellKind(town, x, y) === CELL_CORRIDOR && !town.rooms.some((room) => x >= room.x && x < room.x + room.width && y >= room.y && y < room.y + room.height)) return { x, y }
      }
    }
    throw new Error('布局里没有道路格')
  })()
  /** 把 bot-a1a 挪到主路上并改成指定状态；relocate 把目标格一并设成该格，小人静止。 */
  const onRoad = (patch: Partial<Scene['bots'][number]> = {}): Scene => patchBot(relocate(base, { 'bot-a1a': { cell: road, floorId: 'sec-a' } }), 'bot-a1a', patch)
  const origin = { x: PAD + road.x * TILE_PX - 8, y: PAD + (road.y + 1) * TILE_PX - 48 }
  const doneImage = atlas.images.get(atlas.statusIcons.find((icon) => icon.state === 'done')!.image)!
  const particleRects = (tick: number): Rect[] =>
    doneEffectFor({ status: 'done', doneSeen: new Map([['d-1', 0]]) }, tick, 32, 48, doneImage.width, doneImage.height)!.particles.map((particle) => ({ x: origin.x + particle.x, y: origin.y + particle.y, width: 2, height: 2 }))
  const pixelIs = (buffer: PixelBuffer, x: number, y: number, colour: Rgba): boolean => same(pixelAt(buffer, x, y), colour)

  it('室外的完成态小人：正常动效下打勾图标四周有四粒 2×2 的 status.done 色粒子并随完成年龄向外散开；减少动态效果或 quiet 只画静态图标', () => {
    const done = onRoad({ status: 'done', doneSeen: new Map([['d-1', 0]]) })
    const still = render(done, { reducedMotion: true })
    // 完成年龄 0：相对静态的完成态只多出四粒粒子
    const age0 = render(done)
    const particles0 = particleRects(0)
    expect(diffOutsideRects(age0, still, particles0)).toBe(0)
    for (const rect of particles0) {
      let painted = 0
      for (let y = rect.y; y < rect.y + 2; y++) for (let x = rect.x; x < rect.x + 2; x++) if (pixelIs(age0, x, y, doneColour)) painted++
      expect(painted, `粒子 (${rect.x},${rect.y})`).toBe(4)
    }
    // 完成年龄 1：粒子离图标更远（距图标 3 加年龄乘 2 源像素），图标上跳
    const age1 = render({ ...done, tick: 1 })
    const particles1 = particleRects(1)
    expect(particles1[0]!.x).toBeLessThan(particles0[0]!.x)
    expect(particles1[3]!.x).toBeGreaterThan(particles0[3]!.x)
    expect(diffCount(age1, still, spriteZone(road))).toBeGreaterThan(diffCount(age0, still, spriteZone(road)))
    // 静态态：粒子所在位置与静态的空闲小人画面逐像素相同（没有画粒子），quiet 与减少动态效果同口径
    const idleStill = render(onRoad(), { reducedMotion: true })
    for (const rect of [...particles0, ...particles1]) expect(diffCount(still, idleStill, rect), '静态态不画粒子').toBe(0)
    const quiet = render(done, { quiet: true })
    expect(bytesEqual(quiet, still)).toBe(true)
  })

  /** 两幅缓冲在给定矩形之外不同的像素数。 */
  function diffOutsideRects(a: PixelBuffer, b: PixelBuffer, rects: readonly Rect[]): number {
    let count = 0
    for (let y = 0; y < a.height; y++) {
      for (let x = 0; x < a.width; x++) {
        if (same(pixelAt(a, x, y), pixelAt(b, x, y))) continue
        if (!rects.some((rect) => x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height)) count++
      }
    }
    return count
  }

  it('全景不做举手朝向覆盖：室外的等你处理小人不因旁边的化身改变朝向，化身照常画进全景', () => {
    const waiting = onRoad({ status: 'waiting', facing: 'down' })
    const beside: Cell = { x: road.x + 3, y: road.y }
    const avatar: AvatarDrawState = { cell: beside, prevCell: null, facing: 'down', moving: false, roomId: null, appearance: avatarAppearance(atlas, 'pixel-avatar') }
    const withAvatar = render(waiting, { avatar })
    const without = render(waiting)
    expect(diffCount(withAvatar, without, spriteZone(road)), '举手小人的帧与图标带不因化身改变').toBe(0)
    expect(diffCount(withAvatar, without, spriteZone(beside)), '化身画进了全景').toBeGreaterThan(0)
    // 同一个小人在建筑内部画面里才会面向同房间的化身（由 draw-floor.test 覆盖）
  })
})

describe('draw-town > 公告栏（pixel-town-bulletin-board）', () => {
  const scene = withoutCreatures(makeScene(TWO_BLOCKS))
  const layout = layoutOf(scene)
  const [left, right] = bulletinBoardCells(layout) as [Cell, Cell]

  it('广场开放区顶行居中两格画公告栏：缺省与 bulletinBoardPending 为 false 是空白板、为 true 换贴纸张，其余画面逐像素不变', () => {
    const blank = render(scene)
    expect(mismatches(blank, 'town-bulletin-left', left.x, left.y)).toBe(0)
    expect(mismatches(blank, 'town-bulletin-right', right.x, right.y)).toBe(0)
    expect(bytesEqual(blank, render(scene, { bulletinBoardPending: false }))).toBe(true)
    const papers = render(scene, { bulletinBoardPending: true })
    expect(mismatches(papers, 'town-bulletin-papers-left', left.x, left.y)).toBe(0)
    expect(mismatches(papers, 'town-bulletin-papers-right', right.x, right.y)).toBe(0)
    // 换贴纸张只动这两格
    expect(diffCells(blank, papers).sort()).toEqual([`${left.x},${left.y}`, `${right.x},${right.y}`].sort())
  })

  it('公告栏画在广场地面上并参与昼夜预混合：傍晚 / 夜晚按场景调色板混色，与地面同一口径', () => {
    for (const [phase, alpha] of [
      ['dusk', 0.28],
      ['night', 0.52]
    ] as const) {
      const tint = hexToRgba(phase === 'dusk' ? DAYLIGHT_COLORS.dusk : DAYLIGHT_COLORS.night)
      const buffer = renderAt(scene, phase, 'winter')
      expect(mixedMismatches(buffer, 'town-bulletin-left', left.x, left.y, tint, alpha), phase).toBe(0)
      expect(mixedMismatches(buffer, 'town-bulletin-right', right.x, right.y, tint, alpha), phase).toBe(0)
    }
  })

  it('画在环境生物与小人之下：生物或小人站到公告栏格上时盖住公告栏，另一格不受影响', () => {
    const base = render(scene)
    const cat = scene.ambient.find((creature) => creature.species === 'cat')
    if (cat === undefined) throw new Error('场景里没有猫')
    const withCat = render(relocateCreatures(scene, { [cat.id]: left }))
    expect(imageMismatches(withCat, frameOf('cat', 0), left.x, left.y)).toBe(0)
    expect(diffCount(withCat, base, cellRect(left))).toBeGreaterThan(0)
    expect(diffCount(withCat, base, cellRect(right))).toBe(0)
    // 室外小人站到右半上：小人帧画在公告栏之上
    const walker = scene.bots[0]
    if (walker === undefined) throw new Error('场景里没有 Bot')
    const withBot = render(relocate(scene, { [walker.botId]: { cell: right, floorId: layout.floorId } }))
    expect(diffCount(withBot, base, cellRect(right))).toBeGreaterThan(0)
  })

  it('放大两档仍对齐格子：两格公告栏瓦片在 2 倍视口里逐像素正确', () => {
    const zoomed = render(scene, {}, 2)
    expect(mismatches(zoomed, 'town-bulletin-left', left.x, left.y, 2)).toBe(0)
    expect(mismatches(zoomed, 'town-bulletin-right', right.x, right.y, 2)).toBe(0)
  })
})

describe('draw-town > 小镇日历（pixel-town-calendar）', () => {
  const scene = withoutCreatures(makeScene(TWO_BLOCKS))
  const layout = layoutOf(scene)
  const [board] = calendarBoardCells(layout) as [Cell]

  /** 缓冲里与某片瓦片的不透明像素完全一致的 16×16 窗口个数（全幅逐位置扫描）。 */
  const tileWindows = (buffer: PixelBuffer, tileId: string): number => {
    const image = tileImage(atlas, tileId)!
    const indices = readImageIndices(atlas, image)
    let found = 0
    for (let py = 0; py + 16 <= buffer.height; py++) {
      for (let px = 0; px + 16 <= buffer.width; px++) {
        let sameWindow = true
        for (let ty = 0; ty < 16 && sameWindow; ty++) {
          for (let tx = 0; tx < 16 && sameWindow; tx++) {
            const want = palette[indices[ty * 16 + tx] as number] as Rgba
            if (want.a === 0) continue
            sameWindow = same(pixelAt(buffer, px + tx, py + ty), want)
          }
        }
        if (sameWindow) found++
      }
    }
    return found
  }

  it('广场开放区顶行最右一格画单片日历牌：逐像素正确、与公告栏隔着 x+3 一格；整幅全景恰好出现这一次，建筑内部画面（drawFloor）不画', () => {
    const [bulletinLeft, bulletinRight] = bulletinBoardCells(layout)
    // 宽 5 的广场：公告栏在 x+1、x+2，日历牌在 x+4，中间隔着 x+3 一格（那一格同时挨着公告栏右半与日历牌）
    expect(board).toEqual({ x: bulletinRight!.x + 2, y: bulletinLeft!.y })
    const blank = render(scene)
    expect(mismatches(blank, CALENDAR_BOARD_TILE, board.x, board.y)).toBe(0)
    expect(tileWindows(blank, CALENDAR_BOARD_TILE)).toBe(1)
    // 不随数据变：没有输入能让它换瓦片，同一场景两次渲染逐像素相同
    expect(bytesEqual(blank, render(scene))).toBe(true)
    // 建筑内部画面不画日历牌：整层视口全幅扫描零命中
    const floor = drawFloor({
      scene,
      floorId: layout.floorId,
      atlas,
      view: { width: layout.width * TILE_PX + 2 * PAD, height: layout.height * TILE_PX + 2 * PAD, scrollX: -PAD, scrollY: -PAD, scale: 1 },
      background: BACKGROUND
    })
    expect(tileWindows(floor, CALENDAR_BOARD_TILE)).toBe(0)
  })

  it('日历牌画在广场地面上并参与昼夜预混合：傍晚 / 夜晚按场景调色板混色，与地面同一口径', () => {
    for (const [phase, alpha] of [
      ['dusk', 0.28],
      ['night', 0.52]
    ] as const) {
      const tint = hexToRgba(phase === 'dusk' ? DAYLIGHT_COLORS.dusk : DAYLIGHT_COLORS.night)
      const buffer = renderAt(scene, phase, 'winter')
      expect(mixedMismatches(buffer, CALENDAR_BOARD_TILE, board.x, board.y, tint, alpha), phase).toBe(0)
    }
  })

  it('画在环境生物与小人之下：生物站到日历牌格上时盖住它', () => {
    const cat = scene.ambient.find((creature) => creature.species === 'cat')
    if (cat === undefined) throw new Error('场景里没有猫')
    const withCat = render(relocateCreatures(scene, { [cat.id]: board }))
    expect(imageMismatches(withCat, frameOf('cat', 0), board.x, board.y)).toBe(0)
    expect(tileWindows(withCat, CALENDAR_BOARD_TILE)).toBe(0)
  })

  it('放大两档仍对齐格子：日历牌瓦片在 2 倍视口里逐像素正确', () => {
    const zoomed = render(scene, {}, 2)
    expect(mismatches(zoomed, CALENDAR_BOARD_TILE, board.x, board.y, 2)).toBe(0)
  })
})

describe('draw-town > 农场路牌（pixel-town-farm-map）', () => {
  it('画在主路行最东格、叠在 town-path 之上，与场景瓦片一样参与夜晚预混合；放大两档仍对齐格子', () => {
    const sign = farmSignCell(DAY_LAYOUT)
    expect(sign).not.toBeNull()
    const at = sign as Cell
    expect(cellKind(DAY_LAYOUT, at.x, at.y)).toBe(CELL_CORRIDOR)
    const day = render(DAY_SCENE)
    tileAt(day, 'town-farm-sign', at.x, at.y)
    // 路牌透明处露出下层的道路瓦片：这一格既不是完整的路牌底色，也仍有 town-path 的不透明像素
    expect(mismatches(day, 'town-path', at.x, at.y)).toBeGreaterThan(0)
    const night = renderAt(DAY_SCENE, 'night', 'spring')
    expect(mixedMismatches(night, 'town-farm-sign', at.x, at.y, hexToRgba(DAYLIGHT_COLORS.night), 0.52)).toBe(0)
    expect(mismatches(night, 'town-farm-sign', at.x, at.y)).toBeGreaterThan(0)
    const zoomed = render(DAY_SCENE, {}, 2)
    expect(mismatches(zoomed, 'town-farm-sign', at.x, at.y, 2)).toBe(0)
  })
})

describe('draw-town > 小镇发展（pixel-town-development）', () => {
  // 环境生物会在草地 / 广场 / 道路上游走并盖住所在格；这里用去掉生物的同一场景核对项目瓦片（与地面取样用例同一惯例）
  const scene = withoutCreatures(makeScene(TWO_BLOCKS))
  const layout = layoutOf(scene)
  const area = layout.openArea
  const bottom = area.y + area.height - 1
  const road = layout.corridorRows[0] as { xFrom: number; xTo: number; y: number }
  const groundTiles = (total: number) => resolveProjectTiles(PROJECTS, layout, total).filter((item) => item.placement !== 'lamp-cells' && item.placement !== 'building-sign-rows')
  const cellKey = (cell: { x: number; y: number }): string => `${cell.x},${cell.y}`
  const farmSign = farmSignCell(layout)
  /** 叠画时下层瓦片在上层瓦片透明处的像素必须全部相符（上层不透明处盖住了下层，不比对）。 */
  const underMismatches = (buffer: PixelBuffer, coverTileId: string, underTileId: string, gx: number, gy: number): number => {
    const cover = tileImage(atlas, coverTileId)
    const under = tileImage(atlas, underTileId)
    if (cover === null || under === null) throw new Error('图集缺瓦片')
    const coverIdx = readImageIndices(atlas, cover)
    const underIdx = readImageIndices(atlas, under)
    let count = 0
    for (let i = 0; i < coverIdx.length; i += 1) {
      if ((palette[coverIdx[i] as number] as Rgba).a !== 0) continue
      const tx = i % cover.width
      const ty = Math.floor(i / cover.width)
      if (!same(pixelAt(buffer, PAD + gx * TILE_PX + tx, PAD + gy * TILE_PX + ty), palette[underIdx[i] as number] as Rgba)) count += 1
    }
    return count
  }

  it('不传 projects、空项目表与累计数 0 三者逐字节相同：只有静态社区告示牌落在广场顶行最左格（逐像素为 town-project-board，透明处仍是 town-plaza）', () => {
    const base = render(scene)
    expect(bytesEqual(base, render(scene, { projects: [] }))).toBe(true)
    expect(bytesEqual(base, render(scene, { projects: PROJECTS, totalCompleted: 0 }))).toBe(true)
    expect(bytesEqual(base, render(scene, { projects: PROJECTS, totalCompleted: -5 }))).toBe(true)
    const board = projectBoardCell(layout)
    expect(board).toEqual({ x: area.x, y: area.y })
    tileAt(base, 'town-project-board', board!.x, board!.y)
    // 告示牌透明处露出广场：该格 town-plaza 在告示牌透明处的像素全部相符
    expect(underMismatches(base, 'town-project-board', 'town-plaza', board!.x, board!.y)).toBe(0)
    expect(mismatches(base, 'town-project-board', area.x + 1, area.y)).toBeGreaterThan(0)
  })

  it('累计数 10 / 30 / 100 / 250：喷泉、石板、花坛、拱门按位置规则落在对应格，且每一档只改变新增项目的格', () => {
    const at0 = render(scene, { projects: PROJECTS, totalCompleted: 0 })
    const at10 = render(scene, { projects: PROJECTS, totalCompleted: 10 })
    for (const item of groundTiles(10)) tileAt(at10, item.tile, item.x, item.y)
    const fountain = { x: area.x + Math.floor((area.width - 1) / 2), y: bottom }
    expect(groundTiles(10).map((item) => cellKey(item))).toEqual([cellKey(fountain)])
    expect(diffCells(at0, at10)).toEqual([cellKey(fountain)])
    const at30 = render(scene, { projects: PROJECTS, totalCompleted: 30 })
    // 主路行最东格叠着农场路牌（画在石板之上）：该格改核对路牌，其余地面类项目瓦片逐像素核对
    const checkGround = (buffer: PixelBuffer, items: readonly { x: number; y: number; tile: string }[]): void => {
      // 同格叠画（如拱门盖石板）时只核对最上面那一片；被盖住的下层另由 underMismatches 在透明处核对
      const lastAt = new Map<string, number>()
      items.forEach((item, index) => lastAt.set(`${item.x},${item.y}`, index))
      items.forEach((item, index) => {
        if (lastAt.get(`${item.x},${item.y}`) !== index) return
        if (farmSign !== null && farmSign.x === item.x && farmSign.y === item.y) tileAt(buffer, 'town-farm-sign', item.x, item.y)
        else tileAt(buffer, item.tile, item.x, item.y)
      })
    }
    checkGround(at30, groundTiles(30))
    const slabs = groundTiles(30).filter((item) => item.placement === 'main-road-row')
    expect(slabs.length).toBeGreaterThan(2)
    expect(slabs.every((item) => item.tile === 'town-slab-straight' && item.y === road.y)).toBe(true)
    expect(slabs.some((item) => farmSign !== null && farmSign.x === item.x && farmSign.y === item.y)).toBe(true)
    // 石板盖住了原本的道路：石板不透明像素全部相符，而该格不再是完整的 town-path
    expect(mismatches(at30, 'town-slab-straight', slabs[0]!.x, slabs[0]!.y)).toBe(0)
    expect(mismatches(at30, 'town-path', slabs[0]!.x, slabs[0]!.y)).toBeGreaterThan(0)
    const at100 = render(scene, { projects: PROJECTS, totalCompleted: 100 })
    checkGround(at100, groundTiles(100))
    tileAt(at100, 'town-flowerbed', area.x, bottom)
    tileAt(at100, 'town-flowerbed', area.x + area.width - 1, bottom)
    const at250 = render(scene, { projects: PROJECTS, totalCompleted: 250 })
    checkGround(at250, groundTiles(250))
    tileAt(at250, 'town-arch-left', road.xFrom, road.y)
    tileAt(at250, 'town-arch-right', road.xFrom + 1, road.y)
    // 拱门盖在同格石板之上：拱门不透明像素相符，透明处露出的仍是石板（石板在拱门透明处的像素全部相符）
    expect(underMismatches(at250, 'town-arch-left', 'town-slab-straight', road.xFrom, road.y)).toBe(0)
    expect(underMismatches(at250, 'town-arch-right', 'town-slab-straight', road.xFrom + 1, road.y)).toBe(0)
    // 30 档同格只有石板：拱门的像素在该档不相符（证明拱门是 250 档新画的）
    expect(mismatches(at30, 'town-arch-left', road.xFrom, road.y)).toBeGreaterThan(0)
  })

  it('累计数 60：傍晚的路灯格换 town-lamp-lit，灯位数量不变、灯柱灯头保持原调色板、光晕仍在；未解锁时同格仍是 town-lamp', () => {
    const lamps = townLampCells(layout)
    expect(lamps.length).toBeGreaterThan(0)
    const duskLit = renderAt(scene, 'dusk', 'spring', { projects: PROJECTS, totalCompleted: 60 })
    // 对照取 59 档（已解锁喷泉与石板、未解锁路灯）：两幅只差路灯项目
    const duskBase = renderAt(scene, 'dusk', 'spring', { projects: PROJECTS, totalCompleted: 59 })
    const duskTint = hexToRgba(DAYLIGHT_COLORS.dusk)
    for (const lamp of lamps) {
      // 傍晚：灯柱与灯头保持原调色板，整格再叠光晕（与既有路灯同一口径：premix 原色 + lamp 色 × 中心透明度）
      expect(lampCellMismatches(duskLit, lamp.x, lamp.y, 'spring', duskTint, 0.28, true, 'town-lamp-lit'), `lamp-lit @${cellKey(lamp)}`).toBe(0)
      expect(lampCellMismatches(duskBase, lamp.x, lamp.y, 'spring', duskTint, 0.28, true, 'town-lamp'), `lamp @${cellKey(lamp)}`).toBe(0)
    }
    // 两幅只在路灯格不同（灯头 m → 7 / 4），光晕环（灯格四周）保持一致：灯格外一圈逐像素相同
    const changed = new Set(diffCells(duskBase, duskLit))
    for (const lamp of lamps) expect(changed.has(cellKey(lamp))).toBe(true)
    expect(changed.size).toBe(lamps.length)
    for (const lamp of lamps) {
      for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
        const ringX = PAD + (lamp.x + dx) * TILE_PX + 8
        const ringY = PAD + (lamp.y + dy) * TILE_PX + 8
        expect(same(pixelAt(duskBase, ringX, ringY), pixelAt(duskLit, ringX, ringY)), `glow ring ${cellKey(lamp)}+${dx},${dy}`).toBe(true)
      }
    }
    // 白天没有光晕：白天 60 档灯格仍逐像素为 town-lamp-lit
    for (const lamp of lamps) tileAt(renderAt(scene, 'day', 'spring', { projects: PROJECTS, totalCompleted: 60 }), 'town-lamp-lit', lamp.x, lamp.y)
  })

  it('累计数 150：每栋建筑门列正上方的屋顶行在屋顶之上叠 town-sign-gold（透明处露出屋顶），其余建筑格不变；不传 daylight 的无灯基线也画', () => {
    const at150 = render(scene, { projects: PROJECTS, totalCompleted: 150 })
    const at100 = render(scene, { projects: PROJECTS, totalCompleted: 100 })
    const changed = new Set(diffCells(at100, at150))
    const expected = new Set<string>()
    for (const room of layout.rooms) {
      const y = room.y + room.height - 3
      expected.add(cellKey({ x: room.door.x, y }))
      tileAt(at150, 'town-sign-gold', room.door.x, y)
      const roof = townRoofTile(buildingIndexMap(layout, scene).get(room.roomId) ?? 0)
      // sign-gold 透明处露出屋顶：屋顶瓦片在 sign-gold 透明处的像素全部相符
      expect(underMismatches(at150, 'town-sign-gold', townBuildingTile(room, room.door.x, y, roof, false) ?? roof, room.door.x, y)).toBe(0)
    }
    expect([...changed].sort()).toEqual([...expected].sort())
  })

  it('昼夜预混合：项目瓦片与告示牌和地面一起按 daylight 色预混合（傍晚 / 夜晚像素等于预混合后的瓦片）', () => {
    const at250 = render(scene, { projects: PROJECTS, totalCompleted: 250 })
    for (const [phase, alpha] of [['dusk', 0.28], ['night', 0.52]] as const) {
      const tint = hexToRgba(phase === 'dusk' ? DAYLIGHT_COLORS.dusk : DAYLIGHT_COLORS.night)
      const buffer = renderAt(scene, phase, 'spring', { projects: PROJECTS, totalCompleted: 250 })
      const board = projectBoardCell(layout)!
      expect(mixedMismatches(buffer, 'town-project-board', board.x, board.y, tint, alpha)).toBe(0)
      // 落在路灯光晕环内的格在预混合之后还会被光晕染暖（与环内树格同一惯例），这里只核对环外的项目瓦片
      const outsideRing = groundTiles(250).filter((item) => !LAMP_RING.has(cellKey(item)) && !(farmSign !== null && farmSign.x === item.x && farmSign.y === item.y))
      expect(outsideRing.length).toBeGreaterThan(0)
      for (const item of outsideRing) expect(mixedMismatches(buffer, item.tile, item.x, item.y, tint, alpha), `${item.tile}@${cellKey(item)}`).toBe(0)
      // 与白天相比这些格确实不同
      expect(diffCells(at250, buffer).length).toBeGreaterThan(0)
    }
  })

  it('建筑内部（drawFloor）不画任何项目瓦片与告示牌：传不传 projects 各楼层画面逐字节相同', () => {
    for (const [floorId, floorLayout] of scene.layouts) {
      const floorView = { width: floorLayout.width * TILE_PX, height: floorLayout.height * TILE_PX, scrollX: 0, scrollY: 0, scale: 1 }
      const base = drawFloor({ scene, floorId, atlas, view: floorView, background: BACKGROUND })
      // drawFloor 的输入类型没有 projects；这里证明它忽略该字段——用类型断言传入再多也不影响画面
      const withProjects = drawFloor({ scene, floorId, atlas, view: floorView, background: BACKGROUND, projects: PROJECTS, totalCompleted: 250 } as unknown as Parameters<typeof drawFloor>[0])
      expect(bytesEqual(base, withProjects), floorId).toBe(true)
    }
  })
})

describe('draw-town > 好感装饰（pixel-town-friendship）', () => {
  const full = withoutCreatures(makeScene({ ...TWO_BLOCKS, open: ['bot-o1', 'bot-o2'] }))
  const layout = layoutOf(full)
  const ten = new Map([['bot-o1', 10]])
  const cellsKey = (items: readonly { x: number; y: number }[]): string[] => items.map((item) => `${item.x},${item.y}`).sort()
  /** 家工位回调：与 openAreaSeat 同算法（函数参数按结构类型收窄）。 */
  const seatAt = (area: Parameters<typeof openAreaFriendshipDecorations>[0], index: number): Cell | null => openAreaSeat(area as FloorLayout, index)

  it('不传 friendship、传 undefined / null / 空表 / 0 心：与基线逐字节相同；Agent 与房间 Bot 的心数不在开放区画任何东西', () => {
    const base = render(full)
    for (const extra of [{}, { friendship: undefined }, { friendship: null }, { friendship: new Map() }, { friendship: new Map([['bot-o1', 0]]) }, { friendship: new Map([['bot-a1a', 10]]) }]) {
      expect(bytesEqual(base, render(full, extra as never)), JSON.stringify([...(extra.friendship as Map<string, number> | undefined)?.entries() ?? []])).toBe(true)
    }
  })

  it('开放区 Bot 10 心：按固定家工位画出五片装饰（逐像素为对应瓦片、全部落在 openArea 内），差异只落在装饰格；4 心只画盆栽与相框', () => {
    const base = render(full)
    const lit = render(full, { friendship: ten })
    expect(bytesEqual(base, lit)).toBe(false)
    const expected = openAreaFriendshipDecorations(layout, full.model.openMembers, ten, seatAt)
    expect(expected.map((item) => item.tile)).toEqual(['friend-plant', 'friend-frame', 'friend-lamp', 'friend-trophy', 'friend-rug'])
    // 地毯在工位本格、画在坐在工位上的村民帧之下（村民帧透明处露出地毯）：像素在下面「Bot 被委派进建筑」用例里核对
    for (const item of expected) {
      if (item.tile !== 'friend-rug') tileAt(lit, item.tile, item.x, item.y)
      expect(item.x >= layout.openArea.x && item.x < layout.openArea.x + layout.openArea.width && item.y >= layout.openArea.y && item.y < layout.openArea.y + layout.openArea.height, `${item.tile} 在开放区内`).toBe(true)
    }
    expect([...new Set(diffCells(base, lit))].sort()).toEqual(cellsKey(expected))
    const seat = openAreaSeat(layout, full.model.openMembers.indexOf('bot-o1'))
    expect(seat).not.toBeNull()
    expect(expected[0]).toMatchObject({ x: seat!.x, y: seat!.y + 2 })
    const four = new Map([['bot-o1', 4]])
    const partial = render(full, { friendship: four })
    expect([...new Set(diffCells(base, partial))].sort()).toEqual(cellsKey(openAreaFriendshipDecorations(layout, full.model.openMembers, four, seatAt)))
    expect(openAreaFriendshipDecorations(layout, full.model.openMembers, four, seatAt).map((item) => item.tile)).toEqual(['friend-plant', 'friend-frame'])
  })

  it('Bot 被委派进建筑（scene.bots 在别的房间）时装饰仍留在开放区家的工位旁；装饰参与昼夜预混合（傍晚像素等于预混合后的瓦片）', () => {
    const delegated = { ...full, bots: full.bots.map((bot) => (bot.botId === 'bot-o1' ? { ...bot, floorId: 'room-a1', cell: { x: 3, y: 2 } } : bot)) } as typeof full
    const base = render(delegated)
    const lit = render(delegated, { friendship: ten })
    const expected = openAreaFriendshipDecorations(layout, full.model.openMembers, ten, seatAt)
    for (const item of expected) tileAt(lit, item.tile, item.x, item.y)
    expect([...new Set(diffCells(base, lit))].sort()).toEqual(cellsKey(expected))
    const duskTint = hexToRgba(DAYLIGHT_COLORS.dusk)
    // 傍晚预混合在委派场景核对：工位上没有村民帧，五片装饰的像素都能比对
    const dusk = renderAt(delegated, 'dusk', 'spring', { friendship: ten })
    for (const item of expected) expect(mixedMismatches(dusk, item.tile, item.x, item.y, duskTint, 0.28), `${item.tile}@${item.x},${item.y}`).toBe(0)
  })
})

describe('draw-town > 信箱（pixel-town-daily-news）', () => {
  // 与公告栏 / 日历牌 / 社区告示牌同一惯例：用去掉环境生物的同一场景核对信箱瓦片
  const scene = withoutCreatures(makeScene(TWO_BLOCKS))
  const layout = layoutOf(scene)
  const mailbox = mailboxCell(layout) as Cell
  const key = `${mailbox.x},${mailbox.y}`
  /** 去掉两片信箱瓦片的图集副本：绘制遇到图集缺瓦片时跳过该格，得到「没有信箱」的对照画面。 */
  const noMailboxAtlas: Atlas = { ...atlas, tiles: atlas.tiles.filter((tile) => tile.id !== MAILBOX_TILE && tile.id !== MAILBOX_FLAG_TILE) }
  const renderWithoutMailbox = (subject: Scene = scene): PixelBuffer => drawTown({ scene: subject, atlas: noMailboxAtlas, view: view(layoutOf(subject)), background: BACKGROUND })
  /** 缓冲里与某片瓦片的不透明像素完全一致的 16×16 窗口个数（全幅逐位置扫描）。 */
  const tileWindows = (buffer: PixelBuffer, tileId: string): number => {
    const image = tileImage(atlas, tileId)
    const indices = image === null ? null : readImageIndices(atlas, image)
    if (image === null || indices === null) throw new Error(`图集没有瓦片 ${tileId}`)
    let found = 0
    for (let py = 0; py + 16 <= buffer.height; py++) {
      for (let px = 0; px + 16 <= buffer.width; px++) {
        let sameWindow = true
        for (let ty = 0; ty < 16 && sameWindow; ty++) {
          for (let tx = 0; tx < 16 && sameWindow; tx++) {
            const want = palette[indices[ty * 16 + tx] as number] as Rgba
            if (want.a === 0) continue
            sameWindow = same(pixelAt(buffer, px + tx, py + ty), want)
          }
        }
        if (sameWindow) found++
      }
    }
    return found
  }
  /** 叠画时下层瓦片在上层瓦片透明处的像素不相符数（上层不透明处盖住了下层，不比对）。 */
  const underMismatches = (buffer: PixelBuffer, coverTileId: string, underTileId: string): number => {
    const cover = tileImage(atlas, coverTileId)
    const under = tileImage(atlas, underTileId)
    if (cover === null || under === null) throw new Error('图集缺瓦片')
    const coverIdx = readImageIndices(atlas, cover)
    const underIdx = readImageIndices(atlas, under)
    let count = 0
    for (let i = 0; i < coverIdx.length; i += 1) {
      if ((palette[coverIdx[i] as number] as Rgba).a !== 0) continue
      const tx = i % cover.width
      const ty = Math.floor(i / cover.width)
      if (!same(pixelAt(buffer, PAD + mailbox.x * TILE_PX + tx, PAD + mailbox.y * TILE_PX + ty), palette[underIdx[i] as number] as Rgba)) count += 1
    }
    return count
  }
  /** 布局与场景里信箱绘制不该改动的部分：全部格的种类、开放区与房间包围盒、每个 Bot 的当前格。 */
  const snapshot = (subject: Scene): string => {
    const floor = layoutOf(subject)
    const cells: number[] = []
    for (let gy = 0; gy < floor.height; gy++) for (let gx = 0; gx < floor.width; gx++) cells.push(cellKind(floor, gx, gy))
    return JSON.stringify({ cells, openArea: floor.openArea, rooms: floor.rooms, corridorRows: floor.corridorRows, bots: subject.bots.map((bot) => [bot.botId, bot.cell, bot.floorId]) })
  }

  it('信箱在广场开放区顶行倒数第二格：缺省与 mailboxUnread=false 画 town-mailbox、true 画 town-mailbox-flag，逐像素等于瓦片的不透明像素，透明处露出 town-plaza', () => {
    expect(mailbox).toEqual({ x: layout.openArea.x + layout.openArea.width - 2, y: layout.openArea.y })
    // 宽 5 的广场：社区告示牌、公告栏两格、信箱、日历牌各占一格，互不重叠
    expect(projectBoardCell(layout)).not.toEqual(mailbox)
    expect(bulletinBoardCells(layout).some((at) => at.x === mailbox.x && at.y === mailbox.y)).toBe(false)
    expect(calendarBoardCells(layout).some((at) => at.x === mailbox.x && at.y === mailbox.y)).toBe(false)
    const blank = render(scene)
    expect(bytesEqual(blank, render(scene, { mailboxUnread: false }))).toBe(true)
    expect(bytesEqual(blank, render(scene, { mailboxUnread: undefined }))).toBe(true)
    tileAt(blank, MAILBOX_TILE, mailbox.x, mailbox.y)
    expect(underMismatches(blank, MAILBOX_TILE, 'town-plaza')).toBe(0)
    // 整幅全景信箱只出现一次，且没有红旗
    expect(tileWindows(blank, MAILBOX_TILE)).toBe(1)
    expect(tileWindows(blank, MAILBOX_FLAG_TILE)).toBe(0)
    const flagged = render(scene, { mailboxUnread: true })
    tileAt(flagged, MAILBOX_FLAG_TILE, mailbox.x, mailbox.y)
    expect(underMismatches(flagged, MAILBOX_FLAG_TILE, 'town-plaza')).toBe(0)
    expect(tileWindows(flagged, MAILBOX_FLAG_TILE)).toBe(1)
  })

  it('与没有信箱的对照画面只在信箱格不同（那一格在对照里是完整的 town-plaza）；普通与红旗两态的差异也只落在信箱格', () => {
    const without = renderWithoutMailbox()
    const blank = render(scene)
    expect(tileWindows(without, MAILBOX_TILE) + tileWindows(without, MAILBOX_FLAG_TILE)).toBe(0)
    tileAt(without, 'town-plaza', mailbox.x, mailbox.y)
    expect(diffCells(without, blank)).toEqual([key])
    expect(diffCount(without, blank, cellRect(mailbox))).toBeGreaterThan(0)
    const flagged = render(scene, { mailboxUnread: true })
    expect(diffCells(blank, flagged)).toEqual([key])
    expect(diffCount(blank, flagged, cellRect(mailbox))).toBe(25) // 红旗版比普通版多的恰是旗杆与旗帜的不透明像素
    // 2 倍放大仍对齐格子
    for (const [tileId, extra] of [[MAILBOX_TILE, {}], [MAILBOX_FLAG_TILE, { mailboxUnread: true }]] as const) {
      expect(mismatches(render(scene, extra, 2), tileId, mailbox.x, mailbox.y, 2)).toBe(0)
    }
  })

  it('不改场景与布局：渲染前后全部格的种类、开放区、走廊行、房间包围盒与每个 Bot 的当前格逐项相同', () => {
    const before = snapshot(scene)
    render(scene)
    render(scene, { mailboxUnread: true })
    renderAt(scene, 'night', 'winter', { mailboxUnread: true })
    expect(snapshot(scene)).toBe(before)
  })

  it('冲突的布局不画信箱：开放区宽 4 时 W-2 格与公告栏重叠，整幅扫描两片信箱瓦片零命中，画面与同一布局的无信箱对照逐字节相同', () => {
    const narrow: Scene = { ...scene, layouts: new Map([...scene.layouts].map(([id, floor]) => [id, { ...floor, openArea: { ...floor.openArea, width: 4 } }])) }
    expect(mailboxCell(layoutOf(narrow))).toBeNull()
    const buffer = render(narrow)
    expect(tileWindows(buffer, MAILBOX_TILE) + tileWindows(buffer, MAILBOX_FLAG_TILE)).toBe(0)
    expect(bytesEqual(buffer, renderWithoutMailbox(narrow))).toBe(true)
    const flagged = render(narrow, { mailboxUnread: true })
    expect(tileWindows(flagged, MAILBOX_FLAG_TILE)).toBe(0)
    expect(bytesEqual(flagged, renderWithoutMailbox(narrow))).toBe(true)
  })

  it('参与昼夜预混合：傍晚 / 夜晚两片信箱瓦片按场景调色板混色，与地面同一口径；建筑内部画面（drawFloor）不画信箱', () => {
    for (const [phase, alpha] of [
      ['dusk', 0.28],
      ['night', 0.52]
    ] as const) {
      const tint = hexToRgba(phase === 'dusk' ? DAYLIGHT_COLORS.dusk : DAYLIGHT_COLORS.night)
      expect(mixedMismatches(renderAt(scene, phase, 'winter'), MAILBOX_TILE, mailbox.x, mailbox.y, tint, alpha), phase).toBe(0)
      expect(mixedMismatches(renderAt(scene, phase, 'winter', { mailboxUnread: true }), MAILBOX_FLAG_TILE, mailbox.x, mailbox.y, tint, alpha), phase).toBe(0)
    }
    const floor = drawFloor({ scene, floorId: layout.floorId, atlas, view: view(layout), background: BACKGROUND })
    expect(tileWindows(floor, MAILBOX_TILE) + tileWindows(floor, MAILBOX_FLAG_TILE)).toBe(0)
  })
})
