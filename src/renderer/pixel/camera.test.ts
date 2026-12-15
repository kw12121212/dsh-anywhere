// 镜头的纯逻辑测试（electron-office-camera t2）：楼层与房间的取景矩形、整数倍适配与封顶、居中、平移与缩放的钳制、
// 缩放锚点守恒、Viewport 换算的负 scroll、过渡插值的首末与中间。纯函数，不依赖 DOM 与定时器。
import { describe, expect, it } from 'vitest'
import {
  MAX_SCALE,
  clampFrame,
  fitFrame,
  fitScale,
  floorFraming,
  frameViewport,
  interpolateFraming,
  panBy,
  roomFraming,
  transitionFrame,
  zoomBy
} from './camera'

/** 20×12 格的楼层（源像素 320×192）。 */
const floor = { x: 0, y: 0, width: 320, height: 192 }
/** RoomBox (2, 1, 5, 5) 的房间取景：向上留 32 源像素。 */
const room = { x: 32, y: -16, width: 80, height: 112 }
/** 远大于视口的边界：钳制不会触发，用来单独验证缩放锚点与平移方向。 */
const wide = { x: -1000, y: -1000, width: 4000, height: 4000 }

describe('camera', () => {
  it('楼层取景矩形：整层从原点起，一格 16 源像素', () => {
    expect(floorFraming({ width: 20, height: 12 })).toEqual({ x: 0, y: 0, width: 320, height: 192 })
    expect(floorFraming({ width: 1, height: 1 })).toEqual({ x: 0, y: 0, width: 16, height: 16 })
  })

  it('房间取景矩形：房间包围盒换算源像素并向上多留 32 源像素', () => {
    expect(roomFraming({ x: 2, y: 1, width: 5, height: 5 })).toEqual({ x: 32, y: -16, width: 80, height: 112 })
  })

  it('房间取景矩形：首行房间 y=0 时 top 为 −32，不归零', () => {
    expect(roomFraming({ x: 0, y: 0, width: 4, height: 4 })).toEqual({ x: 0, y: -32, width: 64, height: 96 })
  })

  it('fitScale：受限于较紧的一轴并向下取整，视口放不下时最小为 1，非有限或非正的输入回 1', () => {
    expect(fitScale(floor, 1280, 720)).toBe(3) // floor(1280/320)=4、floor(720/192)=3
    expect(fitScale(floor, 100, 100)).toBe(1)
    expect(fitScale(floor, Number.NaN, 720)).toBe(1)
    expect(fitScale({ x: 0, y: 0, width: 0, height: 10 }, 1280, 720)).toBe(1)
    expect(fitScale(floor, 1280, -720)).toBe(1)
  })

  it('fitScale：高 DPI 大视口下封顶 MAX_SCALE=16，不得返回更大的倍数', () => {
    expect(MAX_SCALE).toBe(16)
    expect(fitScale({ x: 0, y: 0, width: 16, height: 16 }, 2560, 1440)).toBe(16) // 未封顶是 90
    expect(fitScale(room, 5120, 2880)).toBe(16) // 未封顶是 25
    expect(fitScale(room, 2560, 1440)).toBe(12) // 未到上限时照常取整
  })

  it('fitFrame：按适配倍数居中，内容两侧留白相等（x、y 为负的居中值）', () => {
    const frame = fitFrame(floor, 1280, 720)
    expect(frame.scale).toBe(3)
    expect(frame.x).toBeCloseTo(-160 / 3, 9)
    expect(frame.y).toBeCloseTo(-24, 9)
    // 左边距 = −x·scale，右边距 = 视口宽 − 内容宽 − 左边距
    const left = -frame.x * frame.scale
    expect(left).toBeCloseTo(1280 - 320 * 3 - left, 9)
    const top = -frame.y * frame.scale
    expect(top).toBeCloseTo(720 - 192 * 3 - top, 9)
  })

  it('clampFrame：倍数取整并钳在 [minScale, MAX_SCALE]', () => {
    const up = clampFrame({ x: 0, y: 0, scale: 2.6 }, floor, 1280, 720, 3)
    expect(up.scale).toBe(3)
    expect(clampFrame({ x: 0, y: 0, scale: 0.2 }, floor, 1280, 720, 1).scale).toBe(1)
    expect(clampFrame({ x: 0, y: 0, scale: 99 }, floor, 1280, 720, 1).scale).toBe(MAX_SCALE)
  })

  it('clampFrame：内容大于视口的轴把视口左上角钳在边界内', () => {
    const bounds = { x: 100, y: 50, width: 1600, height: 1000 } // 1280×720 视口、1 倍：x ∈ [100, 420]，y ∈ [50, 330]
    expect(clampFrame({ x: -500, y: 5000, scale: 1 }, bounds, 1280, 720, 1)).toEqual({ x: 100, y: 330, scale: 1 })
    expect(clampFrame({ x: 9000, y: -5000, scale: 1 }, bounds, 1280, 720, 1)).toEqual({ x: 420, y: 50, scale: 1 })
    expect(clampFrame({ x: 250, y: 200, scale: 1 }, bounds, 1280, 720, 1)).toEqual({ x: 250, y: 200, scale: 1 })
  })

  it('clampFrame：内容不大于视口的轴恒居中，忽略传入的偏移', () => {
    const wideX = { x: 0, y: 0, width: 1600, height: 640 } // x 轴可平移，y 轴放得下
    const frame = clampFrame({ x: 0, y: 777, scale: 1 }, wideX, 1280, 720, 1)
    expect(frame.x).toBe(0)
    expect(frame.y).toBe(-40)
    const centered = clampFrame({ x: 777, y: -777, scale: 3 }, floor, 1280, 720, 3)
    expect(centered.x).toBeCloseTo(-160 / 3, 9)
    expect(centered.y).toBeCloseTo(-24, 9)
  })

  it('zoomBy：按整数步进缩放，缩到适配倍数以下被下限挡住时返回钳制后的原帧', () => {
    const start = fitFrame(floor, 1280, 720)
    expect(zoomBy(start, floor, 1280, 720, 3, 1).scale).toBe(4)
    expect(zoomBy(start, floor, 1280, 720, 3, 3).scale).toBe(6)
    const down = zoomBy(start, floor, 1280, 720, 3, -1)
    expect(down.scale).toBe(3)
    expect(down.x).toBeCloseTo(start.x, 9)
    expect(down.y).toBeCloseTo(start.y, 9)
  })

  it('zoomBy：锚点（视口物理像素）下的世界点在缩放前后保持不动', () => {
    const frame = { x: 10, y: 20, scale: 3 }
    const out = zoomBy(frame, wide, 1280, 720, 1, 1, 300, 180)
    expect(out).toEqual({ x: 35, y: 35, scale: 4 })
    expect(out.x + 300 / out.scale).toBeCloseTo(frame.x + 300 / frame.scale, 9)
    expect(out.y + 180 / out.scale).toBeCloseTo(frame.y + 180 / frame.scale, 9)
  })

  it('zoomBy：锚点缺省为视口中心，倍数钳在适配倍数到 16 倍之间', () => {
    const centered = zoomBy({ x: -160, y: -120, scale: 1 }, wide, 1280, 720, 1, 1)
    expect(centered.x + 640 / centered.scale).toBeCloseTo(-160 + 640, 9)
    expect(centered.y + 360 / centered.scale).toBeCloseTo(-120 + 360, 9)
    const atMax = zoomBy({ x: 0, y: 0, scale: MAX_SCALE }, wide, 1280, 720, 1, 1)
    expect(atMax).toEqual({ x: 0, y: 0, scale: MAX_SCALE })
    const atMin = zoomBy({ x: 0, y: 0, scale: 3 }, wide, 1280, 720, 3, -1)
    expect(atMin).toEqual({ x: 0, y: 0, scale: 3 })
  })

  it('panBy：内容随 dxPx、dyPx 向右、向下移动（相机反向移动 dxPx/scale）', () => {
    const out = panBy({ x: 100, y: 100, scale: 2 }, wide, 1280, 720, 1, 40, -20)
    expect(out).toEqual({ x: 80, y: 110, scale: 2 })
  })

  it('panBy：平移钳在边界内，放得下的轴保持居中', () => {
    const bounds = { x: 0, y: 0, width: 1600, height: 640 }
    expect(panBy({ x: 10, y: -40, scale: 1 }, bounds, 1280, 720, 1, 500, 500)).toEqual({ x: 0, y: -40, scale: 1 })
    expect(panBy({ x: 10, y: -40, scale: 1 }, bounds, 1280, 720, 1, -500, -500)).toEqual({ x: 320, y: -40, scale: 1 })
  })

  it('frameViewport：换算成 drawFloor 的 Viewport，负 scroll 表示居中偏移，物理宽高原样透传', () => {
    const view = frameViewport(fitFrame(floor, 1280, 720), 1280, 720)
    expect(view.width).toBe(1280)
    expect(view.height).toBe(720)
    expect(view.scale).toBe(3)
    expect(view.scrollX).toBe(-160)
    expect(view.scrollY).toBe(-72)
    expect(frameViewport({ x: 10.4, y: -3.6, scale: 2 }, 643, 361)).toEqual({ width: 643, height: 361, scale: 2, scrollX: 21, scrollY: -7 })
  })

  it('interpolateFraming：progress 钳到 [0, 1]，首末为两端矩形，中间逐字段线性插值', () => {
    expect(interpolateFraming(floor, room, 0)).toEqual(floor)
    expect(interpolateFraming(floor, room, -5)).toEqual(floor)
    expect(interpolateFraming(floor, room, 1)).toEqual(room)
    expect(interpolateFraming(floor, room, 2)).toEqual(room)
    expect(interpolateFraming(floor, room, 0.5)).toEqual({ x: 16, y: -8, width: 200, height: 152 })
  })

  it('transitionFrame：首末帧等于两个目标各自的取景，中间帧按插值矩形取整数倍', () => {
    const first = transitionFrame(floor, room, 0, 1280, 720)
    expect(first.scale).toBe(3)
    expect(first.x).toBeCloseTo(-160 / 3, 9)
    expect(first.y).toBeCloseTo(-24, 9)
    const last = transitionFrame(floor, room, 1, 1280, 720)
    expect(last.scale).toBe(6)
    expect(last.x).toBeCloseTo(32 - (1280 / 6 - 80) / 2, 9)
    expect(last.y).toBeCloseTo(-20, 9)
    const middle = transitionFrame(floor, room, 0.5, 1280, 720)
    expect(middle.scale).toBe(4) // 插值矩形 200×152：floor(1280/200)=6、floor(720/152)=4
    expect(middle.scale).toBeGreaterThan(first.scale)
    expect(middle.scale).toBeLessThan(last.scale)
  })
})
