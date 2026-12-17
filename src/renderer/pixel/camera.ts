// 镜头（纯逻辑、不依赖 DOM，风格同 scheduler.ts 与 animation-clock.ts）：取景目标矩形（世界源像素）、整数倍缩放的适配与居中、
// 平移与缩放的钳制、过渡的目标矩形插值，以及相机帧到绘制 Viewport 的换算。定时器、绘制与事件都留在渲染层（PixelShell.tsx）。
// 小镇全景的三个取景目标（整镇 townFraming、广场 plazaFraming、街区 blockFraming）的几何在 town.ts，这里原样转出，镜头只认矩形。
// 规格依据：pixel-office-camera（小镇全景把整张小镇按整数倍缩放并居中、顶部留一行给建筑上方的「!」；进入建筑推近到该建筑包围盒
// 并在上方留出状态图标与小人的高度；街区跳转把镜头移到该街区取景；整数倍缩放钳制在适配倍数到 16 倍之间；内容小于视口时居中；
// 过渡只插值目标矩形，不插值倍数）。
// 对话框让位（electron-office-fullscreen-scene，规格 dialog-inset-room-framing）：建筑内部聊天对话框展开时，取景按
// 「视口宽度 − 右侧 inset」的可用宽度适配、在左侧可用区居中并钳制；画布仍是全宽，inset 为 0 时所有结果与原来逐值相同。

import type { Viewport } from './draw-floor'
export { blockFraming, plazaFraming, townFraming } from './town'

/** 一格的边长（源像素）。 */
const CELL_PX = 16

/**
 * 房间取景向上多留的源像素：RoomBox.y 是不可走的顶外墙，最高可站格是访客位（interior.y = room.y + 1），
 * 它的小人顶在 room.y*16 − 16，状态图标再向上 16，所以留 32 恰好覆盖状态图标与小人的高度。
 */
const ROOM_HEADROOM = 32

/** 取景目标矩形，世界源像素坐标。 */
export interface FramingRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/**
 * 相机帧：x、y 是视口左上角的世界源像素坐标（内容小于视口而居中时为负的居中值，可以是小数）；
 * scale 是源像素到画布物理像素的整数倍。
 */
export interface CameraFrame {
  readonly x: number
  readonly y: number
  readonly scale: number
}

/** 缩放上界：适配倍数与用户缩放都不超过它。 */
export const MAX_SCALE = 16

/** 整层取景目标（一格 16 源像素，左上角在原点）：不带顶部「!」余量的旧整层口径，只给单测与对照用；小镇全景用 townFraming。 */
export function floorFraming(layout: { width: number; height: number }): FramingRect {
  return { x: 0, y: 0, width: layout.width * CELL_PX, height: layout.height * CELL_PX }
}

/** 房间取景目标：房间包围盒换算源像素，并向上多留 32 源像素；top 不钳到 0（首行房间 y=0 时 top 为负）。 */
export function roomFraming(room: { x: number; y: number; width: number; height: number }): FramingRect {
  const top = room.y * CELL_PX - ROOM_HEADROOM
  const bottom = (room.y + room.height) * CELL_PX
  return { x: room.x * CELL_PX, y: top, width: room.width * CELL_PX, height: bottom - top }
}

/** 把矩形适配进视口的整数倍：受限于较紧的一轴，最小 1，封顶 MAX_SCALE；任一边不是有限正数时回 1。 */
export function fitScale(rect: FramingRect, viewW: number, viewH: number, insetRight = 0): number {
  const availW = availableWidth(viewW, insetRight)
  const valid = [rect.width, rect.height, availW, viewH].every((v) => Number.isFinite(v) && v > 0)
  if (!valid) return 1
  const fit = Math.min(Math.floor(availW / rect.width), Math.floor(viewH / rect.height))
  return Math.min(MAX_SCALE, Math.max(1, fit))
}

/**
 * 取景的可用宽度：视口宽度减去右侧 inset（对话框展开时让出的宽度，至少 1）；inset 不是正数时就是视口宽度。
 * 调用方负责保证可用宽度不低于房间最小可视宽（按 CSS 像素量对话框后折算）。
 */
export function availableWidth(viewW: number, insetRight = 0): number {
  if (!Number.isFinite(insetRight) || insetRight <= 0) return viewW
  return Math.max(1, viewW - insetRight)
}

/** 把矩形按适配倍数居中：x、y 是视口左上角的世界坐标，内容小于视口时为负的居中值；水平方向在左侧可用区（视口减右侧 inset）内居中。 */
export function fitFrame(rect: FramingRect, viewW: number, viewH: number, insetRight = 0): CameraFrame {
  const scale = fitScale(rect, viewW, viewH, insetRight)
  return {
    x: rect.x - (availableWidth(viewW, insetRight) / scale - rect.width) / 2,
    y: rect.y - (viewH / scale - rect.height) / 2,
    scale
  }
}

/** 单轴钳制：内容在该轴不大于视口时居中，否则把视口左上角钳在 [start, start + size − 视口尺寸]。 */
function clampAxis(value: number, start: number, size: number, viewSize: number): number {
  if (!(size > viewSize)) return start + (size - viewSize) / 2
  const max = start + size - viewSize
  return Math.min(max, Math.max(start, value))
}

/**
 * 把相机帧钳成合法取景：倍数取整并钳在 [minScale, MAX_SCALE]；可视世界尺寸 = 视口物理尺寸 / 倍数；
 * 目标边界在某轴上不大于可视尺寸时该轴居中（水平方向在左侧可用区内），否则视口左上角钳在边界内。
 */
export function clampFrame(frame: CameraFrame, bounds: FramingRect, viewW: number, viewH: number, minScale: number, insetRight = 0): CameraFrame {
  const scale = Math.min(MAX_SCALE, Math.max(minScale, Math.round(frame.scale)))
  return {
    x: clampAxis(frame.x, bounds.x, bounds.width, availableWidth(viewW, insetRight) / scale),
    y: clampAxis(frame.y, bounds.y, bounds.height, viewH / scale),
    scale
  }
}

/**
 * 按整数步缩放：新倍数 = 当前倍数取整后加 step，钳在 [minScale, MAX_SCALE]；锚点（视口物理像素，缺省视口中心）下的
 * 世界点保持不动。倍数没有变化（已被上下限挡住）时只返回钳制后的原帧。
 * insetRight 为对话框让出的右侧宽度，只用于钳制。
 */
export function zoomBy(
  frame: CameraFrame,
  bounds: FramingRect,
  viewW: number,
  viewH: number,
  minScale: number,
  step: number,
  anchorX: number = viewW / 2,
  anchorY: number = viewH / 2,
  insetRight = 0
): CameraFrame {
  const next = Math.min(MAX_SCALE, Math.max(minScale, Math.round(frame.scale) + step))
  if (next === frame.scale) return clampFrame(frame, bounds, viewW, viewH, minScale, insetRight)
  const worldX = frame.x + anchorX / frame.scale
  const worldY = frame.y + anchorY / frame.scale
  return clampFrame({ x: worldX - anchorX / next, y: worldY - anchorY / next, scale: next }, bounds, viewW, viewH, minScale, insetRight)
}

/**
 * 平移：dxPx、dyPx 是让画面内容在屏幕上向右、向下移动的物理像素量（相机反向移动 dxPx/scale、dyPx/scale），再钳在边界内。
 * insetRight 为对话框让出的右侧宽度，只用于钳制。
 */
export function panBy(
  frame: CameraFrame,
  bounds: FramingRect,
  viewW: number,
  viewH: number,
  minScale: number,
  dxPx: number,
  dyPx: number,
  insetRight = 0
): CameraFrame {
  return clampFrame({ x: frame.x - dxPx / frame.scale, y: frame.y - dyPx / frame.scale, scale: frame.scale }, bounds, viewW, viewH, minScale, insetRight)
}

/** 相机帧换算成 drawFloor 的 Viewport：scrollX、scrollY 为负表示内容由居中向右、向下偏移。 */
export function frameViewport(frame: CameraFrame, viewW: number, viewH: number): Viewport {
  return {
    width: viewW,
    height: viewH,
    scale: frame.scale,
    scrollX: Math.round(frame.x * frame.scale),
    scrollY: Math.round(frame.y * frame.scale)
  }
}

/** 目标矩形的线性插值：progress 先钳到 [0, 1]，四个字段各自插值。 */
export function interpolateFraming(from: FramingRect, to: FramingRect, progress: number): FramingRect {
  const t = Math.min(1, Math.max(0, progress))
  const mix = (a: number, b: number): number => a + (b - a) * t
  return { x: mix(from.x, to.x), y: mix(from.y, to.y), width: mix(from.width, to.width), height: mix(from.height, to.height) }
}

/** 过渡中的一帧：把插值矩形按整数倍适配并居中。首帧与末帧分别等于两个目标各自的取景。 */
export function transitionFrame(from: FramingRect, to: FramingRect, progress: number, viewW: number, viewH: number, insetRight = 0): CameraFrame {
  return fitFrame(interpolateFraming(from, to, progress), viewW, viewH, insetRight)
}
