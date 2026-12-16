// 小镇全景绘制的纯逻辑测试（pixel-town-map t1）：往 PixelBuffer 里画小镇，按瓦片像素逐格比对。
// 覆盖地面（草地 / 道路 / 广场与杂草哈希）、建筑 3/4 俯视外观（屋顶、窗行、门立面，南北同向）与屋顶奇偶、
// 有人工作亮窗、等待处理「!」、广场工位家具、建筑包围盒内无室内家具与进度像素、全镇室外小人与状态图标、
// 跨街区首拍插值、减少动态效果、建筑高亮框与整数倍放大。
import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas, readImageIndices, tileImage } from '../../main/scene/atlas'
import { CELL_CORRIDOR, CELL_OPEN_FLOOR, cellKind, type Cell, type FloorLayout, type RoomBox } from '../../main/scene/layout'
import { buildScene, type Scene } from '../../main/scene/scene'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import type { PixelBuffer, Rgba } from './blit'
import { placeOpenAreaFurniture, placeRoomFurniture, TILE_PX } from './draw-floor'
import { drawTown } from './draw-town'
import { buildingIndexMap, townAlertCell, workingRoomIds } from './town'

const { atlas, spec } = await loadTownFixture()
const palette = atlas.palette.map((p) => p.rgba)
const BACKGROUND: Rgba = { r: 6, g: 7, b: 15, a: 255 }
/** 视口四周留白（物理像素）：世界格 (gx, gy) 落在缓冲 (PAD + gx×16, PAD + gy×16)，顶行「!」所在的第 −1 行也在缓冲内。 */
const PAD = 32

/**
 * 仓库根的真实图集与场景规格（测试在 node 里跑）。渲染层 tsconfig 不带 node 类型，也不 import main 侧的 testkit，
 * 所以经非字面量的动态 import 读文件：类型上只当它是「读出字节的函数」。
 */
async function loadTownFixture(): Promise<{ atlas: Atlas; spec: SceneSpec }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return {
    atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))),
    spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json'))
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

describe('draw-town > 地面与广场', () => {
  it('道路画 town-path、广场开放区画 town-plaza、其余格草地并按 (x*7+y*13) 哈希取杂草变体；第 −1 行留给「!」，是底色', () => {
    const scene = makeScene(TWO_BLOCKS)
    const layout = layoutOf(scene)
    const buffer = render(scene)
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
          tileAt(buffer, 'town-path', gx, gy)
          roads++
        } else if (kind === CELL_OPEN_FLOOR) {
          tileAt(buffer, 'town-plaza', gx, gy)
          plaza++
        } else {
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
    const zoomed = render(scene, {}, 2)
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
