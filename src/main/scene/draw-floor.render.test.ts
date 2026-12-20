// 位图直写与楼层绘制的纯逻辑测试（electron-office-readonly-shell t4）。
// blit 部分用最小合成图集验证直写规则；draw-floor 用真实图集与 scene-core 的真实夹具，
// 断言画面里确实画出了瓦片与小人（不是空缓冲），并锁定可见区域裁剪与整数倍放大。
// 家具层（electron-office-scene-furniture）：用真实图集逐像素核对七种家具瓦片、层级、门格、开放工位区、省略顺序、缺瓦片容错，以及有人坐着时座位正下方的工位桌与右侧显示器不被角色帧遮挡。
// 悬停高亮（electron-office-scene-hit-targets）：高亮框只出现在目标矩形边缘的两圈像素上，框内外其余像素与不高亮时逐字节相同。
// 放在 node 侧（src/main/scene）：它经 testkit 读真实文件；被测对象是 src/renderer/pixel 的纯逻辑，
// 渲染层自身保持无 node 依赖。
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { type Atlas, readImageIndices, resolveRgba, tileImage } from './atlas'
import { CELL_VOID, encodeLayout, isWalkable, openAreaSeat, type FloorLayout, type Rect, type RoomBox } from './layout'
import { buildScene, parsePreviousScene, type Scene } from './scene'
import { envelopeValue, fixturePath, loadAtlas, loadSceneSpec } from './testkit'
import { blitRect, chooseScale, createBuffer } from '../../renderer/pixel/blit'
import { type DrawFloorInput, drawFloor, firstFrame, frameCountOf, type Highlight, placeOpenAreaFurniture, placeRoomFurniture, resolvePart, SPRITE_BODY } from '../../renderer/pixel/draw-floor'

const OPAQUE = { r: 10, g: 20, b: 30, a: 255 }
const RED = { r: 255, g: 0, b: 0, a: 255 }
const GREEN = { r: 0, g: 255, b: 0, a: 255 }
const CLEAR = { r: 0, g: 0, b: 0, a: 0 }

function pixel(buf: ReturnType<typeof createBuffer>, x: number, y: number): { r: number; g: number; b: number; a: number } {
  const o = (y * buf.width + x) * 4
  return { r: buf.data[o], g: buf.data[o + 1], b: buf.data[o + 2], a: buf.data[o + 3] }
}

describe('blit > 调色板索引原始位图直写 ImageData', () => {
  it('每个源格铺满 scale × scale 块，关闭插值（整数倍放大）', () => {
    // 2×2 源位图：索引 1 红、2 绿
    const source = new Uint8Array([1, 2, 2, 1])
    const palette = [CLEAR, RED, GREEN]
    const buf = createBuffer(4, 4, OPAQUE)
    blitRect(buf, { source, sourceWidth: 2, sourceHeight: 2, sourceX: 0, sourceY: 0, width: 2, height: 2, destX: 0, destY: 0, scale: 2, palette })
    // 2 倍：每格 2×2 像素，颜色非红即绿——没有插值出来的中间色
    expect(pixel(buf, 0, 0)).toEqual(RED)
    expect(pixel(buf, 1, 0)).toEqual(RED)
    expect(pixel(buf, 2, 0)).toEqual(GREEN)
    expect(pixel(buf, 1, 1)).toEqual(RED)
    expect(pixel(buf, 3, 3)).toEqual(RED)
  })

  it('透明索引不画（保留缓冲底色）', () => {
    const source = new Uint8Array([0, 1])
    const buf = createBuffer(2, 1, OPAQUE)
    blitRect(buf, { source, sourceWidth: 2, sourceHeight: 1, sourceX: 0, sourceY: 0, width: 2, height: 1, destX: 0, destY: 0, scale: 1, palette: [CLEAR, RED] })
    expect(pixel(buf, 0, 0)).toEqual(OPAQUE)
    expect(pixel(buf, 1, 0)).toEqual(RED)
  })

  it('越界部分静默丢弃（视口裁剪成立）', () => {
    const source = new Uint8Array([1, 1, 1, 1])
    const buf = createBuffer(2, 2, OPAQUE)
    // 落点 (-1,-1) 的 2×2：只有源格 (1,1) 落到缓冲内 (0,0)，其余三格都落在缓冲外被丢弃
    blitRect(buf, { source, sourceWidth: 2, sourceHeight: 2, sourceX: 0, sourceY: 0, width: 2, height: 2, destX: -1, destY: -1, scale: 1, palette: [CLEAR, RED] })
    expect(pixel(buf, 0, 0)).toEqual(RED)
    for (const [x, y] of [[1, 0], [0, 1], [1, 1]]) {
      expect(pixel(buf, x, y)).toEqual(OPAQUE)
    }
    // 更远的越界：整幅落在缓冲右下方之外，一个像素都不画
    const far = createBuffer(2, 2, OPAQUE)
    blitRect(far, { source, sourceWidth: 2, sourceHeight: 2, sourceX: 0, sourceY: 0, width: 2, height: 2, destX: 5, destY: 5, scale: 1, palette: [CLEAR, RED] })
    expect(countNonBackground(far, OPAQUE)).toBe(0)
  })

  it('scale 不是正整数时抛错（整数倍放大不模糊的硬约束）', () => {
    const buf = createBuffer(1, 1, OPAQUE)
    expect(() => blitRect(buf, { source: new Uint8Array([1]), sourceWidth: 1, sourceHeight: 1, sourceX: 0, sourceY: 0, width: 1, height: 1, destX: 0, destY: 0, scale: 1.5, palette: [CLEAR, RED] })).toThrow(/positive integer/)
    expect(() => blitRect(buf, { source: new Uint8Array([1]), sourceWidth: 1, sourceHeight: 1, sourceX: 0, sourceY: 0, width: 1, height: 1, destX: 0, destY: 0, scale: 0, palette: [CLEAR, RED] })).toThrow(/positive integer/)
  })

  it('chooseScale 选不超过视口的最大整数倍，至少为 1', () => {
    expect(chooseScale(320, 180, 1000, 700)).toBe(3)
    expect(chooseScale(320, 180, 100, 100)).toBe(1)
    expect(chooseScale(320, 180, 1280, 720)).toBe(4)
  })
})

describe('draw-floor > 用真实图集画楼层', () => {
  const atlas = loadAtlas()
  const spec = loadSceneSpec()
  const scene = buildScene(spec, atlas, envelopeValue(fixturePath('simple-packing', 'state')), envelopeValue(fixturePath('simple-packing', 'live')), null, 0)

  it('画面不是空的：外墙、内部、门、道路与广场瓦片都画进了缓冲，小镇范围外保持底色', () => {
    const layout = scene.layouts.get('sec-alpha') ?? [...scene.layouts.values()][0]
    const floorId = layout.floorId
    const cell = 16
    const buf = drawFloor({ scene, floorId, atlas, view: { width: layout.width * cell, height: layout.height * cell, scrollX: 0, scrollY: 0, scale: 1 }, background: CLEAR })
    // 小镇地图（simple-packing：广场 5×6、两栋 7×8 的建筑、主路行 8 格共 150 格）上每个非范围外的格都画满 16×16，
    // 范围外的 71 格保持底色；小人、状态图标与家具都叠在已画的格里，不改变非底色像素数。
    const drawn = countNonBackground(buf, CLEAR)
    const paintedCells = layout.cells.reduce((total, kind) => total + (kind === CELL_VOID ? 0 : 1), 0)
    expect(paintedCells).toBe(150)
    expect(layout.width * layout.height).toBe(221)
    expect(drawn).toBe(paintedCells * cell * cell)
    // 墙、地板、走廊各自取到的瓦片颜色在画面里存在（不是整片单色）
    const colors = new Set<string>()
    for (let i = 0; i < buf.data.length; i += 4) {
      if (buf.data[i + 3] !== 0) colors.add(`${buf.data[i]},${buf.data[i + 1]},${buf.data[i + 2]}`)
    }
    expect(colors.size).toBeGreaterThan(4)
  })

  it('整数倍放大：2 倍下每个源像素铺成 2×2 同色块', () => {
    const layout = [...scene.layouts.values()][0]
    const one = drawFloor({ scene, floorId: layout.floorId, atlas, view: { width: layout.width * 16, height: layout.height * 16, scrollX: 0, scrollY: 0, scale: 1 }, background: CLEAR })
    const two = drawFloor({ scene, floorId: layout.floorId, atlas, view: { width: layout.width * 32, height: layout.height * 32, scrollX: 0, scrollY: 0, scale: 2 }, background: CLEAR })
    // 2 倍画面的 (2x,2y)、(2x+1,2y)、(2x,2y+1)、(2x+1,2y+1) 四个像素与 1 倍的 (x,y) 同色
    for (const [x, y] of [[3, 3], [20, 10], [40, 25]] as const) {
      const c = pixel(one, x, y)
      expect(pixel(two, 2 * x, 2 * y)).toEqual(c)
      expect(pixel(two, 2 * x + 1, 2 * y)).toEqual(c)
      expect(pixel(two, 2 * x, 2 * y + 1)).toEqual(c)
      expect(pixel(two, 2 * x + 1, 2 * y + 1)).toEqual(c)
    }
  })

  it('可见区域裁剪：滚动后只画落在视口里的内容，视口外全是底色', () => {
    const layout = [...scene.layouts.values()][0]
    const cell = 16
    // 视口只有左上 16×16，滚到楼层右下角之外：整块视口都应是底色
    const far = drawFloor({ scene, floorId: layout.floorId, atlas, view: { width: cell, height: cell, scrollX: layout.width * cell + 100, scrollY: layout.height * cell + 100, scale: 1 }, background: OPAQUE })
    expect(countNonBackground(far, OPAQUE)).toBe(0)
  })

  it('小人按帧清单叠层合成：部件图像存在且按外观解析占位符', () => {
    const bot = scene.bots[0]
    const appearance = scene.appearanceOf(bot.botId)
    const frame = firstFrame(atlas, 'idle', 'down')
    expect(frame).not.toBeNull()
    const slots = atlas.layouts.get(frame?.layout ?? '') ?? []
    expect(slots.length).toBeGreaterThan(0)
    for (const slot of slots) {
      const partId = resolvePart(slot, frame?.resolvedDir ?? 'down', appearance)
      if (partId === null) continue // 需要道具而外观没有：不画
      expect(atlas.images.has(partId)).toBe(true) // 解析出的部件图像必须真实存在
    }
    // 需要道具但外观没有道具的槽位被跳过
    const needsProp = slots.find((s) => s.requires?.prop === true)
    if (needsProp !== undefined && appearance.prop === null) {
      expect(resolvePart(needsProp, 'down', appearance)).toBeNull()
    }
  })
})

describe('draw-floor > 动画时钟：按动画相位取帧与格间位移（electron-office-animation-clock）', () => {
  const atlas = loadAtlas()
  const spec = loadSceneSpec()

  function diff(a: ReturnType<typeof createBuffer>, b: ReturnType<typeof createBuffer>): number {
    expect(a.width).toBe(b.width)
    expect(a.height).toBe(b.height)
    let n = 0
    for (let i = 0; i < a.data.length; i += 4) {
      if (a.data[i] !== b.data[i] || a.data[i + 1] !== b.data[i + 1] || a.data[i + 2] !== b.data[i + 2] || a.data[i + 3] !== b.data[i + 3]) n++
    }
    return n
  }

  /** 把场景里某个小人换成给定记录（其余成员与方法原样保留），用来构造「上一拍」或「目标格」的对照画面。 */
  function withBot(scene: Scene, botId: string, patch: Record<string, unknown>): Scene {
    return { ...scene, bots: scene.bots.map((b) => (b.botId === botId ? ({ ...b, ...patch } as typeof b) : b)) }
  }

  it('同一 Bot 在动画相位 0 与 1 的画面不同、quiet 下相同：状态帧按动画相位轮播，静态态恒为首帧', () => {
    const scene = buildScene(spec, atlas, envelopeValue(fixturePath('simple-packing', 'state')), envelopeValue(fixturePath('simple-packing', 'live')), null, 0)
    const layout = [...scene.layouts.values()][0]
    const floorId = layout.floorId
    const draw = (over: Partial<DrawFloorInput>): ReturnType<typeof createBuffer> =>
      drawFloor({ scene, floorId, atlas, view: { width: layout.width * 16, height: layout.height * 16, scrollX: 0, scrollY: 0, scale: 1 }, background: CLEAR, ...over })
    // 画面里确有处于多帧状态动画（帧清单 stateAnims 对应动作的帧数大于 1）的小人，否则下面的「不同」无从成立
    const multiFrame = scene.bots.filter((b) => {
      const anim = atlas.derivation.stateAnims[b.status]
      return b.floorId === floorId && anim !== undefined && frameCountOf(atlas, anim, b.facing) > 1
    })
    expect(multiFrame.length).toBeGreaterThan(0)
    const phase0 = draw({ animPhase: 0 })
    const phase1 = draw({ animPhase: 1 })
    expect(diff(phase0, phase1)).toBeGreaterThan(0)
    // quiet（团队偏好 motion 为 quiet）与 reducedMotion：两个相位画面相同，恒为首帧
    const quiet0 = draw({ animPhase: 0, quiet: true })
    const quiet1 = draw({ animPhase: 1, quiet: true })
    expect(diff(quiet0, quiet1)).toBe(0)
    expect(diff(draw({ animPhase: 1, reducedMotion: true }), quiet1)).toBe(0)
  })

  /** 跨街区委派夹具在带上一场景时 Bot 沿道路逐格走：取一个走动中、上一拍格与当前格不同的小人。 */
  function walkingScene() {
    const fixture = 'cross-block-delegation'
    const previous = parsePreviousScene(JSON.parse(readFileSync(fixturePath(fixture, 'previous-scene'), 'utf8')))
    const state = envelopeValue(fixturePath(fixture, 'state'))
    const live = envelopeValue(fixturePath(fixture, 'live'))
    let found: { scene: Scene; botId: string; prevCell: { x: number; y: number }; targetCell: { x: number; y: number }; floorId: string } | null = null
    for (const tick of [1, 2, 3, 4, 5, 6]) {
      const scene = buildScene(spec, atlas, state, live, previous, tick)
      for (const bot of scene.bots) {
        const before = previous?.bots.find((p) => p.botId === bot.botId)?.cell
        if (bot.moving && bot.cell !== null && bot.targetCell !== null && before !== undefined && before !== null && (before.x !== bot.cell.x || before.y !== bot.cell.y)) {
          found = { scene, botId: bot.botId, prevCell: before, targetCell: bot.targetCell, floorId: bot.floorId }
          break
        }
      }
      if (found !== null) break
    }
    expect(found, '夹具里应有一个走动中且上一拍格与当前格不同的小人').not.toBeNull()
    return found!
  }

  it('走动插值的落点在两格之间且到达时对齐格坐标', () => {
    const { scene, botId, prevCell, floorId } = walkingScene()
    const layout = scene.layouts.get(floorId) ?? [...scene.layouts.values()][0]
    const paint = (over: Partial<DrawFloorInput>): ReturnType<typeof createBuffer> =>
      drawFloor({ scene, floorId: floorId, atlas, view: { width: layout.width * 16, height: layout.height * 16, scrollX: 0, scrollY: 0, scale: 1 }, background: CLEAR, ...over })
    // 上一拍场景：同一小人在上一格、尚未走动
    const prevScene = withBot(scene, botId, { cell: prevCell, moving: false })
    const start = paint({ prevScene, stepProgress: 0 })
    const middle = paint({ prevScene, stepProgress: 0.5 })
    const arrive = paint({ prevScene, stepProgress: 1 })
    // 起点、中点、终点两两不同：中点的落点在两格之间
    expect(diff(start, arrive)).toBeGreaterThan(0)
    expect(diff(start, middle)).toBeGreaterThan(0)
    expect(diff(middle, arrive)).toBeGreaterThan(0)
    // 到达时对齐格坐标：进度 1 与没有上一拍（首帧不插值）的画面逐像素相同
    expect(diff(arrive, paint({ prevScene: null }))).toBe(0)
    expect(diff(arrive, paint({ prevScene: null, stepProgress: 0 }))).toBe(0)
    // 跨层切换不插值：上一拍的楼层不同时偏移为 0
    expect(diff(paint({ prevScene: { ...prevScene, bots: prevScene.bots.map((b) => (b.botId === botId ? { ...b, floorId: 'other-floor' } : b)) }, stepProgress: 0 }), arrive)).toBe(0)
  })

  it('quiet 或 reducedMotion 下走动中的 Bot 画在目标格（不逐格移动、不插值）', () => {
    const { scene, botId, targetCell, floorId } = walkingScene()
    const layout = scene.layouts.get(floorId) ?? [...scene.layouts.values()][0]
    const paint = (s: Scene, over: Partial<DrawFloorInput>): ReturnType<typeof createBuffer> =>
      drawFloor({ scene: s, floorId, atlas, view: { width: layout.width * 16, height: layout.height * 16, scrollX: 0, scrollY: 0, scale: 1 }, background: CLEAR, ...over })
    // 对照：同一小人作为静态小人直接站在目标格
    const standing = withBot(scene, botId, { cell: targetCell, moving: false })
    const expected = paint(standing, {})
    const prevScene = withBot(scene, botId, { cell: scene.bots.find((b) => b.botId === botId)?.cell, moving: false })
    for (const flag of [{ quiet: true }, { reducedMotion: true }]) {
      // 无论节拍进度与上一拍场景如何，静态态下都直接画在目标格
      expect(diff(paint(scene, { ...flag, prevScene, stepProgress: 0 }), expected)).toBe(0)
      expect(diff(paint(scene, { ...flag, prevScene, stepProgress: 0.5 }), expected)).toBe(0)
    }
  })
})

function countNonBackground(buf: ReturnType<typeof createBuffer>, bg: { r: number; g: number; b: number; a: number }): number {
  let n = 0
  for (let i = 0; i < buf.data.length; i += 4) {
    if (buf.data[i] !== bg.r || buf.data[i + 1] !== bg.g || buf.data[i + 2] !== bg.b || buf.data[i + 3] !== bg.a) n++
  }
  return n
}

type Buffer = ReturnType<typeof createBuffer>
type Cell = { x: number; y: number }
const TILE = 16

/** 楼层格 (gx, gy) 内 (col, row) 处的像素。 */
function cellPixel(buf: Buffer, gx: number, gy: number, col: number, row: number): { r: number; g: number; b: number; a: number } {
  return pixel(buf, gx * TILE + col, gy * TILE + row)
}

function sameColour(a: { r: number; g: number; b: number; a: number }, b: { r: number; g: number; b: number; a: number }): boolean {
  return a.r === b.r && a.g === b.g && a.b === b.b && a.a === b.a
}

/** 同一格依次叠画的瓦片合成后的调色板下标（后画的覆盖先画的，0 为透明）。 */
function compositeIndices(atlas: Atlas, tiles: readonly string[]): Uint8Array {
  const indices = new Uint8Array(TILE * TILE)
  for (const id of tiles) {
    const image = tileImage(atlas, id)
    if (image === null) continue
    const source = readImageIndices(atlas, image)
    for (let i = 0; i < source.length; i++) if (source[i] !== 0) indices[i] = source[i] as number
  }
  return indices
}

/**
 * 逐像素断言格内画的是给定瓦片叠画后的样子：家具不透明处等于家具的调色板色，透明处露出同一格的地板瓦片像素。
 * tiles 为空时断言整格只有地板（requirePainted 为 false）。
 */
function expectCellPainted(atlas: Atlas, buf: Buffer, gx: number, gy: number, tiles: readonly string[], requirePainted = true): void {
  const want = compositeIndices(atlas, tiles)
  const floor = tileImage(atlas, 'floor')
  expect(floor).not.toBeNull()
  const floorIndices = readImageIndices(atlas, floor as NonNullable<ReturnType<typeof tileImage>>)
  let painted = 0
  for (let row = 0; row < TILE; row++) {
    for (let col = 0; col < TILE; col++) {
      const index = want[row * TILE + col] as number
      if (index !== 0) painted++
      const shown = index !== 0 ? index : (floorIndices[row * TILE + col] as number)
      expect(cellPixel(buf, gx, gy, col, row), `${tiles.join('+') || '地板'} @(${gx},${gy}) 像素 (${col},${row})`).toEqual(resolveRgba(atlas, shown))
    }
  }
  if (requirePainted) expect(painted).toBeGreaterThan(0)
}

/** 家具不透明像素中画面与家具调色板色一致的个数（被小人盖住的不计）。 */
function countFurniturePixels(atlas: Atlas, buf: Buffer, gx: number, gy: number, tiles: readonly string[]): { matched: number; total: number } {
  const want = compositeIndices(atlas, tiles)
  let matched = 0
  let total = 0
  for (let row = 0; row < TILE; row++) {
    for (let col = 0; col < TILE; col++) {
      const index = want[row * TILE + col] as number
      if (index === 0) continue
      total++
      if (sameColour(cellPixel(buf, gx, gy, col, row), resolveRgba(atlas, index))) matched++
    }
  }
  return { matched, total }
}

/** 两幅画面在同一格内不同的像素个数。 */
function cellDiff(a: Buffer, b: Buffer, gx: number, gy: number): number {
  let n = 0
  for (let row = 0; row < TILE; row++) {
    for (let col = 0; col < TILE; col++) if (!sameColour(cellPixel(a, gx, gy, col, row), cellPixel(b, gx, gy, col, row))) n++
  }
  return n
}

/** 手工构造一间房（异常布局用）：包围盒按内部矩形四周各加一道外墙。 */
function roomBox(interior: Rect, door: Cell, seats: readonly { botId: string; x: number; y: number }[]): RoomBox {
  return { roomId: 'probe-room', x: interior.x - 1, y: interior.y - 1, width: interior.width + 2, height: interior.height + 2, interior, door, seats }
}

describe('draw-floor > 家具层：七种家具瓦片画在瓦片层之上、小人层之下（electron-office-scene-furniture）', () => {
  const atlas = loadAtlas()
  const spec = loadSceneSpec()
  const scene = buildScene(spec, atlas, envelopeValue(fixturePath('simple-packing', 'state')), envelopeValue(fixturePath('simple-packing', 'live')), null, 0)
  const layout = [...scene.layouts.values()][0]
  const floorId = layout.floorId
  const view = { width: layout.width * TILE, height: layout.height * TILE, scrollX: 0, scrollY: 0, scale: 1 }
  /** bare：去掉全部小人与 Agent 的对照画面，用来逐像素核对家具本身；默认是带小人的正常画面。 */
  const paint = (over: Partial<DrawFloorInput> = {}, bare = false): Buffer =>
    drawFloor({ scene: bare ? { ...scene, bots: [], agents: [] } : scene, floorId, atlas, view, background: CLEAR, ...over })
  /** 一个座位的工位桌与显示器：[相对座位格的 x 偏移, 瓦片 id]，两件都在座位正下方一行。 */
  const SEAT_PIECES: readonly (readonly [number, string])[] = [[0, 'desk'], [1, 'monitor']]

  it('七种家具瓦片在真实图集与夹具房间里确实画出：摆放坐标符合规则，格内像素逐个等于瓦片的调色板色', () => {
    const bare = paint({}, true)
    expect(layout.rooms.length).toBeGreaterThanOrEqual(2)
    const everyTile = new Set<string>()
    const usedCells = new Set<string>()
    for (const room of layout.rooms) {
      const placed = placeRoomFurniture(room)
      const single = (id: string): { x: number; y: number; tiles: readonly string[] } | undefined => placed.find((item) => item.id === id)
      const { x: ix, y: iy } = room.interior
      // 左上白板、右上便签墙、右下绿植、左下沙发、目标条在门同列的内部顶行
      expect(single('whiteboard')).toMatchObject({ x: ix, y: iy, tiles: ['whiteboard'] })
      expect(single('sticky-wall')).toMatchObject({ x: ix + room.interior.width - 1, y: iy, tiles: ['sticky-wall'] })
      expect(single('plant')).toMatchObject({ x: ix + room.interior.width - 1, y: iy + room.interior.height - 1, tiles: ['plant'] })
      expect(single('sofa')).toMatchObject({ x: ix, y: iy + room.interior.height - 1, tiles: ['sofa'] })
      expect(single('goal-bar')).toMatchObject({ x: room.door.x, y: iy, tiles: ['goal-bar'] })
      // 每个工位格正下方一格工位桌、桌右侧一格显示器（先桌后显示器）
      expect(placed.filter((item) => item.id === 'seat-desk').map((item) => [item.x, item.y, ...item.tiles])).toEqual(
        room.seats.flatMap((seat) => SEAT_PIECES.map(([dx, tile]) => [seat.x + dx, seat.y + 1, tile]))
      )
      for (const item of placed) {
        // 一件家具占一格、画一块瓦片，同一格不落两件
        expect(item.tiles).toHaveLength(1)
        const key = `${item.x},${item.y}`
        expect(usedCells.has(key), `格 (${item.x},${item.y}) 只落一件家具`).toBe(false)
        usedCells.add(key)
        expectCellPainted(atlas, bare, item.x, item.y, item.tiles)
        everyTile.add(item.tiles[0] as string)
      }
    }
    expect([...everyTile].sort()).toEqual(['desk', 'goal-bar', 'monitor', 'plant', 'sofa', 'sticky-wall', 'whiteboard'])
  })

  it('层级：家具盖在地板瓦片之上、画在小人层之下——首排小人的角色帧盖住内部顶行家具的少量像素而自己完整画出，工位桌、显示器与底行沙发、绿植不被遮挡', () => {
    const bare = paint({}, true)
    const full = paint()
    let partlyCovered = 0
    for (const room of layout.rooms) {
      const whiteboard = placeRoomFurniture(room).find((item) => item.id === 'whiteboard') as { x: number; y: number }
      // 白板不透明处的像素与「只画地板」不同：家具确实盖在瓦片层之上
      const want = compositeIndices(atlas, ['whiteboard'])
      const floorIndices = readImageIndices(atlas, tileImage(atlas, 'floor') as NonNullable<ReturnType<typeof tileImage>>)
      let overFloor = 0
      for (let row = 0; row < TILE; row++) {
        for (let col = 0; col < TILE; col++) {
          const index = want[row * TILE + col] as number
          if (index !== 0 && !sameColour(cellPixel(bare, whiteboard.x, whiteboard.y, col, row), resolveRgba(atlas, floorIndices[row * TILE + col] as number))) overFloor++
        }
      }
      expect(overFloor).toBeGreaterThan(0)
      // 小人层在家具之上：坐在首排工位的小人，角色帧向上伸出两格盖到内部顶行，目标条与便签墙靠近工位的一侧被盖住少量像素
      //（实测 simple-packing：目标条 106/112、便签墙 247/256 可见），这里只锁住「至少有一件被盖住一部分」与「每件仍大部分可见」，不锁具体张数
      for (const item of placeRoomFurniture(room)) {
        if (item.y !== room.interior.y) continue
        const c = countFurniturePixels(atlas, full, item.x, item.y, item.tiles)
        expect(c.matched).toBeGreaterThan(0)
        expect(c.matched * 10, `${item.tiles[0]} 大部分可见`).toBeGreaterThanOrEqual(c.total * 9)
        if (c.matched < c.total) partlyCovered++
      }
      // 小人自己完整画出：每个工位格上，带小人的画面与不带小人的画面不同
      for (const seat of room.seats) expect(cellDiff(full, bare, seat.x, seat.y)).toBeGreaterThan(0)
      // 工位桌与显示器在座位正下方一行、沙发与绿植在底行，都不在任何小人的帧范围内：带小人与不带小人的画面在这些格逐像素相同
      for (const item of placeRoomFurniture(room)) {
        if (item.id !== 'seat-desk' && item.id !== 'sofa' && item.id !== 'plant') continue
        expect(cellDiff(full, bare, item.x, item.y)).toBe(0)
        const c = countFurniturePixels(atlas, full, item.x, item.y, item.tiles)
        expect(c.matched).toBe(c.total)
      }
    }
    expect(partlyCovered, '内部顶行至少一件家具被角色帧盖住一部分').toBeGreaterThanOrEqual(2)
  })

  it('有人坐着的工位：座位正下方一格的工位桌与桌右侧一格的显示器全部像素照常可见，不被角色帧与头顶状态图标遮挡', () => {
    const full = paint()
    const bare = paint({}, true)
    // 房间（simple-packing）：每个工位都坐着一个小人——角色帧 32×48 站在工位格上，只向上伸出工位格上方两格
    const roomSeats: Cell[] = []
    for (const room of layout.rooms) {
      for (const seat of room.seats) {
        expect(scene.bots.some((bot) => bot.floorId === floorId && bot.cell !== null && bot.cell.x === seat.x && bot.cell.y === seat.y), `${seat.botId} 坐在工位 (${seat.x},${seat.y})`).toBe(true)
        roomSeats.push({ x: seat.x, y: seat.y })
      }
    }
    // 开放工位区（agent-sprite）：四个座位上都站着小人——三个 Bot 加一个 Agent
    const openScene = buildScene(spec, atlas, envelopeValue(fixturePath('agent-sprite', 'state')), envelopeValue(fixturePath('agent-sprite', 'live')), null, 0)
    const openLayout = openScene.layouts.get(openScene.model.openFloorId) as typeof layout
    const openView = { width: openLayout.width * TILE, height: openLayout.height * TILE, scrollX: 0, scrollY: 0, scale: 1 }
    const openSeats: Cell[] = []
    for (let index = 0; index < openLayout.openSeatCount; index++) {
      const seat = openAreaSeat(openLayout, index)
      expect(seat).not.toBeNull()
      const { x, y } = seat as Cell
      expect([...openScene.bots, ...openScene.agents].some((who) => who.floorId === openLayout.floorId && who.cell !== null && who.cell.x === x && who.cell.y === y), `开放区座位 (${x},${y}) 上有小人`).toBe(true)
      openSeats.push({ x, y })
    }
    const openFull = drawFloor({ scene: openScene, floorId: openLayout.floorId, atlas, view: openView, background: CLEAR })
    const openBare = drawFloor({ scene: { ...openScene, bots: [], agents: [] }, floorId: openLayout.floorId, atlas, view: openView, background: CLEAR })
    for (const [buf, ref, seats] of [[full, bare, roomSeats], [openFull, openBare, openSeats]] as const) {
      for (const seat of seats) {
        // 工位格上确实画着小人：下面的可见性断言不是在空画面上空过
        expect(cellDiff(buf, ref, seat.x, seat.y)).toBeGreaterThan(0)
        for (const [dx, tile] of SEAT_PIECES) {
          const c = countFurniturePixels(atlas, buf, seat.x + dx, seat.y + 1, [tile])
          expect(c.total, `${tile} 的不透明像素`).toBeGreaterThan(0)
          expect(c.matched, `${tile} @(${seat.x + dx},${seat.y + 1}) 被遮挡`).toBe(c.total)
        }
      }
    }
  })

  it('门格保持门瓦片像素，家具不落在门格上', () => {
    const bare = paint({}, true)
    const door = tileImage(atlas, 'door') as NonNullable<ReturnType<typeof tileImage>>
    const doorIndices = readImageIndices(atlas, door)
    for (const room of layout.rooms) {
      const placed = placeRoomFurniture(room)
      expect(placed.some((item) => item.x === room.door.x && item.y === room.door.y)).toBe(false)
      for (let row = 0; row < TILE; row++) {
        for (let col = 0; col < TILE; col++) {
          const index = doorIndices[row * TILE + col] as number
          if (index !== 0) expect(cellPixel(bare, room.door.x, room.door.y, col, row), `门格 (${col},${row})`).toEqual(resolveRgba(atlas, index))
        }
      }
    }
  })

  it('开放工位区：每个开放区座位正下方一格画工位桌、桌右侧一格画显示器，开放区其余格只有地板，没有房间专属家具', () => {
    const openScene = buildScene(spec, atlas, envelopeValue(fixturePath('agent-sprite', 'state')), envelopeValue(fixturePath('agent-sprite', 'live')), null, 0)
    const openLayout = openScene.layouts.get(openScene.model.openFloorId) as typeof layout
    const area = openLayout.openArea as Rect
    expect(openLayout.rooms).toHaveLength(0)
    expect(openLayout.openSeatCount).toBeGreaterThan(0)
    const seats = Array.from({ length: openLayout.openSeatCount }, (_, index) => openAreaSeat(openLayout, index)).filter((seat): seat is Cell => seat !== null)
    const placed = placeOpenAreaFurniture(openLayout)
    expect(placed.map((item) => [item.x, item.y, ...item.tiles])).toEqual(seats.flatMap((seat) => SEAT_PIECES.map(([dx, tile]) => [seat.x + dx, seat.y + 1, tile])))
    for (const item of placed) {
      expect(item.id).toBe('open-seat-desk')
      expect(inRectCell(item.x, item.y, area)).toBe(true)
    }
    const bare = drawFloor({ scene: { ...openScene, bots: [], agents: [] }, floorId: openLayout.floorId, atlas, view: { width: openLayout.width * TILE, height: openLayout.height * TILE, scrollX: 0, scrollY: 0, scale: 1 }, background: CLEAR })
    for (const item of placed) expectCellPainted(atlas, bare, item.x, item.y, item.tiles)
    // 开放区内其余格逐像素只有地板：没有白板、便签墙、目标条、沙发、绿植
    for (let gy = area.y; gy < area.y + area.height; gy++) {
      for (let gx = area.x; gx < area.x + area.width; gx++) {
        if (placed.some((item) => item.x === gx && item.y === gy)) continue
        expectCellPainted(atlas, bare, gx, gy, [], false)
      }
    }
    // 显示器越出开放区右边界：这一对整对跳过，工位桌也不画
    const clipped = placeOpenAreaFurniture({ ...openLayout, openSeatCount: 1, openArea: { x: area.x, y: area.y, width: 2, height: area.height } })
    expect(clipped).toEqual([])
  })

  it('小房间与异常房间：放不下时按 白板、显示器与工位桌、便签墙、目标条、沙发、绿植 顺序省略，落定的家具都在内部且不在门格', () => {
    const seat = (botId: string, x: number, y: number) => ({ botId, x, y })
    const list = (room: RoomBox) => placeRoomFurniture(room).map((item) => [item.id, item.x, item.y, ...item.tiles])
    // 标准房间（内部 5×6，两个工位在 (2,2)、(4,2)）：七件全放，顺序即优先级；每个工位正下方一格工位桌、桌右侧一格显示器
    const standard = roomBox({ x: 1, y: 1, width: 5, height: 6 }, { x: 3, y: 7 }, [seat('b1', 2, 2), seat('b2', 4, 2)])
    expect(list(standard)).toEqual([
      ['plant', 5, 6, 'plant'],
      ['sofa', 1, 6, 'sofa'],
      ['goal-bar', 3, 1, 'goal-bar'],
      ['sticky-wall', 5, 1, 'sticky-wall'],
      ['seat-desk', 2, 3, 'desk'],
      ['seat-desk', 3, 3, 'monitor'],
      ['seat-desk', 4, 3, 'desk'],
      ['seat-desk', 5, 3, 'monitor'],
      ['whiteboard', 1, 1, 'whiteboard']
    ])
    // 两排工位（内部 5×11，行步长 5）：每排的工位桌落在本排座位正下方一行，不压下一排小人与底行沙发、绿植
    const twoRows = roomBox({ x: 1, y: 1, width: 5, height: 11 }, { x: 3, y: 12 }, [seat('b1', 2, 2), seat('b2', 4, 2), seat('b3', 2, 7), seat('b4', 4, 7)])
    expect(list(twoRows)).toEqual([
      ['plant', 5, 11, 'plant'],
      ['sofa', 1, 11, 'sofa'],
      ['goal-bar', 3, 1, 'goal-bar'],
      ['sticky-wall', 5, 1, 'sticky-wall'],
      ['seat-desk', 2, 3, 'desk'],
      ['seat-desk', 3, 3, 'monitor'],
      ['seat-desk', 4, 3, 'desk'],
      ['seat-desk', 5, 3, 'monitor'],
      ['seat-desk', 2, 8, 'desk'],
      ['seat-desk', 3, 8, 'monitor'],
      ['seat-desk', 4, 8, 'desk'],
      ['seat-desk', 5, 8, 'monitor'],
      ['whiteboard', 1, 1, 'whiteboard']
    ])
    // 内部只有 1×1：只有优先级最高的绿植被保留
    expect(placeRoomFurniture(roomBox({ x: 1, y: 1, width: 1, height: 1 }, { x: 1, y: 2 }, [seat('b1', 1, 1)])).map((item) => item.id)).toEqual(['plant'])
    // 内部 2×1、门在内部之外：目标条越界省略，便签墙与白板被占用省略
    expect(placeRoomFurniture(roomBox({ x: 1, y: 1, width: 2, height: 1 }, { x: 9, y: 9 }, [])).map((item) => [item.id, item.x, item.y])).toEqual([
      ['plant', 2, 1],
      ['sofa', 1, 1]
    ])
    // 门格在内部：目标条与便签墙的目标格正好是门格，按规则不落门格而省略
    expect(placeRoomFurniture(roomBox({ x: 1, y: 1, width: 3, height: 3 }, { x: 3, y: 1 }, [])).map((item) => [item.id, item.x, item.y])).toEqual([
      ['plant', 3, 3],
      ['sofa', 1, 3],
      ['whiteboard', 1, 1]
    ])
    // 拥挤房间（内部 5×6）：b1 的一对两格都可用而落定；b2 的显示器越出内部右边界，整对省略（它的工位桌格空着也不占）；
    // b3 的显示器格已被 b1 的工位桌占用，整对省略
    const crowded = roomBox({ x: 1, y: 1, width: 5, height: 6 }, { x: 3, y: 7 }, [seat('b1', 3, 2), seat('b2', 5, 2), seat('b3', 2, 2)])
    expect(list(crowded).filter(([id]) => id === 'seat-desk')).toEqual([
      ['seat-desk', 3, 3, 'desk'],
      ['seat-desk', 4, 3, 'monitor']
    ])
    // 工位桌格正好是门格：这一对整对省略，目标条仍画在门同列的内部顶行
    expect(list(roomBox({ x: 1, y: 1, width: 5, height: 6 }, { x: 2, y: 3 }, [seat('b1', 2, 2), seat('b2', 4, 2)]))).toEqual([
      ['plant', 5, 6, 'plant'],
      ['sofa', 1, 6, 'sofa'],
      ['goal-bar', 2, 1, 'goal-bar'],
      ['sticky-wall', 5, 1, 'sticky-wall'],
      ['seat-desk', 4, 3, 'desk'],
      ['seat-desk', 5, 3, 'monitor'],
      ['whiteboard', 1, 1, 'whiteboard']
    ])
    // 显示器格被更高优先级的绿植占用（内部 5×3，绿植在右下）：整对省略
    expect(list(roomBox({ x: 1, y: 1, width: 5, height: 3 }, { x: 3, y: 4 }, [seat('b1', 2, 2), seat('b2', 4, 2)]))).toEqual([
      ['plant', 5, 3, 'plant'],
      ['sofa', 1, 3, 'sofa'],
      ['goal-bar', 3, 1, 'goal-bar'],
      ['sticky-wall', 5, 1, 'sticky-wall'],
      ['seat-desk', 2, 3, 'desk'],
      ['seat-desk', 3, 3, 'monitor'],
      ['whiteboard', 1, 1, 'whiteboard']
    ])
    // 工位格不在内部：这一对整对省略
    expect(placeRoomFurniture(roomBox({ x: 1, y: 1, width: 5, height: 6 }, { x: 3, y: 7 }, [seat('out', 20, 2)])).map((item) => item.id)).toEqual(['plant', 'sofa', 'goal-bar', 'sticky-wall', 'whiteboard'])
    // 落定的家具都在内部矩形内且不等于门格，同一格不落两件
    for (const room of [standard, twoRows, crowded]) {
      const used = new Set<string>()
      for (const item of placeRoomFurniture(room)) {
        expect(inRectCell(item.x, item.y, room.interior)).toBe(true)
        expect(item.x === room.door.x && item.y === room.door.y).toBe(false)
        expect(used.has(`${item.x},${item.y}`)).toBe(false)
        used.add(`${item.x},${item.y}`)
      }
    }
    // 画异常房间的楼层不报错
    const odd = drawFloor({ scene: { ...scene, layouts: new Map([[floorId, { ...layout, rooms: [roomBox({ x: 1, y: 1, width: 1, height: 1 }, { x: 1, y: 2 }, [])] }]]) }, floorId, atlas, view, background: CLEAR })
    expect(countNonBackground(odd, CLEAR)).toBeGreaterThan(0)
  })

  it('图集缺某家具瓦片时跳过不报错，其余家具照常绘制', () => {
    const withoutTile = (id: string): Atlas => ({ ...atlas, tiles: atlas.tiles.filter((tile) => tile.id !== id) })
    const room = layout.rooms[0]
    const whiteboard = placeRoomFurniture(room).find((item) => item.id === 'whiteboard') as Cell
    const seat = room.seats[0]
    // 缺工位桌：工位桌那一格只有地板，显示器与白板照常
    const noDesk = drawFloor({ scene: { ...scene, bots: [], agents: [] }, floorId, atlas: withoutTile('desk'), view, background: CLEAR })
    expectCellPainted(atlas, noDesk, seat.x, seat.y + 1, [], false)
    expectCellPainted(atlas, noDesk, seat.x + 1, seat.y + 1, ['monitor'])
    expectCellPainted(atlas, noDesk, whiteboard.x, whiteboard.y, ['whiteboard'])
    // 缺显示器：显示器那一格只有地板，工位桌照常
    const noMonitor = drawFloor({ scene: { ...scene, bots: [], agents: [] }, floorId, atlas: withoutTile('monitor'), view, background: CLEAR })
    expectCellPainted(atlas, noMonitor, seat.x, seat.y + 1, ['desk'])
    expectCellPainted(atlas, noMonitor, seat.x + 1, seat.y + 1, [], false)
    // 缺绿植：绿植格只有地板，白板照常
    const plant = placeRoomFurniture(room).find((item) => item.id === 'plant') as Cell
    const noPlant = drawFloor({ scene: { ...scene, bots: [], agents: [] }, floorId, atlas: withoutTile('plant'), view, background: CLEAR })
    expectCellPainted(atlas, noPlant, plant.x, plant.y, [], false)
    expectCellPainted(atlas, noPlant, whiteboard.x, whiteboard.y, ['whiteboard'])
  })

  it('绘制不改场景数据：布局格、工位、可走性与调用前一致', () => {
    const encodedBefore = encodeLayout(layout)
    const cellsBefore = layout.cells.slice()
    const walkableBefore: boolean[] = []
    for (let gy = 0; gy < layout.height; gy++) for (let gx = 0; gx < layout.width; gx++) walkableBefore.push(isWalkable(layout, gx, gy))
    const botsBefore = JSON.stringify(scene.bots.map((bot) => [bot.botId, bot.cell, bot.targetCell]))
    paint()
    expect(layout.cells.length === cellsBefore.length && layout.cells.every((value, index) => value === cellsBefore[index])).toBe(true)
    expect(encodeLayout(layout)).toEqual(encodedBefore)
    const walkableAfter: boolean[] = []
    for (let gy = 0; gy < layout.height; gy++) for (let gx = 0; gx < layout.width; gx++) walkableAfter.push(isWalkable(layout, gx, gy))
    expect(walkableAfter).toEqual(walkableBefore)
    expect(JSON.stringify(scene.bots.map((bot) => [bot.botId, bot.cell, bot.targetCell]))).toBe(botsBefore)
  })
})

function inRectCell(x: number, y: number, rect: Rect): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
}

/** 两幅画面里不同的像素坐标（按行优先顺序）。 */
function diffPixels(a: Buffer, b: Buffer): [number, number][] {
  expect(a.width).toBe(b.width)
  expect(a.height).toBe(b.height)
  const out: [number, number][] = []
  for (let y = 0; y < a.height; y++) {
    for (let x = 0; x < a.width; x++) {
      const o = (y * a.width + x) * 4
      if (a.data[o] !== b.data[o] || a.data[o + 1] !== b.data[o + 1] || a.data[o + 2] !== b.data[o + 2] || a.data[o + 3] !== b.data[o + 3]) out.push([x, y])
    }
  }
  return out
}
/** 高亮框的两圈像素坐标（矩形之内）：外圈厚 s、内圈厚 s（s = view.scale，1 源像素）。 */
function highlightRing(x0: number, y0: number, w: number, h: number, s: number): { outer: [number, number][]; inner: [number, number][] } {
  const band = (bx: number, by: number, bw: number, bh: number, t: number): [number, number][] => {
    const out: [number, number][] = []
    for (let y = by; y < by + bh; y++) {
      for (let x = bx; x < bx + bw; x++) {
        const dx = Math.min(x - bx, bx + bw - 1 - x)
        const dy = Math.min(y - by, by + bh - 1 - y)
        if (dx < t || dy < t) out.push([x, y])
      }
    }
    return out
  }
  return { outer: band(x0, y0, w, h, s), inner: band(x0 + s, y0 + s, w - 2 * s, h - 2 * s, s) }
}

describe('draw-floor > 悬停高亮：目标房间包围盒或小人身体框的边缘画 2 源像素高亮框（electron-office-scene-hit-targets）', () => {
  const atlas = loadAtlas()
  const spec = loadSceneSpec()
  const scene = buildScene(spec, atlas, envelopeValue(fixturePath('simple-packing', 'state')), envelopeValue(fixturePath('simple-packing', 'live')), null, 0)
  const layout = [...scene.layouts.values()][0] as FloorLayout
  const floorId = layout.floorId
  const paint = (highlight?: Highlight | null, scale = 1): Buffer =>
    drawFloor({ scene, floorId, atlas, view: { width: layout.width * TILE * scale, height: layout.height * TILE * scale, scrollX: 0, scrollY: 0, scale }, background: CLEAR, highlight })
  /** 调色板里不透明色中最亮 / 最暗的一个（按 r+g+b，并列取下标小者），与 draw-floor 的取色规则同一口径。 */
  const extreme = (which: 'bright' | 'dark'): { r: number; g: number; b: number; a: number } => {
    let best = null as (typeof atlas.palette)[number] | null
    for (const entry of atlas.palette) {
      if (entry.rgba.a === 0) continue
      if (best === null) {
        best = entry
        continue
      }
      const sum = entry.rgba.r + entry.rgba.g + entry.rgba.b
      const bestSum = best.rgba.r + best.rgba.g + best.rgba.b
      if (which === 'bright' ? sum > bestSum : sum < bestSum) best = entry
    }
    return (best as (typeof atlas.palette)[number]).rgba
  }
  const dark = extreme('dark')
  const bright = extreme('bright')
  /** 断言高亮框：外圈全是最暗色、内圈全是最亮色，框内其余像素与不高亮时相同，框外没有任何像素变化，且确实有相当一部分像素变了。 */
  const expectHighlightFrame = (plain: Buffer, lit: Buffer, x0: number, y0: number, w: number, h: number, s: number): void => {
    const { outer, inner } = highlightRing(x0, y0, w, h, s)
    const ring = new Set([...outer, ...inner].map(([x, y]) => `${x},${y}`))
    for (const [x, y] of outer) expect(pixel(lit, x, y), `外圈 (${x},${y})`).toEqual(dark)
    for (const [x, y] of inner) expect(pixel(lit, x, y), `内圈 (${x},${y})`).toEqual(bright)
    const changed = diffPixels(plain, lit)
    const changedInside = changed.filter(([x, y]) => ring.has(`${x},${y}`))
    expect(changedInside).toHaveLength(changed.length) // 框外没有像素变化
    // 墙面与白板本身就用最亮色，落在这种像素上的内圈不变；其余至少一半的框像素确实变了（高亮可见）
    expect(changed.length).toBeGreaterThanOrEqual(Math.floor(ring.size / 2))
    // 框内（两圈以内）的画面不变
    if (w > 4 * s && h > 4 * s) expect(pixel(lit, x0 + 2 * s, y0 + 2 * s)).toEqual(pixel(plain, x0 + 2 * s, y0 + 2 * s))
  }

  it('高亮房间：只有包围盒边缘的两圈像素变化（外圈最暗色、内圈最亮色，各 1 源像素），框内其余像素与不高亮时逐字节相同', () => {
    const plain = paint()
    expect(dark).not.toEqual(bright)
    const room = layout.rooms[0] as { roomId: string; x: number; y: number; width: number; height: number }
    const lit = paint({ kind: 'room', id: room.roomId })
    expectHighlightFrame(plain, lit, room.x * TILE, room.y * TILE, room.width * TILE, room.height * TILE, 1)
    // 逐像素抽查：四条边与四个角
    const x0 = room.x * TILE
    const y0 = room.y * TILE
    const w = room.width * TILE
    const h = room.height * TILE
    for (const [x, y] of [
      [x0, y0],
      [x0 + 3, y0],
      [x0, y0 + 3],
      [x0 + w - 1, y0 + h - 1],
      [x0 + w - 4, y0 + h - 1]
    ] as const) {
      expect(pixel(lit, x, y), `外圈 (${x},${y})`).toEqual(dark)
    }
    for (const [x, y] of [
      [x0 + 1, y0 + 1],
      [x0 + 3, y0 + 1],
      [x0 + 1, y0 + 3],
      [x0 + w - 2, y0 + h - 2]
    ] as const) {
      expect(pixel(lit, x, y), `内圈 (${x},${y})`).toEqual(bright)
    }
    for (const [x, y] of [[x0 + 2, y0 + 2], [x0 + 3, y0 + 2], [x0 + 2, y0 + 3], [x0 + w - 3, y0 + h - 3]] as const) {
      expect(pixel(lit, x, y)).toEqual(pixel(plain, x, y))
    }
  })

  it('高亮小人：框画在小人身体框（座位列宽 16 × 高 38 源像素，顶在座位格上方 27 源像素）的边缘，Bot 与 Agent 同一规则', () => {
    const plain = paint()
    const seat = (layout.rooms[0] as RoomBox).seats[0] as { botId: string; x: number; y: number }
    const lit = paint({ kind: 'bot', id: seat.botId })
    const x0 = seat.x * TILE
    const y0 = (seat.y + 1) * TILE - 48 + SPRITE_BODY.y
    const w = SPRITE_BODY.width
    const h = SPRITE_BODY.height
    expectHighlightFrame(plain, lit, x0, y0, w, h, 1)
    expect(pixel(lit, x0, y0)).toEqual(dark)
    expect(pixel(lit, x0 + w - 1, y0 + h - 1)).toEqual(dark)
    expect(pixel(lit, x0 + 1, y0 + 1)).toEqual(bright)
    expect(pixel(lit, x0 + w - 2, y0 + h - 2)).toEqual(bright)
    // Agent 小人同规则：agent-sprite 夹具的开放区里的 Agent
    const openScene = buildScene(spec, atlas, envelopeValue(fixturePath('agent-sprite', 'state')), envelopeValue(fixturePath('agent-sprite', 'live')), null, 0)
    const openLayout = [...openScene.layouts.values()].find((l) => l.floorId === openScene.agents[0]?.floorId) as typeof layout
    const agentView = { width: openLayout.width * TILE, height: openLayout.height * TILE, scrollX: 0, scrollY: 0, scale: 1 }
    const agentId = openScene.agents[0]?.agentId as string
    const agentCell = openScene.agents[0]?.cell as { x: number; y: number }
    const plainOpen = drawFloor({ scene: openScene, floorId: openLayout.floorId, atlas, view: agentView, background: CLEAR })
    const litOpen = drawFloor({ scene: openScene, floorId: openLayout.floorId, atlas, view: agentView, background: CLEAR, highlight: { kind: 'bot', id: agentId } })
    expectHighlightFrame(plainOpen, litOpen, agentCell.x * TILE, (agentCell.y + 1) * TILE - 48 + SPRITE_BODY.y, w, h, 1)
  })

  it('高亮消失后画面复原：不传 highlight、传 null 或目标不在当前楼层时，缓冲与不传 highlight 逐字节相同；3 倍下每圈粗 3 物理像素', () => {
    const plain = paint()
    expect(diffPixels(paint(), plain)).toHaveLength(0)
    expect(diffPixels(paint(null), plain)).toHaveLength(0)
    expect(diffPixels(paint({ kind: 'room', id: 'no-such-room' }), plain)).toHaveLength(0)
    expect(diffPixels(paint({ kind: 'bot', id: 'no-such-bot' }), plain)).toHaveLength(0)
    const room = layout.rooms[0] as { roomId: string; x: number; y: number; width: number; height: number }
    const big = paint(null, 3)
    const bigLit = paint({ kind: 'room', id: room.roomId }, 3)
    const x0 = room.x * TILE * 3
    const y0 = room.y * TILE * 3
    expectHighlightFrame(big, bigLit, x0, y0, room.width * TILE * 3, room.height * TILE * 3, 3)
    expect(pixel(bigLit, x0, y0)).toEqual(dark)
    expect(pixel(bigLit, x0 + 2, y0 + 2)).toEqual(dark) // 1 源像素 = 3 物理像素
    expect(pixel(bigLit, x0 + 3, y0 + 3)).toEqual(bright)
    expect(pixel(bigLit, x0 + 5, y0 + 5)).toEqual(bright)
    expect(pixel(bigLit, x0 + 6, y0 + 6)).toEqual(pixel(big, x0 + 6, y0 + 6))
  })
})

describe('draw-floor > 村民互动（electron-office-actor-interaction）：完成态的打勾跳动与四粒 status.done 色粒子', () => {
  const atlas = loadAtlas()
  const spec = loadSceneSpec()
  const scene = buildScene(spec, atlas, envelopeValue(fixturePath('simple-packing', 'state')), envelopeValue(fixturePath('simple-packing', 'live')), null, 0)
  const layout = [...scene.layouts.values()][0] as FloorLayout
  const view = { width: layout.width * TILE, height: layout.height * TILE, scrollX: 0, scrollY: 0, scale: 1 }
  // 南侧建筑里的小人：头顶的图标与粒子都在画面内（北侧顶行的小人图标落在视口之上）
  const doneBot = [...scene.bots].sort((a, b) => (b.cell?.y ?? 0) - (a.cell?.y ?? 0))[0]!
  const doneAt = (tick: number): Scene => ({ ...scene, tick, bots: scene.bots.map((bot) => (bot.botId === doneBot.botId ? { ...bot, status: 'done' as const, doneSeen: new Map([['d-1', 0]]) } : bot)) })
  const draw = (at: Scene, extra: Partial<DrawFloorInput> = {}): Buffer => drawFloor({ scene: at, floorId: layout.floorId, atlas, view, background: CLEAR, ...extra })
  const doneColour = atlas.paletteByName.get('status.done')!.rgba
  const doneImage = atlas.images.get(atlas.statusIcons.find((icon) => icon.state === 'done')!.image)!

  it('正常动效：相对静态的完成态恰好多出 16 个 status.done 色像素（四粒 2×2）；完成年龄越大粒子离小人越远', () => {
    const still = draw(doneAt(0), { reducedMotion: true })
    const age0 = draw(doneAt(0))
    const particles0 = diffPixels(age0, still)
    expect(particles0).toHaveLength(16)
    for (const [x, y] of particles0) expect(pixel(age0, x, y)).toEqual(doneColour)
    const age3 = draw(doneAt(3))
    const particles3 = diffPixels(age3, draw(doneAt(3), { reducedMotion: true }))
    expect(particles3).toHaveLength(16)
    for (const [x, y] of particles3) expect(pixel(age3, x, y)).toEqual(doneColour)
    const cell = doneBot.cell!
    const originX = cell.x * TILE - 8 + ((32 - doneImage.width) / 2 | 0) + doneImage.width / 2
    const originY = (cell.y + 1) * TILE - 48 - doneImage.height / 2
    const reachOf = (points: [number, number][]): number => Math.max(...points.map(([x, y]) => Math.max(Math.abs(x + 0.5 - originX), Math.abs(y + 0.5 - originY))))
    expect(reachOf(particles3)).toBeGreaterThan(reachOf(particles0))
    // 头顶图标与四粒粒子都画在画面内
    expect(Math.min(...particles0.map(([, y]) => y))).toBeGreaterThanOrEqual(0)
  })

  it('减少动态效果或团队 motion 为 quiet：只画静态打勾图标，没有粒子，两种口径画面相同', () => {
    const reduced = draw(doneAt(1), { reducedMotion: true })
    const quiet = draw(doneAt(1), { quiet: true })
    expect(diffPixels(reduced, quiet)).toEqual([])
    // 正常动效相对静态的差异里有图标位移与 16 个粒子像素
    expect(diffPixels(draw(doneAt(1)), reduced).length).toBeGreaterThan(16)
  })
})
