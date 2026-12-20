// 场景可点热区几何（electron-office-scene-hit-targets）：纯逻辑，零 node/DOM 依赖，风格同 camera.ts 与 animation-clock.ts。
// 按镜头帧、视口、小镇布局与场景算出叠在画布上方的透明热区矩形（相对 .pixel-floor__stage 的 CSS 像素）并给出空间顺序，
// 外加拖拽阈值判定；按钮的渲染、事件协调与文案留在 PixelShell.tsx。
// 规格依据：pixel-office-scene-hit-targets（小镇全景每栋建筑一个热区；建筑内部每个小人一个热区，限定在身体列宽内，
// 不遮挡白板、目标条、便签墙；白板、便签墙、目标条、成员名牌各一个热区；随镜头与场景实时对齐；Tab 顺序按空间顺序稳定）；
// pixel-office-bulletin-board（小镇全景另有一个两格宽的公告栏热区，按同一裁剪与空间顺序排入 Tab 顺序，建筑内部不生成）；
// pixel-office-town-calendar（广场顶行最右一格的日历牌也是一个单格热区，同一口径）。
// pixel-town-farm-map（小镇全景东侧主路行最东格的农场路牌是一个单格热区，同一口径；农场视图里每株作物一个单格热区，
// 由 computeFarmHitTargets 按农场几何算出）。
// pixel-town-daily-news（广场开放区顶行倒数第二格的信箱是一个单格热区，动作 open-mailbox，同一口径；建筑内部不生成）。

import type { FloorLayout, RoomBox } from '../../main/scene/layout'
import type { Scene } from '../../main/scene/scene'
import { codepointCompare } from '../../main/scene/spec'
import type { FarmCrops, FarmCrop, FarmPlot } from './farm-crops'
import { farmCropEntries } from './farm-harvest'
import { farmSignCell, type FarmLayout } from './farm-map'
import type { CameraFrame } from './camera'
import { SPRITE_BODY, spriteWorldOrigin, TILE_PX } from './draw-floor'
import { bulletinBoardRect } from './bulletin-board'
import { mailboxInteractables } from './town-daily-news'
import { projectBoardInteractables } from './town-development'
import { calendarBoardRect } from './town-calendar'

/** 热区类别：小镇全景里的建筑（kind 为 room，进入建筑内部）、公告栏、日历牌、农场路牌、社区告示牌与信箱；建筑内部的小人与四类对象；农场里的作物。 */
export type HitKind =
  | 'room'
  | 'bot'
  | 'whiteboard'
  | 'sticky-wall'
  | 'goal-bar'
  | 'member-nameplate'
  | 'bulletin-board'
  | 'calendar-board'
  | 'farm-sign'
  /** 社区告示牌（pixel-town-development）：广场顶行最左格，动作 open-projects。 */
  | 'project-board'
  /** 信箱（pixel-town-daily-news）：广场开放区顶行倒数第二格，动作 open-mailbox。 */
  | 'mailbox'
  | 'farm-crop'
  | 'farm-harvest'
  | 'farm-bin'

/** 相对 stage 左上角的 CSS 像素矩形。 */
export interface CssRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 激活热区要做的动作：进房间、打开某个 Bot（聊天，并在有待处理项时聚焦其卡片）、打开房间对象面板的某个页签。 */
export type HitAction =
  | { readonly type: 'enter-room'; readonly roomId: string; readonly floorId: string }
  | { readonly type: 'open-bot'; readonly botId: string }
  | { readonly type: 'room-object'; readonly tab: 'board' | 'todos' | 'goal' | 'members' }
  | { readonly type: 'open-bulletin' }
  | { readonly type: 'open-calendar' }
  | { readonly type: 'open-farm' }
  /** 农场作物（pixel-town-farm-map）：roomId 为 null 是私聊菜园的作物，否则是某群垄上的任务。 */
  | { readonly type: 'farm-task'; readonly taskId: string; readonly roomId: string | null }
  /** 收获按钮（pixel-town-harvest）：可收获成熟作物热区右下角的子热区与 DOM 列表的收获按钮。 */
  | { readonly type: 'farm-harvest'; readonly taskId: string }
  /** 出货箱（pixel-town-harvest）：农场出货箱格的热区与 DOM 按钮，打开出货箱面板。 */
  | { readonly type: 'open-farm-bin' }
  /** 社区告示牌（pixel-town-development）：广场顶行最左格的热区与化身相邻交互，打开小镇发展浮层。 */
  | { readonly type: 'open-projects' }
  /** 信箱（pixel-town-daily-news）：广场开放区顶行倒数第二格的热区与化身相邻交互，打开小镇日报浮层。 */
  | { readonly type: 'open-mailbox' }

export interface HitTarget {
  readonly kind: HitKind
  /** 房间 id、Bot / Agent id，或对象类别的固定 id（白板、便签墙、目标条、成员名牌各只有一个）。 */
  readonly id: string
  readonly rect: CssRect
  readonly action: HitAction
}

/** 视口：stage 的 CSS 尺寸与设备像素比（热区只落在这一块里）。 */
export interface HitView {
  readonly cssW: number
  readonly cssH: number
  readonly dpr: number
}

export interface HitInput {
  /** 两级导航：overview 为小镇全景（每栋建筑一个热区）；room 且 roomId 命中布局里的房间时为建筑内部，否则画面仍是小镇全景。 */
  readonly level: 'overview' | 'room'
  readonly roomId: string | null
  readonly layout: FloorLayout | undefined
  readonly scene: Scene
  readonly camera: CameraFrame
  readonly view: HitView
  /** 上一拍场景、静态态与节拍进度：走动中的小人热区跟随小人层的落点。 */
  readonly prevScene?: Scene | null
  readonly staticFrames?: boolean
  readonly stepProgress?: number
  /** 角色帧尺寸（atlas.characterFrame）；缺省按 32×48（与 SPRITE_BODY 的口径一致）。 */
  readonly frame?: { readonly width: number; readonly height: number }
}

/** 角色帧的缺省尺寸（源像素）：身体框常量按它实算。 */
const DEFAULT_FRAME = { width: 32, height: 48 }

/** 热区按钮的稳定标识：类别加 id（同一类别内 id 唯一），用作 React key 与 DOM 同步的查找键。 */
export function hitTargetKey(target: { readonly kind: string; readonly id: string }): string {
  return `${target.kind}:${target.id}`
}

/** 热区集合的紧凑签名：只有集合变化（进房、出房、成员变化、目标进出视口）时才重建按钮，镜头平移缩放只改位置。 */
export function hitTargetsSignature(targets: readonly HitTarget[]): string {
  return targets.map((target) => hitTargetKey(target)).join('|')
}

/** 拖拽阈值（CSS 像素）：按下后位移超过它才算拖拽，否则视为短按（design 决策 overlay-and-drag-threshold，约 5 CSS px）。 */
export const DRAG_THRESHOLD_PX = 5

/** 按下点与当前点的位移是否超过拖拽阈值。 */
export function isDragPast(startX: number, startY: number, x: number, y: number, threshold: number = DRAG_THRESHOLD_PX): boolean {
  return Math.hypot(x - startX, y - startY) > threshold
}

/** 一格乘以格坐标得到的矩形（世界源像素）。 */
function cellRect(x: number, y: number): { x: number; y: number; width: number; height: number } {
  return { x: x * TILE_PX, y: y * TILE_PX, width: TILE_PX, height: TILE_PX }
}

function inBox(cell: { readonly x: number; readonly y: number }, room: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): boolean {
  return cell.x >= room.x && cell.x < room.x + room.width && cell.y >= room.y && cell.y < room.y + room.height
}

/**
 * 建筑所属的楼层（街区 / 开放区）。小镇全景画出全镇的全部建筑，
 * 所以点某个街区的建筑要带着那栋建筑自己的楼层 id 进去，建筑里的小人才显示得出来。
 */
function roomFloorId(scene: Scene, layout: FloorLayout, roomId: string): string {
  return scene.model.roomById.get(roomId)?.floorId ?? layout.floorId
}

/**
 * 算出当前画面上的全部热区，按空间顺序（y 升序、x 升序、id 码点序）排列。
 * 小镇全景（含建筑内部的目标不是布局里的建筑、画面仍是小镇全景的情况，例如 Bot 私聊）每栋建筑一个热区，进入时带建筑自己的楼层 id，
 * 另有一个覆盖公告栏两格的热区（pixel-town-bulletin-board；布局缺 openArea 或宽小于 2 时不生成）
 * 与广场顶行最右一格的日历牌热区（pixel-office-town-calendar；宽小于 3 时不生成）；
 * 建筑内部为房间包围盒内的每个 Bot 与 Agent 小人各一个身体框热区，外加白板、便签墙、目标条、成员名牌四个对象热区。
 * 坐标换算：left = (worldX − camera.x) × scale / dpr，宽高 = 世界尺寸 × scale / dpr；
 * 与视口没有交集的目标不生成，跨视口边界的裁剪到视口。
 */
export function computeHitTargets(input: HitInput): HitTarget[] {
  const { layout, scene, camera, view } = input
  if (layout === undefined) return []
  // 楼层替身可以没有 rooms（镜头测试的最小布局）：按没有房间处理
  const rooms: readonly RoomBox[] = layout.rooms ?? []
  // 小镇全景（level === 'overview'），以及建筑内部的目标不是布局里的建筑（Bot 私聊，画面仍是小镇全景）：走建筑热区分支
  const panorama = input.level === 'overview' || input.roomId === null
  const room = panorama ? undefined : rooms.find((box) => box.roomId === input.roomId)
  const raw: HitTarget[] = []
  if (room === undefined) {
    // 小镇全景：每栋建筑一个热区
    for (const box of rooms) {
      raw.push({
        kind: 'room',
        id: box.roomId,
        rect: { x: box.x * TILE_PX, y: box.y * TILE_PX, width: box.width * TILE_PX, height: box.height * TILE_PX },
        action: { type: 'enter-room', roomId: box.roomId, floorId: roomFloorId(scene, layout, box.roomId) }
      })
    }
    // 公告栏：广场开放区顶行居中两格，一个两格宽的热区，走同一裁剪与空间排序
    const board = bulletinBoardRect(layout)
    if (board !== null) raw.push({ kind: 'bulletin-board', id: 'bulletin-board', rect: board, action: { type: 'open-bulletin' } })
    // 小镇日历牌（pixel-town-calendar）：广场开放区顶行最右一格的单格热区，同一裁剪与空间排序；缺 openArea 或宽小于 3 时不生成
    const calendar = calendarBoardRect(layout)
    if (calendar !== null) raw.push({ kind: 'calendar-board', id: 'calendar-board', rect: calendar, action: { type: 'open-calendar' } })
    // 农场路牌（pixel-town-farm-map）：小镇全景东侧主路行最东格的单格热区，同一裁剪与空间排序；没有走廊行或该格越界时不生成
    const sign = farmSignCellOf(layout)
    if (sign !== null) raw.push({ kind: 'farm-sign', id: 'farm-sign', rect: cellRect(sign.x, sign.y), action: { type: 'open-farm' } })
    // 社区告示牌（pixel-town-development）：广场开放区顶行最左一格的单格热区，与化身交互物同格同动作（town-development.ts 的
    // projectBoardInteractables），同一裁剪与空间排序；缺 openArea 或与公告栏 / 日历牌重叠时不生成
    for (const item of projectBoardInteractables(layout)) raw.push({ kind: 'project-board', id: item.id, rect: cellRect(item.cell.x, item.cell.y), action: item.action })
    // 信箱（pixel-town-daily-news）：广场开放区顶行倒数第二格的单格热区，与化身交互物同格同动作（town-daily-news.ts 的
    // mailboxInteractables），同一裁剪与空间排序；缺 openArea 或与公告栏 / 日历牌 / 社区告示牌重叠时不生成
    for (const item of mailboxInteractables(layout)) raw.push({ kind: 'mailbox', id: item.id, rect: cellRect(item.cell.x, item.cell.y), action: item.action })
  } else {
    for (const bot of scene.bots) {
      if (bot.floorId !== layout.floorId || bot.cell === null || !inBox(bot.cell, room)) continue
      const rect = bodyWorldRect({ id: bot.botId, floorId: bot.floorId, cell: bot.cell, moving: bot.moving, targetCell: bot.targetCell }, input)
      if (rect === null) continue
      raw.push({ kind: 'bot', id: bot.botId, rect, action: { type: 'open-bot', botId: bot.botId } })
    }
    for (const agent of scene.agents) {
      if (agent.floorId !== layout.floorId || agent.cell === null || !inBox(agent.cell, room)) continue
      const rect = bodyWorldRect({ id: agent.agentId, floorId: agent.floorId, cell: agent.cell, moving: agent.moving, targetCell: null }, input)
      if (rect === null) continue
      raw.push({ kind: 'bot', id: agent.agentId, rect, action: { type: 'open-bot', botId: agent.agentId } })
    }
    for (const target of roomObjectTargets(room)) raw.push(target)
  }
  return clipAndSort(raw, camera, view)
}

/** 楼层替身可以没有走廊行（镜头与热区测试的最小布局）：按没有路牌处理。 */
function farmSignCellOf(layout: FloorLayout): { x: number; y: number } | null {
  const rows = (layout as { corridorRows?: unknown }).corridorRows
  if (!Array.isArray(rows)) return null
  return farmSignCell(layout as Pick<FloorLayout, 'corridorRows' | 'width' | 'height'>)
}

/** 把世界源像素矩形换算成 CSS 像素并裁剪到视口，不足 1 CSS 像素的丢弃；按 y 升序、x 升序、id 码点序排列。 */
function clipAndSort(raw: readonly HitTarget[], camera: CameraFrame, view: HitView): HitTarget[] {
  const k = camera.scale / (view.dpr > 0 ? view.dpr : 1)
  const clipped: HitTarget[] = []
  for (const target of raw) {
    const x = (target.rect.x - camera.x) * k
    const y = (target.rect.y - camera.y) * k
    const width = target.rect.width * k
    const height = target.rect.height * k
    const x0 = Math.max(0, x)
    const y0 = Math.max(0, y)
    const x1 = Math.min(view.cssW, x + width)
    const y1 = Math.min(view.cssH, y + height)
    // 裁剪后不足 1 CSS 像素的热区点不中，也不留脱离画面的不可见热区
    if (x1 - x0 < 1 || y1 - y0 < 1) continue
    clipped.push({ ...target, rect: { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } })
  }
  return clipped.sort(
    (a, b) => a.rect.y - b.rect.y || a.rect.x - b.rect.x || codepointCompare(hitTargetKey(a), hitTargetKey(b))
  )
}

/** 农场热区的输入：农场几何、与 farmLayout.plots 同序的各群作物（orderedFarmPlots 的结果）、作物模型、镜头帧与视口。 */
export interface FarmHitInput {
  readonly farmLayout: FarmLayout
  readonly plots: readonly FarmPlot[]
  readonly farm: FarmCrops
  readonly camera: CameraFrame
  readonly view: HitView
  /** 可收获的 task id（pixel-town-harvest）：这些作物额外得到右下角的收获子热区。 */
  readonly harvestable?: ReadonlySet<string>
  /** 隐藏的 task id（本机已标记或已自动入箱）：不生成作物热区与收获子热区。 */
  readonly hidden?: ReadonlySet<string>
}

/** 收获子热区的边长（世界源像素）：作物格右下角 8×8，不覆盖作物格其余区域（仍是打开任务面板 / 私聊卡的热区）。 */
export const FARM_HARVEST_HIT_PX = 8

/** 农场里一株作物在热区与 DOM 里的身份：id 在全部作物热区里唯一（同 task id 出现在多个 Bot 的私聊任务里时不撞）。 */
export interface FarmCropAnchor {
  readonly crop: FarmCrop
  /** 私聊菜园的作物为 null，否则是所在群的 roomId。 */
  readonly roomId: string | null
  readonly world: { readonly x: number; readonly y: number }
  readonly id: string
}

/**
 * 农场每株作物的身份与格坐标（纯逻辑）：私聊菜园的作物沿菜园行、各群作物沿各自的垄，几何来自 buildFarmLayout，
 * 作物按 orderedFarmPlots 的同一顺序对位（第 i 垄的第 j 格是第 i 群的第 j 株）。
 */
export function farmCropAnchors(farmLayout: FarmLayout, plots: readonly FarmPlot[], farm: FarmCrops): FarmCropAnchor[] {
  // 与 farm-harvest.ts 的 farmCropEntries 同一对位（菜园先、各垄按 orderedFarmPlots 同序）；这里只多带热区 / DOM 用的稳定 id
  let gardenIndex = 0
  return farmCropEntries(farmLayout, plots, farm).map((entry) => {
    const id = entry.roomId === null ? `garden/${gardenIndex++}/${entry.crop.id}` : `plot/${entry.roomId}/${entry.crop.id}`
    return { crop: entry.crop, roomId: entry.roomId, world: entry.cell, id }
  })
}

/**
 * 农场视图的热区：每株作物一个单格热区（像素画布本身不承载语义，读屏信息由农场 DOM 列表承载），
 * 坐标换算、视口裁剪与空间顺序和 computeHitTargets 同一口径。
 */
export function computeFarmHitTargets(input: FarmHitInput): HitTarget[] {
  const harvestable = input.harvestable ?? EMPTY_IDS
  const hidden = input.hidden ?? EMPTY_IDS
  const raw: HitTarget[] = []
  for (const anchor of farmCropAnchors(input.farmLayout, input.plots, input.farm)) {
    if (hidden.has(anchor.crop.id)) continue
    raw.push({ kind: 'farm-crop', id: anchor.id, rect: cellRect(anchor.world.x, anchor.world.y), action: { type: 'farm-task', taskId: anchor.crop.id, roomId: anchor.roomId } })
    if (harvestable.has(anchor.crop.id)) {
      // 收获子热区：作物格右下角 8×8 源像素，id `harvest/<anchor.id>`，走同一裁剪与 y/x/key 排序
      raw.push({
        kind: 'farm-harvest',
        id: `harvest/${anchor.id}`,
        rect: {
          x: (anchor.world.x + 1) * TILE_PX - FARM_HARVEST_HIT_PX,
          y: (anchor.world.y + 1) * TILE_PX - FARM_HARVEST_HIT_PX,
          width: FARM_HARVEST_HIT_PX,
          height: FARM_HARVEST_HIT_PX
        },
        action: { type: 'farm-harvest', taskId: anchor.crop.id }
      })
    }
  }
  // 出货箱格（pixel-town-harvest）：打开出货箱面板；农舍等其它固定景物没有热区
  raw.push({ kind: 'farm-bin', id: 'farm-bin', rect: cellRect(input.farmLayout.bin.x, input.farmLayout.bin.y), action: { type: 'open-farm-bin' } })
  return clipAndSort(raw, input.camera, input.view)
}

const EMPTY_IDS: ReadonlySet<string> = new Set()

/** 小人身体框在世界源像素里的矩形：帧左上角加身体偏移，走动中跟随小人层的落点规则。 */
function bodyWorldRect(
  who: { readonly id: string; readonly floorId: string; readonly cell: { readonly x: number; readonly y: number } | null; readonly moving: boolean; readonly targetCell: { readonly x: number; readonly y: number } | null },
  input: HitInput
): CssRect | null {
  const origin = spriteWorldOrigin(who, input.prevScene ?? null, input.staticFrames === true, input.stepProgress ?? 1, input.frame ?? DEFAULT_FRAME)
  if (origin === null) return null
  return { x: origin.x + SPRITE_BODY.x, y: origin.y + SPRITE_BODY.y, width: SPRITE_BODY.width, height: SPRITE_BODY.height }
}

/**
 * 房间内部的四类对象热区（世界源像素）：白板在内部左上、便签墙在内部右上、目标条在门同列的内部顶行（与家具层同一位置），
 * 成员名牌在内部底行中央（等价固定展示位）。楼层替身的房间没有 interior / door 时不出对象热区。
 */
function roomObjectTargets(room: RoomBox): HitTarget[] {
  const interior = (room as { interior?: { x: number; y: number; width: number; height: number } }).interior
  const door = (room as { door?: { x: number; y: number } }).door
  if (interior === undefined || door === undefined) return []
  const centre = interior.x + Math.floor((interior.width - 1) / 2)
  return [
    { kind: 'whiteboard', id: 'whiteboard', rect: cellRect(interior.x, interior.y), action: { type: 'room-object', tab: 'board' } },
    { kind: 'sticky-wall', id: 'sticky-wall', rect: cellRect(interior.x + interior.width - 1, interior.y), action: { type: 'room-object', tab: 'todos' } },
    { kind: 'goal-bar', id: 'goal-bar', rect: cellRect(door.x, interior.y), action: { type: 'room-object', tab: 'goal' } },
    { kind: 'member-nameplate', id: 'member-nameplate', rect: cellRect(centre, interior.y + interior.height - 1), action: { type: 'room-object', tab: 'members' } }
  ]
}
