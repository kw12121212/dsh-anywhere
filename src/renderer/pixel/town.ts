/**
 * 小镇全景的视图模型与取景几何（纯逻辑，不依赖 DOM、Canvas、Preact 与 Electron API）。
 * 输入是 scene-core 的 Scene 与小镇布局；本模块只做派生——小镇 / 广场 / 街区取景矩形、屋顶取色编号、
 * 活动迹象集合（亮窗与「!」）与 DOM 街区与建筑列表的唯一视图模型。不改场景模型、布局、寻路与 golden。
 *
 * 规格依据：pixel-office-three-level-navigation（两级导航：小镇全景 → 建筑内部，街区不是独立层级）、
 * pixel-office-overview-display（DOM 街区与建筑列表、有人工作亮窗、等待处理亮「!」）、pixel-office-camera（小镇全景取景）。
 */

import type { FloorLayout, Rect, RoomBox } from '../../main/scene/layout'
import { townBlockOrder } from '../../main/scene/layout'
import type { Scene } from '../../main/scene/scene'
import { codepointCompare } from '../../main/scene/spec'
import type { FramingRect } from './camera'
import { TILE_PX } from './draw-floor'

// —— 取景矩形（世界源像素）——

/** 小镇取景：整张小镇布局换算源像素，顶部多留一行（y 从 −16 起）给建筑上方的「!」。 */
export function townFraming(layout: { readonly width: number; readonly height: number }): FramingRect {
  return { x: 0, y: -TILE_PX, width: layout.width * TILE_PX, height: (layout.height + 1) * TILE_PX }
}

/** 把格矩形换算成源像素矩形，并向四周各扩 pad 格（广场与街区取景共用的换算）。 */
function padCells(rect: Rect, pad: number): FramingRect {
  return {
    x: (rect.x - pad) * TILE_PX,
    y: (rect.y - pad) * TILE_PX,
    width: (rect.width + 2 * pad) * TILE_PX,
    height: (rect.height + 2 * pad) * TILE_PX
  }
}

/** 广场取景：镇中心广场的开放区换算源像素，并向四周各扩 1 格。 */
export function plazaFraming(layout: { readonly openArea: Rect }): FramingRect {
  return padCells(layout.openArea, 1)
}

/** 某街区的建筑包围盒：按 scene.model.roomById 把布局 rooms 归到街区，街区内按 roomId 码点升序。 */
export function blockRooms(layout: FloorLayout, scene: Scene, blockId: string): RoomBox[] {
  return layout.rooms
    .filter((box) => scene.model.roomById.get(box.roomId)?.floorId === blockId)
    .sort((a, b) => codepointCompare(a.roomId, b.roomId))
}

/** 街区取景：该街区全部建筑包围盒的并集向四周各扩 1 格；没有建筑或未知街区返回 null（相机退回整镇取景）。 */
export function blockFraming(layout: FloorLayout, scene: Scene, blockId: string): FramingRect | null {
  const rooms = blockRooms(layout, scene, blockId)
  if (rooms.length === 0) return null
  let minX = Number.MAX_SAFE_INTEGER
  let minY = Number.MAX_SAFE_INTEGER
  let maxX = Number.MIN_SAFE_INTEGER
  let maxY = Number.MIN_SAFE_INTEGER
  for (const room of rooms) {
    minX = Math.min(minX, room.x)
    minY = Math.min(minY, room.y)
    maxX = Math.max(maxX, room.x + room.width)
    maxY = Math.max(maxY, room.y + room.height)
  }
  return padCells({ x: minX, y: minY, width: maxX - minX, height: maxY - minY }, 1)
}

// —— 屋顶取色与活动迹象 ——

/**
 * 全小镇建筑的屋顶取色编号（pixel-town-tileset 定稿的确定性取色规则）：按街区顺序（layout-block-order，
 * 含未归组房间所在的首街区）与街区内 roomId 码点升序从 0 连续编号；偶数号用 town-roof、奇数号用 town-roof-alt。
 * 返回 roomId → 编号；模型里查不到所属街区的房间不编号（画面按偶数号处理）。
 */
export function buildingIndexMap(layout: FloorLayout, scene: Scene): ReadonlyMap<string, number> {
  const order = townBlockOrder(
    scene.model.floors.map((floor) => floor.floorId),
    scene.model.rooms,
    scene.model.openFloorId
  )
  const index = new Map<string, number>()
  let next = 0
  for (const blockId of order) {
    for (const room of blockRooms(layout, scene, blockId)) index.set(room.roomId, next++)
  }
  return index
}

/** 有人工作的建筑：存在 Bot 满足 currentRoomId 等于该房间且 status 为 working（activity-lights-derivation）。 */
export function workingRoomIds(scene: Pick<Scene, 'bots'>): ReadonlySet<string> {
  const out = new Set<string>()
  for (const bot of scene.bots) {
    if (bot.status === 'working' && bot.currentRoomId !== null) out.add(bot.currentRoomId)
  }
  return out
}

/** 等待处理建筑上方「!」所在的格：包围盒顶行正上方一行、门列（包围盒水平居中）。 */
export function townAlertCell(room: RoomBox): { readonly x: number; readonly y: number } {
  return { x: room.x + Math.floor((room.width - 1) / 2), y: room.y - 1 }
}

// —— DOM 街区与建筑列表（唯一视图模型）——

/** 列表里的一栋建筑：群名、成员数与两项活动迹象。 */
export interface TownBuilding {
  readonly roomId: string
  /** 建筑所在的街区（分组）id；进入建筑内部时作为楼层键。 */
  readonly floorId: string
  /** 群名；缺失或为空串时为 null，由界面显示双语通用名称（不显示原始 id）。 */
  readonly name: string | null
  readonly memberCount: number
  /** 有 Bot 在该建筑内处于工作状态：窗户亮灯、列表标明有人工作。 */
  readonly working: boolean
  /** 有等待用户处理的项：建筑上方亮「!」、列表标明等待处理。 */
  readonly pending: boolean
}

/** 列表里的一个街区：按 scene.model.floors 顺序，建筑按 roomId 码点升序；没有建筑的街区也保留（是否显示由视图决定）。 */
export interface TownBlock {
  readonly blockId: string
  /** 街区（分组）名；缺失时为 null，由界面显示通用名称。 */
  readonly name: string | null
  readonly buildings: readonly TownBuilding[]
}

/** 镇中心广场（开放工位区）：没有建筑，Agent 与未归组的开放工位 Bot 的小人在此。 */
export interface TownPlaza {
  readonly floorId: string
  readonly name: string | null
  /** 广场开放工位的小人数（不含 Agent）。 */
  readonly openMemberCount: number
  readonly agentCount: number
}

export interface TownBlocks {
  readonly blocks: readonly TownBlock[]
  readonly plaza: TownPlaza
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>()

/**
 * DOM 街区与建筑列表的唯一视图模型（dom-list-signs-and-jump）：PixelShell 的全景列表只读这里，不再用 shell.ts:buildOverview。
 * 街区按 scene.model.floors 顺序（分组按 state.sections 数组顺序，开放工位区恒在最后），街区内建筑按 roomId 码点升序；
 * workingRoomIds 由 workingRoomIds(scene) 派生，pendingRoomIds 沿用 shell.ts 既有 pendingByRoom 的等待判定。
 */
export function buildTownBlocks(scene: Scene, pendingRoomIds: ReadonlySet<string> = EMPTY_SET, working: ReadonlySet<string> = EMPTY_SET): TownBlocks {
  const blocks: TownBlock[] = []
  for (const floor of scene.model.floors) {
    const buildings: TownBuilding[] = scene.model.rooms
      .filter((room) => room.floorId === floor.floorId)
      .sort((a, b) => codepointCompare(a.roomId, b.roomId))
      .map((room) => ({
        roomId: room.roomId,
        floorId: room.floorId,
        name: room.name,
        memberCount: room.members.length,
        working: working.has(room.roomId),
        pending: pendingRoomIds.has(room.roomId)
      }))
    blocks.push({ blockId: floor.floorId, name: floor.name, buildings })
  }
  const openFloor = scene.model.floors.find((floor) => floor.floorId === scene.model.openFloorId) ?? null
  return {
    blocks,
    plaza: {
      floorId: scene.model.openFloorId,
      name: openFloor?.name ?? null,
      openMemberCount: scene.model.openMembers.length,
      agentCount: scene.model.agents.length
    }
  }
}
