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
import { directionToward } from '../../main/scene/interaction'
import { CELL_CORRIDOR, CELL_DOOR, CELL_FLOOR, CELL_OPEN_FLOOR, CELL_WALL, type Cell, cellKind, type FloorLayout, openAreaSeat, type RoomBox } from '../../main/scene/layout'
import { roomFriendshipDecorations } from './town-friendship'
import { type Scene, type SceneBot } from '../../main/scene/scene'
import { INWORLD_PALETTE_SLOTS, type InworldDrawLayer } from './inworld-info'
import { frameIndexFor, stepOffset } from './animation-clock'
import { blitRect, createBuffer, type PixelBuffer } from './blit'
import { DONE_PARTICLE_SIZE, DONE_PARTICLE_SLOT, doneEffectFor, type DoneEffect } from './done-effect'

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

/**
 * 家具摆放表（electron-office-scene-furniture，design 决策 furniture-placement-table、furniture-open-area、
 * screenshot-reviewed-desk-placement）。
 * 数组顺序即保留优先级（从高到低）：逐项把候选目标格分配给家具，越出房间内部、压到门格或已被更高优先级家具占用的项省略，
 * 所以放不下时按 白板 → 显示器与工位桌 → 便签墙 → 目标条 → 沙发 → 绿植 的顺序省略。
 * 工位桌与显示器是一对：工位桌在工位格正下方一格 (seat.x, seat.y+1)，显示器在桌右侧一格 (seat.x+1, seat.y+1)（对齐原型 #.dmdm#；
 * 角色帧 32×48 只向上伸出工位格上方两格，桌这一行不被坐着的小人遮挡）。一对的两格共用一次占位检查，任一格不可用则整对省略、不占格。
 * 家具是纯装饰层：只读已产出的布局，不改场景、工位格、访客位与可走性，摆放计算不读视口。
 */
interface FurnitureTarget {
  readonly x: number
  readonly y: number
  /** 画在该格的瓦片 id。 */
  readonly tile: string
}

interface FurnitureRule {
  readonly id: string
  /** 候选目标：每一项是不可分割的一组（单件家具一格，工位桌与显示器两格），整组都可用才落定。 */
  readonly targets: (room: RoomBox) => readonly (readonly FurnitureTarget[])[]
}

const at = (x: number, y: number, tile: string): FurnitureTarget => ({ x, y, tile })

/** 一个座位的工位桌与显示器：工位桌在座位正下方一格、显示器在桌右侧一格（房间工位与开放区座位共用）。 */
function seatDeskPair(seat: { readonly x: number; readonly y: number }): readonly FurnitureTarget[] {
  return [at(seat.x, seat.y + 1, 'desk'), at(seat.x + 1, seat.y + 1, 'monitor')]
}

const ROOM_FURNITURE_RULES: readonly FurnitureRule[] = [
  // 绿植：房间内部右下
  { id: 'plant', targets: (room) => [[at(room.interior.x + room.interior.width - 1, room.interior.y + room.interior.height - 1, 'plant')]] },
  // 沙发：房间内部左下
  { id: 'sofa', targets: (room) => [[at(room.interior.x, room.interior.y + room.interior.height - 1, 'sofa')]] },
  // 目标条：门同列的内部顶行
  { id: 'goal-bar', targets: (room) => [[at(room.door.x, room.interior.y, 'goal-bar')]] },
  // 便签墙：房间内部右上
  { id: 'sticky-wall', targets: (room) => [[at(room.interior.x + room.interior.width - 1, room.interior.y, 'sticky-wall')]] },
  // 工位桌与显示器：每个工位格正下方一格工位桌、桌右侧一格显示器
  { id: 'seat-desk', targets: (room) => room.seats.map(seatDeskPair) },
  // 白板：房间内部左上
  { id: 'whiteboard', targets: (room) => [[at(room.interior.x, room.interior.y, 'whiteboard')]] }
]

/** 一件落定的家具：目标格与画在该格的瓦片 id（一件一格一块瓦片）。 */
export interface PlacedFurniture {
  readonly id: string
  readonly x: number
  readonly y: number
  readonly tiles: readonly string[]
}

function inRect(x: number, y: number, rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
}

/**
 * 按保留优先级逐组分配格子：一组内的每一格都须通过 free 检查且未被占用才整组落定（先判定后渲染），
 * 落定时逐格放置并标记占用；任一格不通过则整组省略、一格也不占。
 */
function allocate(
  groupsByPriority: readonly { readonly id: string; readonly groups: readonly (readonly FurnitureTarget[])[] }[],
  free: (target: FurnitureTarget) => boolean
): PlacedFurniture[] {
  const occupied = new Set<string>()
  const placed: PlacedFurniture[] = []
  for (const { id, groups } of groupsByPriority) {
    for (const group of groups) {
      if (!group.every((target) => free(target) && !occupied.has(`${target.x},${target.y}`))) continue
      for (const { x, y, tile } of group) {
        occupied.add(`${x},${y}`)
        placed.push({ id, x, y, tiles: [tile] })
      }
    }
  }
  return placed
}

/** 按 ROOM_FURNITURE_RULES 分配一间房的家具：目标格须在房间内部且不是门格，已被更高优先级家具占用的省略。 */
export function placeRoomFurniture(room: RoomBox): PlacedFurniture[] {
  const free = (target: FurnitureTarget): boolean =>
    inRect(target.x, target.y, room.interior) && !(target.x === room.door.x && target.y === room.door.y)
  return allocate(
    ROOM_FURNITURE_RULES.map((rule) => ({ id: rule.id, groups: rule.targets(room) })),
    free
  )
}

/**
 * 开放工位区的家具：每个开放区座位正下方一格工位桌、桌右侧一格显示器（与房间工位同一对规则），
 * 两格都须落在开放区内且未被占用，否则整对跳过；不画房间专属家具。
 */
export function placeOpenAreaFurniture(layout: FloorLayout): PlacedFurniture[] {
  const area = layout.openArea
  if (area === null) return []
  const groups: (readonly FurnitureTarget[])[] = []
  for (let index = 0; index < layout.openSeatCount; index++) {
    const seat = openAreaSeat(layout, index)
    if (seat === null) continue
    groups.push(seatDeskPair(seat))
  }
  return allocate([{ id: 'open-seat-desk', groups }], (target) => inRect(target.x, target.y, area))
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
  /** 系统开启 prefers-reduced-motion：不播放帧轮播与格间位移，走动中的小人直接画在目标格。 */
  reducedMotion?: boolean
  /** 团队偏好 motion 为 quiet：与减少动态效果同口径。 */
  quiet?: boolean
  /** 动画相位（动画时钟的拍数）：非行走状态与行走的帧序号都由它按帧数取模。 */
  animPhase?: number
  /** 上一拍的场景：走动中的小人从上一格插值到当前格；首帧（null）与跨层切换不插值。 */
  prevScene?: Scene | null
  /** 当前拍的进度 0 到 1：0 落在上一格、1 对齐当前格；只在有 Bot 走动时由调用方按 requestAnimationFrame 推进。 */
  stepProgress?: number
  /** 悬停高亮（electron-office-scene-hit-targets）：给目标房间包围盒或小人身体框在最上层画高亮框；缺省不画。 */
  highlight?: Highlight | null
  /**
   * 好感度心数（pixel-town-friendship）：botId → 0..10 颗心。按固定家工位（RoomBox.seats）在工位旁画装饰瓦片，
   * 画在家具层之上、信息面板与小人层之下；缺省 / 空表 / 0 心时一笔不画，缓冲与不传时逐字节一致。
   */
  friendship?: ReadonlyMap<string, number>
  /**
   * 建筑内部场景内只读信息面板的图形层（electron-office-inworld-info）：面板底、边框、状态形状、勾选框、进度分段与工具标记，
   * 画在家具层之上、小人层之下；缺省（或 null）时一笔不画，缓冲与不传时逐字节一致。
   */
  inworld?: InworldDrawLayer | null
  /**
   * 玩家化身的绘制态（pixel-office-player-avatar）：不传或 null 时一笔不画、缓冲与既有逐字节一致；
   * 建筑内部只画在室内的化身（roomId 非 null），由调用方保证传入的就是当前房间里的化身。
   */
  avatar?: AvatarDrawState | null
}

/**
 * 玩家化身的绘制态：cell 是当前格（移动中为本步的目标格），prevCell 是正在走的步的起点格（不在走时为 null）；
 * moving 且非静态态时从 prevCell 插值到 cell。与小人共用取帧、叠层与画家序，不画状态图标。
 */
export interface AvatarDrawState {
  readonly cell: Cell
  readonly prevCell: Cell | null
  readonly facing: string
  readonly moving: boolean
  readonly roomId: string | null
  readonly appearance: Appearance
}

/** 悬停高亮目标：房间包围盒（kind=room，id=roomId）或小人身体框（kind=bot，id=botId / agentId）。 */
export interface Highlight {
  readonly kind: 'room' | 'bot'
  readonly id: string
}

/** 一格的边长（源像素）：图集瓦片为 16 像素，热区几何与镜头取景同一口径。 */
export const TILE_PX = 16

/**
 * 小人帧（32×48）里不透明身体所占的矩形（帧内源像素，半开区间）：小人热区与悬停高亮框共用（design 决策 bot-hotspot-body-rect）。
 * 横向宽 16 源像素、对齐座位列宽；纵向避开头顶与脚底的全透明行。
 */
export const SPRITE_BODY = { x: 8, y: 5, width: 16, height: 38 } as const

function worldOrigin(cellX: number, cellY: number, frame: { readonly width: number; readonly height: number }): { x: number; y: number } {
  return {
    x: cellX * TILE_PX + ((TILE_PX - frame.width) / 2 | 0),
    y: (cellY + 1) * TILE_PX - frame.height
  }
}

/**
 * 小人帧在世界源像素坐标（未缩放、不含镜头偏移）里的左上角，落点规则与小人层一致：
 * 静态态（减少动态效果或 quiet）下走动中的小人直接取目标格，否则按节拍进度在上一格与当前格之间插值。
 * 供场景热区几何复用（electron-office-scene-hit-targets）；不在当前楼层或没有格时为 null。
 */
export function spriteWorldOrigin(
  who: { readonly id: string; readonly floorId: string; readonly cell: { readonly x: number; readonly y: number } | null; readonly moving: boolean; readonly targetCell: { readonly x: number; readonly y: number } | null },
  previous: Scene | null,
  staticFrames: boolean,
  progress: number,
  frame: { readonly width: number; readonly height: number }
): { x: number; y: number } | null {
  if (who.cell === null) return null
  if (!who.moving) return worldOrigin(who.cell.x, who.cell.y, frame)
  if (staticFrames) {
    const at = who.targetCell ?? who.cell
    return worldOrigin(at.x, at.y, frame)
  }
  const base = worldOrigin(who.cell.x, who.cell.y, frame)
  const prev = previous === null ? null : (previous.bots.find((p) => p.botId === who.id) ?? null)
  const offset = stepOffset(prev, { floorId: who.floorId, cell: who.cell }, progress, TILE_PX)
  return { x: base.x + offset.x, y: base.y + offset.y }
}

export function drawFloor(input: DrawFloorInput): PixelBuffer {
  const { scene, floorId, atlas, view, background } = input
  // 减少动态效果或 quiet：恒取首帧，不做格间位移
  const staticFrames = input.reducedMotion === true || input.quiet === true
  const animPhase = input.animPhase ?? 0
  const stepProgress = input.stepProgress ?? 1
  const prevScene = input.prevScene ?? null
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
  // 把一块瓦片图像画到楼层格 (gx, gy)：家具层与瓦片层共用
  const paintTile = (image: AtlasImage, gx: number, gy: number): void => {
    blitRect(buffer, {
      source: readImageIndices(atlas, image),
      sourceWidth: image.width,
      sourceHeight: image.height,
      sourceX: 0,
      sourceY: 0,
      width: image.width,
      height: image.height,
      destX: ox + gx * cell,
      destY: oy + gy * cell,
      scale: view.scale,
      palette: tilePalette
    })
  }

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
      paintTile(image, gx, gy)
    }
  }

  // 2. 家具层：瓦片之上、小人之下（electron-office-scene-furniture）。摆放只读布局；
  //    视口只用来跳过整格落在视口外的项（blitRect 自身也会裁剪），摆放计算不读视口。
  const furniture: PlacedFurniture[] = []
  for (const room of layout.rooms) furniture.push(...placeRoomFurniture(room))
  furniture.push(...placeOpenAreaFurniture(layout))
  for (const item of furniture) {
    const px = ox + item.x * cell
    const py = oy + item.y * cell
    if (px >= view.width || py >= view.height || px + cell <= 0 || py + cell <= 0) continue
    for (const tileId of item.tiles) {
      const image = tileImage(atlas, tileId)
      // 图集缺该瓦片时跳过这一件，不报错，其余家具照常
      if (image === null) continue
      paintTile(image, item.x, item.y)
    }
  }

  // 2a'. 好感装饰层（pixel-town-friendship）：家具之上、信息面板与小人之下。只按固定家工位（RoomBox.seats 的 botId）取 town-friendship.ts
  //      的 roomFriendshipDecorations（已裁到 room.interior 内），不读 scene.bots 的当前格 / 楼层——Bot 被委派到别处时装饰仍留在家的工位旁。
  //      视口外整格跳过；缺 friendship 时零记录。
  if (input.friendship !== undefined && input.friendship !== null) {
    for (const room of layout.rooms) {
      for (const item of roomFriendshipDecorations(room, input.friendship)) {
        const px = ox + item.x * cell
        const py = oy + item.y * cell
        if (px >= view.width || py >= view.height || px + cell <= 0 || py + cell <= 0) continue
        const image = tileImage(atlas, item.tile)
        if (image === null) continue
        paintTile(image, item.x, item.y)
      }
    }
  }

  // 2b. 信息面板图形层（electron-office-inworld-info）：家具之上、小人之下。色块的世界源像素矩形由纯逻辑 inworld-info.ts 给出，
  //     这里只按 INWORLD_PALETTE_SLOTS 解析图集调色板槽位填色；不传 inworld 时一笔不画。
  if (input.inworld !== undefined && input.inworld !== null) paintInworld(buffer, atlas, input.inworld, view, ox, oy)

  // 3. 小人层：格 y 升序（画家序：下方的盖住上方的），同 y 按 x 升序。
  //    举手等你处理的小人与玩家化身同房间时面向化身（表现层覆盖，不改场景）；完成态小人在正常动效下带打勾跳动与粒子。
  const frameW = atlas.characterFrame.width * view.scale
  const frameH = atlas.characterFrame.height * view.scale
  const avatar = input.avatar ?? null
  const doneIcon = atlas.statusIcons.find((i) => i.state === 'done')
  const doneImage = doneIcon === undefined ? undefined : atlas.images.get(doneIcon.image)
  const spriteDone = (bot: SceneBot): DoneEffect | null =>
    staticFrames || bot.status !== 'done' || doneImage === undefined
      ? null
      : doneEffectFor(bot, scene.tick, atlas.characterFrame.width, atlas.characterFrame.height, doneImage.width, doneImage.height)
  const sprites: { y: number; x: number; draw: () => void }[] = []
  for (const bot of scene.bots) {
    if (bot.floorId !== floorId || bot.cell === null) continue
    const origin = botOrigin(bot, prevScene, staticFrames, stepProgress, cell, frameW, frameH, ox, oy)
    if (outsideViewport(origin, frameW, frameH, view)) continue
    const appearance = scene.appearanceOf(bot.botId)
    const facing = avatarFacingOverride(bot, avatar, floorId) ?? bot.facing
    const done = spriteDone(bot)
    sprites.push({
      y: origin.y,
      x: origin.x,
      draw: () => drawSprite(buffer, atlas, origin, frameW, appearance, facing, bot.status, bot.moving, animPhase, staticFrames, view.scale, done)
    })
  }
  for (const agent of scene.agents) {
    if (agent.floorId !== floorId || agent.cell === null) continue
    const origin = spriteOrigin(agent.cell.x, agent.cell.y, cell, frameW, frameH, ox, oy)
    if (outsideViewport(origin, frameW, frameH, view)) continue
    const appearance = scene.agentAppearanceOf(agent.agentId)
    sprites.push({
      y: origin.y,
      x: origin.x,
      // Agent 小人不走动插值，但与 Bot 用同一套取帧规则
      draw: () => drawSprite(buffer, atlas, origin, frameW, appearance, agent.facing, agent.status, agent.moving, animPhase, staticFrames, view.scale)
    })
  }
  // 玩家化身（pixel-office-player-avatar）：建筑内部只画在当前房间里的化身；室外的化身不在室内画面出现。
  //    取帧与小人相同（走动取 walk、待机取 idle），减少动态效果或 quiet 取首帧并直接画在目标格、不插值；不画状态图标。
  if (avatar !== null && avatar.roomId !== null) {
    const base = spriteOrigin(avatar.cell.x, avatar.cell.y, cell, frameW, frameH, ox, oy)
    const stepping = avatar.moving && !staticFrames && avatar.prevCell !== null
    const offset = stepping ? stepOffset({ floorId, cell: avatar.prevCell }, { floorId, cell: avatar.cell }, stepProgress, cell) : { x: 0, y: 0 }
    const origin = { x: base.x + offset.x, y: base.y + offset.y }
    if (!outsideViewport(origin, frameW, frameH, view)) {
      sprites.push({
        y: origin.y,
        x: origin.x,
        draw: () => drawSprite(buffer, atlas, origin, frameW, avatar.appearance, avatar.facing, null, avatar.moving, animPhase, staticFrames, view.scale)
      })
    }
  }
  // 画家序按落点（脚底基线）：走动插值与静态态画到目标格时，落点可能不在当前格
  sprites.sort((a, b) => a.y - b.y || a.x - b.x)
  for (const s of sprites) s.draw()

  // 4. 悬停高亮（electron-office-scene-hit-targets）：最上层给目标房间包围盒或小人身体框画 2 源像素高亮框。
  //    外侧 1 像素取调色板最暗色、内侧 1 像素取最亮色：墙面与白板本身就用最亮色，单色框落在墙上看不见。
  //    没有 highlight（或目标不在当前楼层）时一笔不画，缓冲与不传 highlight 逐字节一致。
  if (input.highlight !== undefined && input.highlight !== null) {
    const rect = highlightRect(input.highlight, scene, layout, prevScene, staticFrames, stepProgress, cell, frameW, frameH, ox, oy)
    if (rect !== null) paintHighlight(buffer, atlas, rect, view)
  }
  return buffer
}

/** 高亮框在缓冲里的矩形（物理像素）：房间取包围盒，小人取当前落点的身体框；目标不在当前楼层时为 null。 */
function highlightRect(
  highlight: Highlight,
  scene: Scene,
  layout: FloorLayout,
  prevScene: Scene | null,
  staticFrames: boolean,
  progress: number,
  cell: number,
  frameW: number,
  frameH: number,
  ox: number,
  oy: number
): { x: number; y: number; width: number; height: number } | null {
  if (highlight.kind === 'room') {
    const room = layout.rooms.find((box) => box.roomId === highlight.id)
    return room === undefined ? null : { x: ox + room.x * cell, y: oy + room.y * cell, width: room.width * cell, height: room.height * cell }
  }
  const scale = Math.round(cell / TILE_PX)
  const body = (origin: { x: number; y: number }): { x: number; y: number; width: number; height: number } => ({
    x: origin.x + SPRITE_BODY.x * scale,
    y: origin.y + SPRITE_BODY.y * scale,
    width: SPRITE_BODY.width * scale,
    height: SPRITE_BODY.height * scale
  })
  const bot = scene.bots.find((b) => b.botId === highlight.id)
  if (bot !== undefined) {
    if (bot.floorId !== layout.floorId || bot.cell === null) return null
    return body(botOrigin(bot, prevScene, staticFrames, progress, cell, frameW, frameH, ox, oy))
  }
  const agent = scene.agents.find((a) => a.agentId === highlight.id)
  if (agent === undefined || agent.floorId !== layout.floorId || agent.cell === null) return null
  return body(spriteOrigin(agent.cell.x, agent.cell.y, cell, frameW, frameH, ox, oy))
}

/** 调色板里最亮或最暗的不透明色（按 r+g+b 之和，并列取下标小者）：高亮框颜色只取 atlas 调色板，不新增色值。 */
function paletteExtreme(atlas: Atlas, which: 'bright' | 'dark'): Rgba {
  let best = -1
  let bestSum = which === 'bright' ? -1 : Number.MAX_SAFE_INTEGER
  atlas.palette.forEach((entry, index) => {
    const { r, g, b, a } = entry.rgba
    if (a === 0) return
    const sum = r + g + b
    if (which === 'bright' ? sum > bestSum : sum < bestSum) {
      best = index
      bestSum = sum
    }
  })
  return atlas.palette[best === -1 ? 0 : best].rgba
}

/** 在缓冲里填一个矩形（裁剪到缓冲范围，越界部分静默丢弃）。 */
function fillRectClipped(buffer: PixelBuffer, x: number, y: number, width: number, height: number, colour: Rgba): void {
  const x0 = Math.max(0, Math.round(x))
  const y0 = Math.max(0, Math.round(y))
  const x1 = Math.min(buffer.width, Math.round(x + width))
  const y1 = Math.min(buffer.height, Math.round(y + height))
  for (let py = y0; py < y1; py++) {
    for (let px = x0; px < x1; px++) {
      const o = (py * buffer.width + px) * 4
      buffer.data[o] = colour.r
      buffer.data[o + 1] = colour.g
      buffer.data[o + 2] = colour.b
      buffer.data[o + 3] = 255
    }
  }
}

/** 画信息面板图形层：逐块把世界源像素矩形按整数倍放大后填调色板槽位的颜色；图集缺该槽位时跳过这一块，不报错，其余照常。 */
function paintInworld(buffer: PixelBuffer, atlas: Atlas, layer: InworldDrawLayer, view: Viewport, ox: number, oy: number): void {
  const scale = view.scale
  for (const mark of layer.marks) {
    const entry = atlas.paletteByName.get(INWORLD_PALETTE_SLOTS[mark.slot])
    if (entry === undefined) continue
    fillRectClipped(buffer, ox + mark.rect.x * scale, oy + mark.rect.y * scale, mark.rect.width * scale, mark.rect.height * scale, entry.rgba)
  }
}

/** 画 2 源像素高亮框：外侧一圈最暗色、内侧一圈最亮色，两圈都落在目标矩形之内。 */
function paintHighlight(buffer: PixelBuffer, atlas: Atlas, rect: { x: number; y: number; width: number; height: number }, view: Viewport): void {
  const s = view.scale
  if (rect.width < 4 * s || rect.height < 4 * s) return
  const dark = paletteExtreme(atlas, 'dark')
  const bright = paletteExtreme(atlas, 'bright')
  const { x, y, width: w, height: h } = rect
  // 外圈（最暗）
  fillRectClipped(buffer, x, y, w, s, dark)
  fillRectClipped(buffer, x, y + h - s, w, s, dark)
  fillRectClipped(buffer, x, y + s, s, h - 2 * s, dark)
  fillRectClipped(buffer, x + w - s, y + s, s, h - 2 * s, dark)
  // 内圈（最亮）
  fillRectClipped(buffer, x + s, y + s, w - 2 * s, s, bright)
  fillRectClipped(buffer, x + s, y + h - 2 * s, w - 2 * s, s, bright)
  fillRectClipped(buffer, x + s, y + 2 * s, s, h - 4 * s, bright)
  fillRectClipped(buffer, x + w - 2 * s, y + 2 * s, s, h - 4 * s, bright)
}

/**
 * Bot 的落点：走动中且不处于静态态时加格间偏移（上一格 → 当前格按节拍进度，取整数像素，到达时对齐格坐标）；
 * 减少动态效果或 quiet 时走动中的 Bot 直接画在目标格（没有目标格取当前格），不逐格移动、不插值
 * （规格 pixel-office-a11y-minimal 的 reduced-motion 场景：小人直接出现在目标位置）。
 */
function botOrigin(bot: SceneBot, prevScene: Scene | null, staticFrames: boolean, progress: number, cell: number, frameW: number, frameH: number, ox: number, oy: number): { x: number; y: number } {
  if (bot.cell === null || !bot.moving) {
    return bot.cell === null ? { x: 0, y: 0 } : spriteOrigin(bot.cell.x, bot.cell.y, cell, frameW, frameH, ox, oy)
  }
  if (staticFrames) {
    const at = bot.targetCell ?? bot.cell
    return spriteOrigin(at.x, at.y, cell, frameW, frameH, ox, oy)
  }
  const base = spriteOrigin(bot.cell.x, bot.cell.y, cell, frameW, frameH, ox, oy)
  const prev = prevScene === null ? null : (prevScene.bots.find((p) => p.botId === bot.botId) ?? null)
  const offset = stepOffset(prev, bot, progress, cell)
  return { x: base.x + offset.x, y: base.y + offset.y }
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

/**
 * 某动作在指定朝向可用的帧（electron-office-actor-interaction）：先取 dir 恰为该朝向的帧，
 * 没有再退回 resolvedDir（布局朝向）等于该朝向的帧——朝左只取左帧、朝右只取翻转的右帧，同一朝向不混入翻转帧。
 * 待机与工作动作只有朝下的帧：朝左、右、上时退回布局朝向也找不到，由调用方回退到朝下的待机首帧。
 */
function framesForFacing(atlas: Atlas, anim: string, facing: string): readonly CharacterFrame[] {
  const frames = framesOfAnim(atlas, anim)
  const exact = frames.filter((f) => f.dir === facing)
  return exact.length > 0 ? exact : frames.filter((f) => f.resolvedDir === facing)
}

/** 取某动作在指定朝向的首帧（index 最小）：首帧形态不播放动画。 */
export function firstFrame(atlas: Atlas, anim: string, facing: string): CharacterFrame | null {
  return framesForFacing(atlas, anim, facing)[0] ?? null
}

/** 按动作、朝向与帧序号选帧（帧序号由 frameIndexFor 按动画相位与帧数取模得到）。 */
export function selectFrame(atlas: Atlas, anim: string, facing: string, index: number): CharacterFrame | null {
  const frames = framesForFacing(atlas, anim, facing)
  if (frames.length === 0) return null
  return frames[Math.abs(index) % frames.length] ?? null
}

/** 某动作在指定朝向登记的帧数（帧清单）；没登记该朝向为 0。 */
export function frameCountOf(atlas: Atlas, anim: string, facing: string): number {
  return framesForFacing(atlas, anim, facing).length
}

/**
 * 建筑内部里举手等你处理的小人面对同一房间的玩家化身（interaction 的表现层覆盖，不改 Scene 与格子）：
 * 化身在室内、小人 status 为 waiting、currentRoomId 与化身的 roomId 相同且在同一楼层、两格不同时，
 * 表现朝向取从小人格指向化身的朝向（主导轴 x 优先）；同格没有方向、不同房间、没有化身或不是 waiting 时返回 null，沿用场景 facing。
 */
export function avatarFacingOverride(bot: SceneBot, avatar: AvatarDrawState | null, floorId: string): string | null {
  if (avatar === null || avatar.roomId === null || bot.status !== 'waiting') return null
  if (bot.currentRoomId !== avatar.roomId || bot.floorId !== floorId || bot.cell === null) return null
  if (bot.cell.x === avatar.cell.x && bot.cell.y === avatar.cell.y) return null
  return directionToward(bot.cell, avatar.cell)
}

function drawSprite(
  buffer: PixelBuffer,
  atlas: Atlas,
  origin: { x: number; y: number },
  frameW: number,
  appearance: Appearance,
  facing: string,
  status: string | null,
  moving: boolean,
  animPhase: number,
  staticFrames: boolean,
  scale: number,
  /** 完成动效（status 为 done 的 Bot）；减少动态效果或 quiet 时传 null，只画静态图标。 */
  done: DoneEffect | null = null
): void {
  // 取帧按状态动画（帧清单 stateAnims）与动画相位：走动且非静态态取 walk，其余取状态对应的动作；
  // 减少动态效果或 quiet 时恒取首帧（error、done 等单帧动作自然恒定）
  // status 为 null 是玩家化身：走动取 walk、待机取 idle，且不画状态图标
  const anim = moving && !staticFrames ? 'walk' : (status === null ? 'idle' : (atlas.derivation.stateAnims[status] ?? 'idle'))
  const frameIndex = frameIndexFor(animPhase, frameCountOf(atlas, anim, facing), staticFrames)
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
  // 状态图标：形状与颜色都来自帧清单（不只靠颜色），画在小人头顶正上方。
  // 完成动效（electron-office-actor-interaction）：正常动效下打勾图标按完成年龄上下跳动，四周画出四粒 2×2 的 status.done 色粒子；
  // 没有完成动效时图标落点与不传时逐像素一致。
  if (status === null) return
  const icon = atlas.statusIcons.find((i) => i.state === status)
  if (icon === undefined) return
  const image = atlas.images.get(icon.image)
  if (image === undefined) return
  const iconDy = done === null ? 0 : done.iconDy
  blitRect(buffer, {
    source: readImageIndices(atlas, image),
    sourceWidth: image.width,
    sourceHeight: image.height,
    sourceX: 0,
    sourceY: 0,
    width: image.width,
    height: image.height,
    destX: origin.x + ((frameW - image.width * scale) / 2 | 0),
    destY: origin.y + (-image.height + iconDy) * scale,
    scale,
    palette: atlas.palette.map((p) => p.rgba)
  })
  if (done !== null) {
    const colour = atlas.paletteByName.get(DONE_PARTICLE_SLOT)?.rgba
    if (colour !== undefined) {
      const size = DONE_PARTICLE_SIZE * scale
      for (const particle of done.particles) {
        fillRectClipped(buffer, origin.x + particle.x * scale, origin.y + particle.y * scale, size, size, colour)
      }
    }
  }
}
