/**
 * 楼层绘制（纯逻辑）：把 scene-core 的 Scene 与 FloorLayout 画进 PixelBuffer。
 * 不依赖 DOM、Canvas 与 Electron API；调用方把结果 putImageData。
 *
 * 场景逻辑（哪里是墙、哪里是座位、小人在哪、小人什么状态）全部来自 scene-core——
 * 本模块只做呈现：格种类 → 瓦片、帧叠层 → 位图直写、整数倍放大、可见区域裁剪。
 * 画面映射（哪种格用哪块瓦片）是渲染层决定，集中在本文件唯一一处，不改场景规格。
 */

import {
  type Atlas,
  type AtlasImage,
  framesOfAnim,
  readImageIndices,
  tileImage,
  type CharacterFrame,
  type LayoutSlot,
  type Rgba
} from '../../main/scene/atlas'
import { type Appearance, paletteFor } from '../../main/scene/appearance'
import { CELL_CORRIDOR, CELL_DOOR, CELL_FLOOR, CELL_OPEN_FLOOR, CELL_WALL, cellKind } from '../../main/scene/layout'
import { type Scene } from '../../main/scene/scene'
import { blitRect, createBuffer, type PixelBuffer } from './blit'

/**
 * 格种类 → 瓦片 id。开放区无外墙、帧清单未登记专属地板瓦片：沿用 floor 瓦片铺地
 *（画面决定，不改场景）。void 不画，保留底色。这是渲染层唯一一处画面映射常量。
 */
const CELL_TILE: Record<number, string | null> = {
  [CELL_WALL]: 'wall',
  [CELL_FLOOR]: 'floor',
  [CELL_DOOR]: 'door',
  [CELL_CORRIDOR]: 'corridor',
  [CELL_OPEN_FLOOR]: 'floor',
  0: null
}

export interface Viewport {
  /** 缓冲宽高（物理像素）。 */
  width: number
  height: number
  /** 滚动偏移（物理像素），由 visibleRange 钳过。 */
  scrollX: number
  scrollY: number
  /** 整数倍放大。 */
  scale: number
}

export interface DrawFloorInput {
  scene: Scene
  floorId: string
  atlas: Atlas
  view: Viewport
  /** 场景外的底色（视口大于楼层时露出的部分）。 */
  background: Rgba
  /** 系统开启 prefers-reduced-motion 时停掉行走动画，保持静态帧。 */
  reducedMotion?: boolean
}

export function drawFloor(input: DrawFloorInput): PixelBuffer {
  const { scene, floorId, atlas, view, background } = input
  const reducedMotion = input.reducedMotion === true
  const layout = scene.layouts.get(floorId)
  const buffer = createBuffer(view.width, view.height, background)
  if (layout === undefined) {
    return buffer
  }
  const floorTile = tileImage(atlas, 'floor')
  const tile = floorTile === null ? 16 : floorTile.width
  const cell = tile * view.scale
  const ox = -view.scrollX
  const oy = -view.scrollY
  const tilePalette = atlas.palette.map((p) => p.rgba)

  // 1. 瓦片层：整行整列落在视口外的跳过
  for (let gy = 0; gy < layout.height; gy++) {
    const py = oy + gy * cell
    if (py >= view.height || py + cell <= 0) continue
    for (let gx = 0; gx < layout.width; gx++) {
      const px = ox + gx * cell
      if (px >= view.width || px + cell <= 0) continue
      const tileId = CELL_TILE[cellKind(layout, gx, gy)]
      if (tileId === null || tileId === undefined) continue
      const image = tileImage(atlas, tileId)
      if (image === null) continue
      blitRect(buffer, {
        source: readImageIndices(atlas, image),
        sourceWidth: image.width,
        sourceHeight: image.height,
        sourceX: 0,
        sourceY: 0,
        width: image.width,
        height: image.height,
        destX: px,
        destY: py,
        scale: view.scale,
        palette: tilePalette
      })
    }
  }

  // 2. 小人层：格 y 升序（画家序：下方的盖住上方的），同 y 按 x 升序
  const frameW = atlas.characterFrame.width * view.scale
  const frameH = atlas.characterFrame.height * view.scale
  const sprites: { y: number; x: number; draw: () => void }[] = []
  for (const bot of scene.bots) {
    if (bot.floorId !== floorId || bot.cell === null) continue
    const origin = spriteOrigin(bot.cell.x, bot.cell.y, cell, frameW, frameH, ox, oy)
    if (outsideViewport(origin, frameW, frameH, view)) continue
    const appearance = scene.appearanceOf(bot.botId)
    sprites.push({
      y: bot.cell.y,
      x: bot.cell.x,
      draw: () => drawSprite(buffer, atlas, origin, frameW, appearance, bot.facing, bot.status, bot.moving, scene.tick, reducedMotion, view.scale)
    })
  }
  for (const agent of scene.agents) {
    if (agent.floorId !== floorId || agent.cell === null) continue
    const origin = spriteOrigin(agent.cell.x, agent.cell.y, cell, frameW, frameH, ox, oy)
    if (outsideViewport(origin, frameW, frameH, view)) continue
    const appearance = scene.agentAppearanceOf(agent.agentId)
    sprites.push({
      y: agent.cell.y,
      x: agent.cell.x,
      draw: () => drawSprite(buffer, atlas, origin, frameW, appearance, agent.facing, agent.status, false, scene.tick, reducedMotion, view.scale)
    })
  }
  sprites.sort((a, b) => a.y - b.y || a.x - b.x)
  for (const s of sprites) s.draw()
  return buffer
}

function outsideViewport(origin: { x: number; y: number }, w: number, h: number, view: Viewport): boolean {
  return origin.x >= view.width || origin.y >= view.height || origin.x + w <= 0 || origin.y + h <= 0
}

/** 小人落点：工位格底边中点对齐角色帧的脚底——帧比一格高，脚站在工位上、身体向上伸出。 */
function spriteOrigin(cellX: number, cellY: number, cell: number, frameW: number, frameH: number, ox: number, oy: number): { x: number; y: number } {
  return {
    x: ox + cellX * cell + ((cell - frameW) / 2 | 0),
    y: oy + (cellY + 1) * cell - frameH
  }
}

/**
 * 解析叠层槽位的部件图像：占位符按帧清单 character.derivation 的登记取值——
 * {dir}=该帧的朝向（布局名）、{hair}/{body}/{outfit}/{prop}=外观（scene-core 的 botAppearance 产出）。
 * 需要道具而外观没有道具的槽位不画。
 */
export function resolvePart(slot: LayoutSlot, facing: string, appearance: Appearance): string | null {
  if (slot.requires?.prop === true && appearance.prop === null) {
    return null
  }
  if (slot.requires?.outfit !== undefined && slot.requires.outfit !== appearance.outfit) {
    return null
  }
  const values: Record<string, string> = {
    dir: facing,
    hair: appearance.hair,
    body: appearance.body,
    outfit: appearance.outfit,
    prop: appearance.prop ?? ''
  }
  const part = slot.part.replace(/\{([a-z]+)\}/g, (_match, name: string) => values[name] ?? '')
  return part === '' || part.includes('{') ? null : part
}

/** 取某动作在指定朝向的首帧（index 最小）：首帧形态不播放动画。 */
export function firstFrame(atlas: Atlas, anim: string, facing: string): CharacterFrame | null {
  const frames = framesOfAnim(atlas, anim).filter((f) => f.resolvedDir === facing || f.dir === facing)
  return frames[0] ?? null
}

/** 按动作、朝向与帧序号选帧：reducedMotion 或静止时取首帧，行走时按 tick 轮播。 */
export function selectFrame(atlas: Atlas, anim: string, facing: string, index: number): CharacterFrame | null {
  const frames = framesOfAnim(atlas, anim).filter((f) => f.resolvedDir === facing || f.dir === facing)
  if (frames.length === 0) return null
  return frames[Math.abs(index) % frames.length] ?? null
}

function drawSprite(
  buffer: PixelBuffer,
  atlas: Atlas,
  origin: { x: number; y: number },
  frameW: number,
  appearance: Appearance,
  facing: string,
  status: string,
  moving: boolean,
  tick: number,
  reducedMotion: boolean,
  scale: number
): void {
  const anim = moving && !reducedMotion ? 'walk' : (atlas.derivation.stateAnims[status] ?? 'idle')
  const frameIndex = moving && !reducedMotion ? tick : 0
  const frame =
    selectFrame(atlas, anim, facing, frameIndex) ??
    firstFrame(atlas, 'idle', facing) ??
    firstFrame(atlas, 'idle', 'down')
  if (frame === null) return
  const palette = paletteFor(atlas, appearance, null)
  const slots = atlas.layouts.get(frame.layout) ?? []
  for (const slot of slots) {
    const partId = resolvePart(slot, frame.resolvedDir, appearance)
    if (partId === null) continue
    const image: AtlasImage | undefined = atlas.images.get(partId)
    if (image === undefined) continue
    blitRect(buffer, {
      source: readImageIndices(atlas, image),
      sourceWidth: image.width,
      sourceHeight: image.height,
      sourceX: 0,
      sourceY: 0,
      width: image.width,
      height: image.height,
      destX: origin.x + slot.dx * scale,
      destY: origin.y + (slot.dy + frame.bob) * scale,
      scale,
      palette
    })
  }
  // 状态图标：形状与颜色都来自帧清单（不只靠颜色），画在小人头顶正上方
  const icon = atlas.statusIcons.find((i) => i.state === status)
  if (icon === undefined) return
  const image = atlas.images.get(icon.image)
  if (image === undefined) return
  blitRect(buffer, {
    source: readImageIndices(atlas, image),
    sourceWidth: image.width,
    sourceHeight: image.height,
    sourceX: 0,
    sourceY: 0,
    width: image.width,
    height: image.height,
    destX: origin.x + ((frameW - image.width * scale) / 2 | 0),
    destY: origin.y - image.height * scale,
    scale,
    palette: atlas.palette.map((p) => p.rgba)
  })
}
