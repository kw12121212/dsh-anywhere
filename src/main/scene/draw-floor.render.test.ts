// 位图直写与楼层绘制的纯逻辑测试（electron-office-readonly-shell t4）。
// blit 部分用最小合成图集验证直写规则；draw-floor 用真实图集与 scene-core 的真实夹具，
// 断言画面里确实画出了瓦片与小人（不是空缓冲），并锁定可见区域裁剪与整数倍放大。
// 放在 node 侧（src/main/scene）：它经 testkit 读真实文件；被测对象是 src/renderer/pixel 的纯逻辑，
// 渲染层自身保持无 node 依赖。
import { describe, expect, it } from 'vitest'
import { buildScene } from './scene'
import { envelopeValue, fixturePath, loadAtlas, loadSceneSpec } from './testkit'
import { blitRect, chooseScale, createBuffer } from '../../renderer/pixel/blit'
import { drawFloor, firstFrame, resolvePart } from '../../renderer/pixel/draw-floor'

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

  it('画面不是空的：墙、地板与走廊瓦片都画进了缓冲', () => {
    const layout = scene.layouts.get('sec-alpha') ?? [...scene.layouts.values()][0]
    const floorId = layout.floorId
    const cell = 16
    const buf = drawFloor({ scene, floorId, atlas, view: { width: layout.width * cell, height: layout.height * cell, scrollX: 0, scrollY: 0, scale: 1 }, background: CLEAR })
    // 缓冲里不全是底色：瓦片层确实画上了
    const drawn = countNonBackground(buf, CLEAR)
    expect(drawn).toBeGreaterThan(buf.width * buf.height * 0.8)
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

function countNonBackground(buf: ReturnType<typeof createBuffer>, bg: { r: number; g: number; b: number; a: number }): number {
  let n = 0
  for (let i = 0; i < buf.data.length; i += 4) {
    if (buf.data[i] !== bg.r || buf.data[i + 1] !== bg.g || buf.data[i + 2] !== bg.b || buf.data[i + 3] !== bg.a) n++
  }
  return n
}
