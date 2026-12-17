// 镜头的纯逻辑测试（electron-office-camera t2）：楼层与房间的取景矩形、整数倍适配与封顶、居中、平移与缩放的钳制、
// 缩放锚点守恒、Viewport 换算的负 scroll、过渡插值的首末与中间。纯函数，不依赖 DOM 与定时器。
import { describe, expect, it } from 'vitest'
import type { FloorLayout } from '../../main/scene/layout'
import type { Scene } from '../../main/scene/scene'
import {
  MAX_SCALE,
  availableWidth,
  blockFraming,
  clampFrame,
  fitFrame,
  fitScale,
  floorFraming,
  frameViewport,
  interpolateFraming,
  panBy,
  plazaFraming,
  roomFraming,
  townFraming,
  transitionFrame,
  zoomBy,
  type FramingRect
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

// 小镇全景的三个取景目标（pixel-town-map）：几何在 town.ts，镜头经 camera 原样取用——整镇居中（顶部留一行给「!」）、
// 广场 / 街区取景向四周各扩 1 格、街区之间与返回整镇的过渡插值。
describe('camera > 小镇全景的取景目标', () => {
  /** 20×12 格的小镇：广场开放区 (2,5) 4×3；街区 sec-a 两栋建筑 (10,1) 7×8 与 (9,6) 7×6。 */
  const layout = {
    floorId: 'sec-a',
    width: 20,
    height: 12,
    openArea: { x: 2, y: 5, width: 4, height: 3 },
    rooms: [
      { roomId: 'room-a1', x: 10, y: 1, width: 7, height: 8 },
      { roomId: 'room-a2', x: 9, y: 6, width: 7, height: 6 }
    ]
  } as unknown as FloorLayout
  const scene = {
    model: { roomById: new Map([
      ['room-a1', { floorId: 'sec-a' }],
      ['room-a2', { floorId: 'sec-a' }]
    ]) }
  } as unknown as Scene
  const [w, h] = [1280, 720]

  it('townFraming：整镇换算源像素并在顶部多留一行；1280×720 下按 3 倍居中，Viewport 的 scrollX/scrollY 为负的居中值', () => {
    const town = townFraming(layout)
    expect(town).toEqual({ x: 0, y: -16, width: 320, height: 208 })
    const frame = fitFrame(town, w, h)
    expect(frame.scale).toBe(3) // min(floor(1280/320), floor(720/208)) = 3
    const view = frameViewport(frame, w, h)
    expect(view).toEqual({ width: 1280, height: 720, scale: 3, scrollX: -160, scrollY: -96 })
  })

  it('plazaFraming：广场开放区向四周各扩 1 格；blockFraming：街区建筑包围盒的并集向四周各扩 1 格，没有建筑或未知街区返回 null', () => {
    expect(plazaFraming(layout)).toEqual({ x: 16, y: 64, width: 96, height: 80 })
    // 并集 x 9..17、y 1..12（8×11 格）→ 再扩 1 格：x 8、y 0、10×13 格
    expect(blockFraming(layout, scene, 'sec-a')).toEqual({ x: 128, y: 0, width: 160, height: 208 })
    expect(blockFraming(layout, scene, 'sec-empty')).toBeNull()
    expect(blockFraming(layout, scene, 'plaza')).toBeNull()
    expect(blockFraming(layout, scene, 'no-such-block')).toBeNull()
    // 广场取景放大得多：96×80 在 1280×720 下 9 倍（封顶 16）
    expect(fitScale(plazaFraming(layout), w, h)).toBe(9)
    expect(fitScale(blockFraming(layout, scene, 'sec-a') as FramingRect, w, h)).toBe(3)
  })

  it('街区跳转与返回拉远：广场 → 整镇、广场 → 街区都只插值目标矩形，首末帧等于各自取景，中间帧仍取整数倍并介于两者之间', () => {
    const town = townFraming(layout)
    const plaza = plazaFraming(layout)
    const block = blockFraming(layout, scene, 'sec-a') as FramingRect
    const far = fitFrame(town, w, h)
    const near = fitFrame(plaza, w, h)
    expect(near.scale).toBe(9)
    expect(transitionFrame(plaza, town, 0, w, h).scale).toBe(near.scale)
    expect(transitionFrame(plaza, town, 1, w, h).scale).toBe(far.scale)
    const middle = transitionFrame(plaza, town, 0.5, w, h)
    expect(middle.scale).toBe(5) // 插值矩形 208×144：min(6, 5)
    expect(middle.scale).toBeGreaterThan(far.scale)
    expect(middle.scale).toBeLessThan(near.scale)
    // 返回后拉远回整镇：末帧就是整镇的居中取景
    expect(transitionFrame(plaza, town, 1, w, h).x).toBeCloseTo(far.x, 9)
    expect(transitionFrame(plaza, town, 1, w, h).y).toBeCloseTo(far.y, 9)
    // 街区取景 3 倍、与整镇同倍数：过渡中只平移，倍数不乱跳
    const toBlock = transitionFrame(plaza, block, 0.5, w, h)
    expect(Number.isInteger(toBlock.scale)).toBe(true)
    expect(transitionFrame(plaza, block, 1, w, h).scale).toBe(3)
  })

  it('对话框让位（inset）：inset 为 0 时 fitScale / fitFrame / clampFrame / panBy / zoomBy / transitionFrame 与原结果逐值相同', () => {
    const viewW = 1280
    const viewH = 720
    for (const rect of [floor, room, wide]) {
      expect(fitScale(rect, viewW, viewH, 0)).toBe(fitScale(rect, viewW, viewH))
      expect(fitFrame(rect, viewW, viewH, 0)).toEqual(fitFrame(rect, viewW, viewH))
      const frame = fitFrame(rect, viewW, viewH)
      const fit = fitScale(rect, viewW, viewH)
      expect(clampFrame(frame, rect, viewW, viewH, fit, 0)).toEqual(clampFrame(frame, rect, viewW, viewH, fit))
      expect(panBy(frame, rect, viewW, viewH, fit, 30, -20, 0)).toEqual(panBy(frame, rect, viewW, viewH, fit, 30, -20))
      expect(zoomBy(frame, rect, viewW, viewH, fit, 1, viewW / 2, viewH / 2, 0)).toEqual(zoomBy(frame, rect, viewW, viewH, fit, 1, viewW / 2, viewH / 2))
      expect(transitionFrame(floor, rect, 0.5, viewW, viewH, 0)).toEqual(transitionFrame(floor, rect, 0.5, viewW, viewH))
    }
    expect(availableWidth(viewW, 0)).toBe(viewW)
    expect(availableWidth(viewW, -4)).toBe(viewW)
    expect(availableWidth(viewW, Number.NaN)).toBe(viewW)
  })

  it('对话框让位（inset）：可用宽度 = 视口宽度 − inset，适配倍数受可用宽度限制，建筑在左侧可用区居中且右缘不越过可用区', () => {
    expect(availableWidth(1280, 368)).toBe(912)
    expect(availableWidth(100, 400)).toBe(1)
    // 房间取景 80×112：1280 宽下受高度限制 6 倍；可用宽 272（inset 1008）时降到 3 倍
    expect(fitScale(room, 1280, 720)).toBe(6)
    expect(fitScale(room, 1280, 720, 368)).toBe(6)
    expect(fitScale(room, 1280, 720, 1008)).toBe(3)
    // 居中在左侧可用区：内容中心 = 可用区中心，右缘不超过可用宽度；竖直方向不受 inset 影响
    const inset = 368
    const avail = 1280 - inset
    const frame = fitFrame(room, 1280, 720, inset)
    const contentW = room.width * frame.scale
    expect(frame.x).toBeCloseTo(room.x - (avail / frame.scale - room.width) / 2, 9)
    expect(frame.y).toBe(fitFrame(room, 1280, 720).y)
    const left = (room.x - frame.x) * frame.scale
    expect(left).toBeCloseTo((avail - contentW) / 2, 9)
    expect(left + contentW).toBeLessThanOrEqual(avail)
  })

  it('对话框让位（inset）：内容宽于可用区时视口左上角钳在边界内、不进入右侧让位区；panBy / zoomBy / 过渡末帧同样带 inset', () => {
    const bounds = wide
    const inset = 368
    const avail = 1280 - inset
    // 4 倍下可视世界宽 = 可用宽 / 4；视口左上角钳在 [边界左缘, 边界左缘 + 边界宽 − 可视世界宽]
    const clamped = clampFrame({ x: 5000, y: 0, scale: 4 }, bounds, 1280, 720, 1, inset)
    expect(clamped.x).toBe(-1000 + 4000 - avail / 4)
    expect(clampFrame({ x: -5000, y: 0, scale: 4 }, bounds, 1280, 720, 1, inset).x).toBe(-1000)
    // 不带 inset 时右缘可以到整个视口宽度
    expect(clampFrame({ x: 5000, y: 0, scale: 4 }, bounds, 1280, 720, 1).x).toBe(-1000 + 4000 - 1280 / 4)
    // 平移到最右后仍停在让位区左缘
    expect(panBy({ x: -1000, y: -1000, scale: 4 }, bounds, 1280, 720, 1, -99999, 0, inset).x).toBe(-1000 + 4000 - avail / 4)
    // 缩放：指针下的世界点保持不动（锚点在 640,360），再按可用宽钳制
    const zoomed = zoomBy({ x: -1000, y: -1000, scale: 4 }, bounds, 1280, 720, 1, 2, 640, 360, inset)
    expect(zoomed.x).toBeCloseTo(-840 - 640 / 6, 9)
    expect(zoomed.y).toBeCloseTo(-910 - 360 / 6, 9)
    // 过渡末帧等于带 inset 的取景
    expect(transitionFrame(floor, room, 1, 1280, 720, inset)).toEqual(fitFrame(room, 1280, 720, inset))
  })
})
