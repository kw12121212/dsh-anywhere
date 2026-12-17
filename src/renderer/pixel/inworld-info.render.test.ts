// 建筑内部信息面板图形层的渲染测试（electron-office-inworld-info t2）：用仓库根的真实图集与场景规格（测试在 node 里跑，经非字面量的动态 import 读文件）。
// 断言面板图形画进房间内部缓冲、同一夹具的小镇全景缓冲零 status.done 进度像素、不传信息层时缓冲逐字节不变、
// 面板画在家具之上小人之下、几何不碰工位桌与显示器、图集缺槽位时跳过不报错。
import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas, type Rgba } from '../../main/scene/atlas'
import type { FloorLayout, RoomBox } from '../../main/scene/layout'
import { buildScene, type Scene } from '../../main/scene/scene'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import type { PixelBuffer } from './blit'
import { drawFloor, placeRoomFurniture, type DrawFloorInput, TILE_PX } from './draw-floor'
import { drawTown } from './draw-town'
import { computeInworldPanels, INWORLD_PALETTE_SLOTS, toInworldDrawLayer, type InworldPanel, type InworldRect } from './inworld-info'

const { atlas, spec, drawTownSource } = await loadFixture()
const BACKGROUND: Rgba = { r: 6, g: 7, b: 15, a: 255 }
/** 视口四周留白（物理像素）：世界源像素 (wx, wy) 落在缓冲 (PAD + (wx − originX)×scale, …)。 */
const PAD = 16
const SCALE = 4
const DONE: Rgba = atlas.paletteByName.get(INWORLD_PALETTE_SLOTS.done)?.rgba as Rgba
const PANEL: Rgba = atlas.paletteByName.get(INWORLD_PALETTE_SLOTS.panel)?.rgba as Rgba
const BORDER: Rgba = atlas.paletteByName.get(INWORLD_PALETTE_SLOTS.border)?.rgba as Rgba

async function loadFixture(): Promise<{ atlas: Atlas; spec: SceneSpec; drawTownSource: string }> {
  const fs = (await import('node:fs' as string)) as { readFileSync(path: URL): Uint8Array }
  const root = new URL('../../../', import.meta.url)
  const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
  return {
    atlas: parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))),
    spec: parseSceneSpec(text('testdata/pixel-office/scene-spec.json')),
    drawTownSource: text('src/renderer/pixel/draw-town.ts')
  }
}

/** 两成员房间：Bot a、b 坐在工位上（首帧场景）。 */
const state = {
  mainBotIds: [] as string[],
  sections: [{ id: 'sec-a', name: 'Block A' }],
  rooms: [{ id: 'room-1', name: 'Room 1', members: ['bot-a', 'bot-b'], sectionId: 'sec-a', sessionId: 'room-1' }],
  bots: ['bot-a', 'bot-b'].map((id) => ({ id, name: `Bot ${id}`, sectionId: null, sessionId: id, role: '' })),
  agents: []
}
const scene: Scene = buildScene(spec, atlas, state, null, null, 0)
const layout: FloorLayout = scene.layouts.values().next().value as FloorLayout
const room: RoomBox = layout.rooms.find((box) => box.roomId === 'room-1') as RoomBox
const floorId: string = scene.model.roomById.get('room-1')?.floorId ?? layout.floorId

/** 带进度的房间数据：4 条开放任务（3 条 + 溢出 1）、2 条待办（1 已完成）、两阶段群目标（1 已完成 1 进行中）、两成员都有工具。 */
const ROOM_RAW = {
  id: 'room-1',
  tasks: {
    t1: { id: 't1', botId: 'bot-a', goal: 'Write docs', status: 'active', startedAt: 1 },
    t2: { id: 't2', botId: 'bot-b', goal: 'Review PR', status: 'review', startedAt: 2 },
    t3: { id: 't3', botId: 'bot-a', goal: 'Fix build', status: 'blocked', startedAt: 3 },
    t4: { id: 't4', botId: 'bot-b', goal: 'Ship release', status: 'active', startedAt: 4 }
  },
  todos: [
    { id: 'd1', text: 'done item', done: true, createdAt: 1 },
    { id: 'o1', text: 'open item', done: false, createdAt: 2 }
  ],
  goal: { title: 'Ship', status: 'active', current: 's2', stages: [
    { id: 's1', title: 'Design', status: 'done' },
    { id: 's2', title: 'Build', status: 'active' }
  ] }
}
const WORK = { rooms: { 'room-1': [{ botId: 'bot-a', tool: 'cargo' }] }, bots: { 'bot-a': { tool: 'bash' }, 'bot-b': { tool: 'git' } } }

// 视口：房间包围盒外留 PAD，scale 倍；镜头与之一致，整间房都在舞台内
const originX = room.x * TILE_PX
const originY = room.y * TILE_PX
const bufferWidth = PAD * 2 + room.width * TILE_PX * SCALE
const bufferHeight = PAD * 2 + room.height * TILE_PX * SCALE
// 世界源像素 (originX, originY) 落在缓冲 (PAD, PAD)：滚动偏移是物理像素，镜头按 CSS 倍数（scale / dpr，dpr 取 1）换算
const view = { width: bufferWidth, height: bufferHeight, scrollX: originX * SCALE - PAD, scrollY: originY * SCALE - PAD, scale: SCALE }
const camera = { x: originX - PAD / SCALE, y: originY - PAD / SCALE, scale: SCALE }

function panelsOf(sc: Scene = scene): InworldPanel[] {
  return computeInworldPanels({ level: 'room', roomId: 'room-1', layout, scene: sc, camera, view: { cssW: bufferWidth, cssH: bufferHeight, dpr: 1 }, frame: atlas.characterFrame, roomRaw: ROOM_RAW, work: WORK })
}
const panels = panelsOf()
const byKind = <K extends InworldPanel['kind']>(kind: K): Extract<InworldPanel, { readonly kind: K }> => {
  const found = panels.find((panel) => panel.kind === kind)
  if (found === undefined) throw new Error(`missing ${kind}`)
  return found as Extract<InworldPanel, { readonly kind: K }>
}

const draw = (over: Partial<DrawFloorInput> = {}): PixelBuffer =>
  drawFloor({ scene, floorId, atlas, view, background: BACKGROUND, ...over })

// —— 像素比对助手 ——

const pixelAt = (buffer: PixelBuffer, x: number, y: number): Rgba => {
  const o = (y * buffer.width + x) * 4
  return { r: buffer.data[o] as number, g: buffer.data[o + 1] as number, b: buffer.data[o + 2] as number, a: buffer.data[o + 3] as number }
}
const same = (a: Rgba, b: Rgba): boolean => a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a
/** 世界源像素 (wx, wy) 落在缓冲里的物理像素坐标（scale 倍下取该源像素的第一个物理像素）。 */
const bufferX = (wx: number): number => PAD + (wx - originX) * SCALE
const bufferY = (wy: number): number => PAD + (wy - originY) * SCALE
const pixelOf = (buffer: PixelBuffer, wx: number, wy: number): Rgba => pixelAt(buffer, bufferX(wx), bufferY(wy))
/** 缓冲里等于某颜色的像素数（可限定在世界源像素矩形内）。 */
function countColour(buffer: PixelBuffer, colour: Rgba, rect?: InworldRect): number {
  let count = 0
  const x0 = rect === undefined ? 0 : Math.max(0, bufferX(rect.x))
  const y0 = rect === undefined ? 0 : Math.max(0, bufferY(rect.y))
  const x1 = rect === undefined ? buffer.width : Math.min(buffer.width, bufferX(rect.x + rect.width))
  const y1 = rect === undefined ? buffer.height : Math.min(buffer.height, bufferY(rect.y + rect.height))
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (same(pixelAt(buffer, x, y), colour)) count++
  return count
}
/** 两幅同尺寸缓冲不相符的像素坐标。 */
function diffPixels(a: PixelBuffer, b: PixelBuffer): [number, number][] {
  expect([a.width, a.height, b.width, b.height]).toEqual([a.width, a.height, a.width, a.height])
  const out: [number, number][] = []
  for (let y = 0; y < a.height; y++) for (let x = 0; x < a.width; x++) if (!same(pixelAt(a, x, y), pixelAt(b, x, y))) out.push([x, y])
  return out
}
/** 两幅缓冲逐字节相同（渲染层 tsconfig 不带 node 类型，不用 Buffer）。 */
function sameBytes(a: PixelBuffer, b: PixelBuffer): boolean {
  if (a.width !== b.width || a.height !== b.height || a.data.length !== b.data.length) return false
  for (let i = 0; i < a.data.length; i += 1) if (a.data[i] !== b.data[i]) return false
  return true
}
const intersects = (a: InworldRect, b: InworldRect): boolean => a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

describe('inworld-info.render > 房间内部缓冲的面板图形', () => {
  it('带进度夹具：房间内部缓冲出现 status.done 面板图形（已完成待办的勾选与已完成阶段分段），面板底盖在家具瓦片之上', () => {
    expect(panels.map((panel) => panel.kind)).toEqual(expect.arrayContaining(['whiteboard', 'sticky-wall', 'goal-bar', 'monitor']))
    expect(panels.every((panel) => panel.textVisible)).toBe(true)
    const base = draw()
    const withLayer = draw({ inworld: toInworldDrawLayer(panels) })
    // 夹具里没有已完成状态的 Bot；便签墙与绿植的家具瓦片本身就用了 status.done 这个调色板色，所以只断言「相对基线新增」
    expect(scene.bots.every((bot) => bot.status !== 'done')).toBe(true)
    expect(countColour(withLayer, DONE)).toBeGreaterThan(countColour(base, DONE))
    // 新增的已完成色只落在便签墙（已完成待办的勾选）与目标条（已完成阶段分段）的面板矩形里
    expect(countColour(withLayer, DONE, byKind('sticky-wall').rect)).toBeGreaterThan(countColour(base, DONE, byKind('sticky-wall').rect))
    expect(countColour(withLayer, DONE, byKind('goal-bar').rect)).toBeGreaterThan(countColour(base, DONE, byKind('goal-bar').rect))
    for (const kind of ['whiteboard', 'monitor'] as const) {
      expect(countColour(withLayer, DONE, byKind(kind).rect)).toBe(0)
      expect(countColour(base, DONE, byKind(kind).rect)).toBe(0)
    }
    // 面板底与边框：面板矩形左上角是边框色，往里一源像素是面板底色
    const whiteboard = byKind('whiteboard').rect
    expect(same(pixelOf(withLayer, whiteboard.x, whiteboard.y), BORDER)).toBe(true)
    expect(same(pixelOf(withLayer, whiteboard.x + 1, whiteboard.y + 1), PANEL)).toBe(true)
    // 家具之上：面板矩形内原白板瓦片的像素被改画（与不带信息层的缓冲有差异），显示器面板只画在显示器下方一行
    expect(diffPixels(base, withLayer).length).toBeGreaterThan(0)
  })

  it('差异只落在面板矩形内；不传 inworld（缺省、undefined、null、空层）时缓冲与不传时逐字节一致', () => {
    const base = draw()
    const layer = toInworldDrawLayer(panels)
    const withLayer = draw({ inworld: layer })
    const changed = diffPixels(base, withLayer)
    expect(changed.length).toBeGreaterThan(0)
    // 每个变化的物理像素都落在某块面板的世界源像素矩形内
    const inside = (x: number, y: number): boolean =>
      panels.some((panel) => {
        const wx = originX + (x - PAD) / SCALE
        const wy = originY + (y - PAD) / SCALE
        return wx >= panel.rect.x && wx < panel.rect.x + panel.rect.width && wy >= panel.rect.y && wy < panel.rect.y + panel.rect.height
      })
    expect(changed.filter(([x, y]) => !inside(x, y))).toEqual([])
    // 缺省与三种「没有信息」的写法都不画一笔
    for (const empty of [undefined, null, { marks: [] }]) {
      const buffer = draw({ inworld: empty as DrawFloorInput['inworld'] })
      expect(sameBytes(buffer, base)).toBe(true)
    }
    expect(sameBytes(draw(), base)).toBe(true)
  })

  it('面板画在小人之下：访客站进白板格时，白板面板矩形里的小人身体像素是角色帧的，不被面板底盖住；该面板不再显示文字', () => {
    const whiteboard = byKind('whiteboard').rect
    const visitorCell = { x: whiteboard.x / TILE_PX, y: whiteboard.y / TILE_PX }
    const visitor: Scene = { ...scene, bots: scene.bots.map((bot) => (bot.botId === 'bot-b' ? { ...bot, cell: visitorCell, currentRoomId: 'room-1' } : bot)) }
    const visitorPanels = panelsOf(visitor)
    const visited = visitorPanels.find((panel) => panel.kind === 'whiteboard')
    expect(visited?.textVisible).toBe(false)
    expect(visitorPanels.find((panel) => panel.kind === 'goal-bar')?.textVisible).toBe(true)
    // 信息层（色块）不随避让变化：两幅缓冲里面板画的图形相同，差别只来自多出来的小人
    expect(toInworldDrawLayer(visitorPanels).marks).toEqual(toInworldDrawLayer(panels).marks)
    const without = draw({ inworld: toInworldDrawLayer(panels) })
    const withVisitor = draw({ scene: visitor, inworld: toInworldDrawLayer(visitorPanels) })
    // 没有访客时，白板面板矩形内只有面板自己的色块颜色；有访客后矩形里出现不属于面板色块的颜色，即角色帧盖在面板之上
    const inside = (rect: InworldRect): [number, number][] => {
      const out: [number, number][] = []
      for (let y = Math.max(0, bufferY(rect.y)); y < Math.min(without.height, bufferY(rect.y + rect.height)); y++) {
        for (let x = Math.max(0, bufferX(rect.x)); x < Math.min(without.width, bufferX(rect.x + rect.width)); x++) out.push([x, y])
      }
      return out
    }
    const rect = byKind('whiteboard').rect
    const panelColours = new Set(inside(rect).map(([x, y]) => JSON.stringify(pixelAt(without, x, y))))
    const foreign = inside(rect).filter(([x, y]) => !panelColours.has(JSON.stringify(pixelAt(withVisitor, x, y))))
    expect(foreign.length).toBeGreaterThan(0)
    // 面板矩形之外（房间其余部分）两幅缓冲只在访客原来站的工位附近不同：面板图形没有被挪动或改画
    expect(diffPixels(without, withVisitor).length).toBeGreaterThan(foreign.length)
  })
})

describe('inworld-info.render > 小镇全景、几何与降级', () => {
  it('同一夹具的小镇全景缓冲零 status.done 进度像素；drawTown 不接收信息层（源码不引用 inworld）', () => {
    const width = layout.width * TILE_PX * 2 + PAD * 2
    const height = layout.height * TILE_PX * 2 + PAD * 2
    const town = drawTown({ scene, atlas, view: { width, height, scrollX: -PAD, scrollY: -PAD, scale: 2 }, background: BACKGROUND })
    expect(countColour(town, DONE)).toBe(0)
    expect(drawTownSource).not.toMatch(/inworld/)
    // 小镇全景与 Bot 私聊都不产出面板
    expect(computeInworldPanels({ level: 'overview', roomId: null, layout, scene, camera, view: { cssW: 800, cssH: 500, dpr: 1 }, roomRaw: ROOM_RAW, work: WORK })).toEqual([])
    expect(computeInworldPanels({ level: 'room', roomId: 'bot-a', layout, scene, camera, view: { cssW: 800, cssH: 500, dpr: 1 }, roomRaw: ROOM_RAW, work: WORK })).toEqual([])
  })

  it('真实布局下：三块顶行面板各只盖住自己那一格家具瓦片，显示器面板不压任何家具（工位桌、显示器、沙发、绿植）', () => {
    const furniture = placeRoomFurniture(room)
    const cellOf = (x: number, y: number): InworldRect => ({ x: x * TILE_PX, y: y * TILE_PX, width: TILE_PX, height: TILE_PX })
    const ownTile: Partial<Record<InworldPanel['kind'], string>> = { 'whiteboard': 'whiteboard', 'goal-bar': 'goal-bar', 'sticky-wall': 'sticky-wall' }
    for (const panel of panels) {
      const hit = furniture.filter((item) => intersects(cellOf(item.x, item.y), panel.rect))
      const own = ownTile[panel.kind]
      if (own === undefined) expect(hit.map((item) => item.id)).toEqual([])
      else expect(hit.filter((item) => item.id !== own)).toEqual([])
      expect(panel.rect.height).toBeLessThanOrEqual(32)
    }
    // 显示器面板确实在该座位显示器的正下方一格
    for (const panel of panels.filter((p) => p.kind === 'monitor')) {
      const seat = room.seats.find((s) => s.botId === panel.botId) as { x: number; y: number }
      expect(panel.rect).toEqual({ x: (seat.x + 1) * TILE_PX, y: (seat.y + 2) * TILE_PX, width: TILE_PX, height: 12 })
    }
  })

  it('图集缺某个调色板槽位时跳过对应的色块、不报错：没有 status.done 槽位的图集画不出进度色，面板底与边框照常', () => {
    const slim: Atlas = { ...atlas, paletteByName: new Map([...atlas.paletteByName].filter(([name]) => name !== INWORLD_PALETTE_SLOTS.done)) }
    const buffer = drawFloor({ scene, floorId, atlas: slim, view, background: BACKGROUND, inworld: toInworldDrawLayer(panels) })
    // 面板矩形内没有任何已完成色：面板底盖住了便签墙瓦片自带的绿色，而勾选与阶段分段因缺槽位画不出来；面板底与边框照常
    expect(countColour(buffer, DONE, byKind('sticky-wall').rect)).toBe(0)
    expect(countColour(buffer, DONE, byKind('goal-bar').rect)).toBe(0)
    expect(countColour(buffer, DONE)).toBe(countColour(draw(), DONE) - 96)
    expect(countColour(buffer, PANEL, byKind('sticky-wall').rect)).toBeGreaterThan(0)
  })
})
