/**
 * 小镇全景绘制（纯逻辑）：把 scene-core 的 Scene 与小镇布局画成一张全镇位图（PixelBuffer）。
 * 不依赖 DOM、Canvas 与 Electron API；调用方把结果 putImageData。
 *
 * 场景逻辑（哪里是道路、建筑在哪、小人在哪、什么状态）全部来自 scene-core——本模块只做呈现：
 * 格种类 → 地面瓦片、建筑包围盒 → 3/4 俯视外观（屋顶在上、窗行在中、门/墙立面在下）、帧叠层 → 位图直写、
 * 整数倍放大、可见区域裁剪。画面映射是渲染层决定，集中在本文件，不改场景规格、布局与 golden。
 * 既有 draw-floor.ts 的行为不动：这里复用它导出的取帧与家具摆放函数，小人帧与高亮框的直写在本文件另有一份。
 * 昼夜与四季（electron-office-daylight）：传入 daylight 时地面换季节草地、种装饰树与路灯，傍晚 / 夜晚把非灯光场景瓦片
 *（地面、广场家具、建筑）的调色板与 daylight 色预混合——不另盖一层、不改画家序；亮窗、路灯的灯柱与灯头、「!」、
 * 悬停高亮、小人与状态图标始终用原调色板，不被压暗或染色（路灯瓦片自带的草地底色让位给季节地面）。不传 daylight 时逐像素保持既有基线。
 *
 * 规格依据：pixel-office-overview-display（小镇全景、有人工作亮窗、等待处理亮「!」、不显示进度/气泡/名字标签）、
 * pixel-office-floor-display（小人头顶只显示状态图标）、pixel-office-scene-furniture（广场开放工位家具，建筑包围盒内不画室内家具）、
 * pixel-office-palette-fixed（灯光与季节只是氛围，不随主题、不调暗小人与状态图标）。
 */

import { benchCells } from '../../main/scene/ambient'
import { bulletinBoardCells, bulletinBoardTiles } from './bulletin-board'
import { calendarBoardCells } from './town-calendar'
import { type AmbientSprite, type Atlas, type AtlasImage, readImageIndices, tileImage, type CharacterFrame } from '../../main/scene/atlas'
import { type Appearance, paletteFor } from '../../main/scene/appearance'
import { type Cell, CELL_CORRIDOR, CELL_OPEN_FLOOR, cellKind, type FloorLayout, openAreaSeat, type RoomBox } from '../../main/scene/layout'
import { type Scene, type SceneBot } from '../../main/scene/scene'
import { frameIndexFor } from './animation-clock'
import { blitRect, createBuffer, type PixelBuffer, type Rgba } from './blit'
import { DONE_PARTICLE_SIZE, DONE_PARTICLE_SLOT, doneEffectFor, type DoneEffect } from './done-effect'
import {
  DAYLIGHT_COLORS,
  type DaylightState,
  daylightOverlay,
  hexToRgba,
  type LampGlow,
  lampGlow,
  mixPalette,
  type Season,
  seasonGroundTile,
  seasonTreeTile,
  townLampCells,
  townTreeCells
} from './daylight'
import { firstFrame, frameCountOf, placeOpenAreaFurniture, resolvePart, selectFrame, type AvatarDrawState, type Highlight, TILE_PX, type Viewport } from './draw-floor'
import { buildingIndexMap, townAlertCell } from './town'
import { farmSignCell } from './farm-map'
import { projectBoardCell, resolveProjectTiles, type TownProject } from './town-development'
import { openAreaFriendshipDecorations } from './town-friendship'
import { MAILBOX_FLAG_TILE, mailboxCell, mailboxTile } from './town-daily-news'

export interface DrawTownInput {
  scene: Scene
  atlas: Atlas
  view: Viewport
  /** 场景外的底色（视口大于小镇时露出的部分，以及顶部留给「!」的那一行）。 */
  background: Rgba
  /** 系统开启 prefers-reduced-motion：不播放帧轮播与格间位移，走动中的小人直接画在目标格。 */
  reducedMotion?: boolean
  /** 团队偏好 motion 为 quiet：与减少动态效果同口径。 */
  quiet?: boolean
  /** 动画相位（动画时钟的拍数）。 */
  animPhase?: number
  /** 上一拍的场景：走动中的小人从上一格插值到当前格；首帧（null）不插值。 */
  prevScene?: Scene | null
  /** 当前拍的进度 0 到 1：0 落在上一格、1 对齐当前格。 */
  stepProgress?: number
  /** 有等待用户处理项的建筑：包围盒顶行正上方画 town-alert。 */
  pendingRoomIds?: ReadonlySet<string>
  /** 有人工作的建筑：窗行画亮窗。 */
  workingRoomIds?: ReadonlySet<string>
  /** 悬停高亮：目标为建筑（房间）时在包围盒画与 drawFloor 同风格的高亮框；其余不画。 */
  highlight?: Highlight | null
  /**
   * 昼夜与季节（electron-office-daylight）：传了才换季节地面、种装饰树与路灯、按时段预混合场景瓦片；
   * 不传（或 null）保持既有基线，逐像素不变。建筑内部的 drawFloor 不传。
   */
  daylight?: DaylightState | null
  /**
   * 玩家化身的绘制态（pixel-office-player-avatar）：不传或 null 时一笔不画、缓冲与既有逐字节一致；
   * 小镇全景只在化身处于室外（roomId 为 null）时画，在建筑里时与室内 Bot 一样不画在屋顶上。
   */
  avatar?: AvatarDrawState | null
  /**
   * 公告栏是否有待处理项（pixel-town-bulletin-board）：true 画贴纸张瓦片，缺省（false）画空白板。
   * 位置只读布局（广场开放区顶行居中两格），不改格子、可走性与场景输出。
   */
  bulletinBoardPending?: boolean
  /**
   * 小镇发展（pixel-town-development）：项目表与账本累计数。缺省（或空表）不画任何项目瓦片，只有静态的社区告示牌
   * town-project-board 仍按布局绘制；已解锁项目按 town-development.ts 的位置规则替换瓦片（不改布局 / 格子 / golden）。
   * 可选 friendship（pixel-town-friendship）：botId → 心数，按开放区固定家工位（model.openMembers 的索引 → openAreaSeat）画工位旁装饰；
   * 缺省 / 空表 / 0 心时一笔不画，缓冲与不传时逐字节一致。
   */
  projects?: readonly TownProject[]
  /** 好感度心数（pixel-town-friendship）：botId → 0..10 颗心；缺省 / 空表 / 0 心时不画任何装饰。 */
  friendship?: ReadonlyMap<string, number>
  /**
   * 信箱未读（pixel-town-daily-news）：true 画带红旗的 town-mailbox-flag，缺省（或 false）画普通的 town-mailbox。
   * 位置只读布局（广场开放区顶行倒数第二格），不改格子与可走性；未读状态由 PixelShell 放进静态画面签名。
   */
  mailboxUnread?: boolean
  totalCompleted?: number
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>()
/** 路灯瓦片自带底色所用的色槽前缀（grass.light / base / dark）：对路灯置透明，让季节地面透出来。 */
const LAMP_GROUND_SLOT_PREFIX = 'grass.'

/**
 * 地面瓦片（渲染层唯一一处地面映射）：道路（主路、街道、支路）画 town-path，广场开放区画 town-plaza，
 * 其余格（含包围盒内的墙、内部与门，随后被建筑外观盖住）画草地，并按确定性哈希 (x*7+y*13) 取杂草变体；
 * 给了季节时草地改走季节瓦片（seasonGroundTile），道路与广场不分季节。
 */
export function townGroundTile(x: number, y: number, kind: number, season?: Season): string {
  if (kind === CELL_CORRIDOR) return 'town-path'
  if (kind === CELL_OPEN_FLOOR) return 'town-plaza'
  const hash = (x * 7 + y * 13) % 7
  if (season !== undefined) return seasonGroundTile(season, hash)
  return hash === 0 ? 'town-grass-weeds-a' : hash === 1 ? 'town-grass-weeds-b' : 'town-grass'
}

/** 屋顶瓦片：编号偶数 town-roof、奇数 town-roof-alt（pixel-town-tileset 的确定性取色规则）。 */
export function townRoofTile(index: number): string {
  return index % 2 === 0 ? 'town-roof' : 'town-roof-alt'
}

/**
 * 建筑包围盒内一格的外观瓦片（与已评审效果图同一副 3/4 俯视，南侧与北侧建筑同向、不按 door.y 翻转）：
 * 最下方一行是立面行（门列取 room.door.x 画 town-door，其余 town-wall），其上紧邻一行是窗行
 *（门列与门列 ±2 的有效列画窗，有人工作用 town-window-lit、否则 town-window-dark，其余 town-wall），其余格画屋顶。
 * 包围盒之外返回 null。
 */
export function townBuildingTile(room: RoomBox, x: number, y: number, roof: string, lit: boolean): string | null {
  if (x < room.x || x >= room.x + room.width || y < room.y || y >= room.y + room.height) return null
  const facade = room.y + room.height - 1
  if (y === facade) return x === room.door.x ? 'town-door' : 'town-wall'
  if (y === facade - 1) {
    const offset = Math.abs(x - room.door.x)
    return offset === 0 || offset === 2 ? (lit ? 'town-window-lit' : 'town-window-dark') : 'town-wall'
  }
  return roof
}

function inRect(x: number, y: number, rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }): boolean {
  return x >= rect.x && x < rect.x + rect.width && y >= rect.y && y < rect.y + rect.height
}

/** 小人当前格是否落在某栋建筑的包围盒内：在建筑里的小人被屋顶盖住，全景不画（活动迹象由亮窗表达）；动画时钟据此判断它是否可见。 */
export function isIndoors(layout: FloorLayout, cell: Cell): boolean {
  return layout.rooms.some((room) => inRect(cell.x, cell.y, room))
}

export function drawTown(input: DrawTownInput): PixelBuffer {
  const { scene, atlas, view, background } = input
  // 减少动态效果或 quiet：恒取首帧，不做格间位移
  const staticFrames = input.reducedMotion === true || input.quiet === true
  const animPhase = input.animPhase ?? 0
  const stepProgress = input.stepProgress ?? 1
  const prevScene = input.prevScene ?? null
  const pending = input.pendingRoomIds ?? EMPTY_SET
  const working = input.workingRoomIds ?? EMPTY_SET
  const daylight = input.daylight ?? null
  const buffer = createBuffer(view.width, view.height, background)
  // 一张小镇布局：每个楼层键各贴一份只差 floorId 标签的副本（town-single-map-layout），取任意一份即可
  const layout = scene.layouts.values().next().value as FloorLayout | undefined
  if (layout === undefined) return buffer
  const floorTile = tileImage(atlas, 'floor')
  const cell = (floorTile === null ? 16 : floorTile.width) * view.scale
  const ox = -view.scrollX
  const oy = -view.scrollY
  const tilePalette = atlas.palette.map((p) => p.rgba)
  // 傍晚 / 夜晚：非灯光场景瓦片用与 daylight 色预混合的调色板（白天与不传 daylight 时就是原调色板）；场景外底色不参与
  const overlay = daylight === null ? null : daylightOverlay(daylight.phase)
  const scenePalette = overlay === null ? tilePalette : mixPalette(tilePalette, overlay.color, overlay.alpha)
  // 路灯调色板：town-lamp 是自带草地底色的全不透明瓦片，底色（grass 三阶）置透明，让已铺的季节 / 预混合草地透出来；
  // 灯柱与灯头保持原调色板，傍晚 / 夜晚不被压暗（架构师 2026-12-17 裁定）。
  const lampPalette = tilePalette.map((rgba, index) =>
    (atlas.palette[index]?.name ?? '').startsWith(LAMP_GROUND_SLOT_PREFIX) ? { r: rgba.r, g: rgba.g, b: rgba.b, a: 0 } : rgba
  )
  const paintTile = (image: AtlasImage, gx: number, gy: number, palette: readonly Rgba[]): void => {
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
      palette
    })
  }
  const paintTileAt = (tileId: string, gx: number, gy: number, palette: readonly Rgba[] = tilePalette): void => {
    const image = tileImage(atlas, tileId)
    // 图集缺该瓦片时跳过这一格，不报错，其余照常
    if (image !== null) paintTile(image, gx, gy, palette)
  }
  const onScreen = (gx: number, gy: number): boolean => {
    const px = ox + gx * cell
    const py = oy + gy * cell
    return px < view.width && py < view.height && px + cell > 0 && py + cell > 0
  }

  // 1. 地面层：整张小镇铺草地 / 道路 / 广场（有季节时草地换季节瓦片），整格落在视口外的跳过
  for (let gy = 0; gy < layout.height; gy++) {
    for (let gx = 0; gx < layout.width; gx++) {
      if (!onScreen(gx, gy)) continue
      paintTileAt(townGroundTile(gx, gy, cellKind(layout, gx, gy), daylight?.season), gx, gy, scenePalette)
    }
  }

  // 1a. 小镇发展的地面类项目瓦片（pixel-town-development）：地面层之后、季节装饰之前——按项目表顺序叠画，同格后者覆盖前者
  //     （拱门盖在石板之上），与地面一起参与昼夜预混合；路灯（lamp-cells）留给 1b 沿既有灯格画，招牌（building-sign-rows）留给建筑层。
  //     缺项目表或累计数为 0 时一笔不画。位置只读布局（town-development.ts 的 resolveProjectTiles），视口外的格跳过。
  const projectTiles = input.projects === undefined || input.projects.length === 0 ? [] : resolveProjectTiles(input.projects, layout, input.totalCompleted)
  for (const item of projectTiles) {
    if (item.placement === 'lamp-cells' || item.placement === 'building-sign-rows') continue
    if (onScreen(item.x, item.y)) paintTileAt(item.tile, item.x, item.y, scenePalette)
  }

  // 1b. 季节装饰（只装饰，不改布局 / 可走 / 热区 / 寻路；灯格跳树格）：装饰树随地面一起预混合；路灯只把灯柱与灯头
  //     用原调色板画在季节地面之上，傍晚 / 夜晚在路灯格与四周一圈叠 daylight.lamp 暖色光晕
  //    （只落在小镇范围内的地面之上，随后被建筑与小人盖住）。
  if (daylight !== null) {
    const treeTile = seasonTreeTile(daylight.season)
    for (const at of townTreeCells(layout)) {
      if (onScreen(at.x, at.y)) paintTileAt(treeTile, at.x, at.y, scenePalette)
    }
    const glow = lampGlow(daylight.phase, hexToRgba(DAYLIGHT_COLORS.lamp))
    // 点亮路灯（pixel-town-development）：lamps 项目解锁后灯格换 town-lamp-lit，灯位与数量不变，仍用 lampPalette（原调色板、光晕保留）
    const lampLitTile = projectTiles.find((item) => item.placement === 'lamp-cells')?.tile ?? 'town-lamp'
    for (const at of townLampCells(layout)) {
      if (!onScreen(at.x, at.y)) continue
      paintTileAt(lampLitTile, at.x, at.y, lampPalette)
      if (glow !== null) paintLampGlow(buffer, layout, at, glow, ox, oy, cell)
    }
  }

  // 2. 广场开放工位的家具（electron-office-scene-furniture）：每个开放区座位正下方一格工位桌、桌右侧一格显示器；
  //    建筑包围盒内不画室内家具（随后的建筑外观盖住整块包围盒）。摆放只读布局，视口只用来跳过视口外的项。
  for (const item of placeOpenAreaFurniture(layout)) {
    if (!onScreen(item.x, item.y)) continue
    for (const tileId of item.tiles) paintTileAt(tileId, item.x, item.y, scenePalette)
  }

  // 2b. 广场长椅（electron-office-ambient-actors）：长椅格与场景共用 ambient.ts 的 benchCells，画在地面层、建筑与村民之下，
  //     与广场家具一样参与昼夜预混合。
  for (const bench of benchCells(layout)) {
    if (onScreen(bench.x, bench.y)) paintTileAt('town-bench', bench.x, bench.y, scenePalette)
  }

  // 2b'. 公告栏（pixel-town-bulletin-board）：广场开放区顶行居中两格，广场家具与长椅之后、环境生物与建筑 / 村民之前——
  //      画在广场地面上并被其后的建筑与村民盖住，与场景瓦片一样参与昼夜预混合；有待处理项贴纸张、否则空白板。
  //      位置只读布局（bulletin-board.ts），不改格子与可走性；视口外的半边跳过。
  const [bulletinLeft, bulletinRight] = bulletinBoardCells(layout)
  if (bulletinLeft !== undefined && bulletinRight !== undefined) {
    const [leftTile, rightTile] = bulletinBoardTiles(input.bulletinBoardPending === true)
    if (onScreen(bulletinLeft.x, bulletinLeft.y)) paintTileAt(leftTile, bulletinLeft.x, bulletinLeft.y, scenePalette)
    if (onScreen(bulletinRight.x, bulletinRight.y)) paintTileAt(rightTile, bulletinRight.x, bulletinRight.y, scenePalette)
  }

  // 2b''. 小镇日历牌（pixel-town-calendar）：广场开放区顶行最右一格，公告栏之后、环境生物与建筑 / 村民之前——
  //      单片瓦片恒定、不随数据变（不进静态画面签名），与场景瓦片一样参与昼夜预混合；位置只读布局（town-calendar.ts），
  //      缺 openArea 或宽小于 3 不画；视口外跳过；不画在建筑内部（drawFloor）。
  for (const board of calendarBoardCells(layout)) {
    if (onScreen(board.x, board.y)) paintTileAt('town-calendar-board', board.x, board.y, scenePalette)
  }

  // 2b'''. 农场路牌（pixel-town-farm-map）：小镇全景东侧主路行最东格，日历牌之后——单片瓦片 town-farm-sign，与场景瓦片一样参与昼夜预混合；
  //        位置只读布局（farm-map.ts 的 farmSignCell），没有走廊行或该格越界时不画；视口外跳过；不画在建筑内部（drawFloor）。
  const farmSign = farmSignCell(layout)
  if (farmSign !== null && onScreen(farmSign.x, farmSign.y)) paintTileAt('town-farm-sign', farmSign.x, farmSign.y, scenePalette)

  // 2b''''. 社区告示牌（pixel-town-development）：广场开放区顶行最左一格，农场路牌之后、环境生物之前——单片静态瓦片 town-project-board，
  //         不随数据变，与场景瓦片一样参与昼夜预混合；位置只读布局（town-development.ts 的 projectBoardCell），缺 openArea 或与公告栏 /
  //         日历牌重叠时不画；视口外跳过；不画在建筑内部（drawFloor）。
  const projectBoard = projectBoardCell(layout)
  if (projectBoard !== null && onScreen(projectBoard.x, projectBoard.y)) paintTileAt('town-project-board', projectBoard.x, projectBoard.y, scenePalette)

  // 2b'''''-. 信箱（pixel-town-daily-news）：社区告示牌之后、好感装饰之前——广场开放区顶行倒数第二格（town-daily-news.ts 的
  //           mailboxCell），未读画 town-mailbox-flag、否则 town-mailbox；缺 openArea 或与公告栏 / 日历牌 / 社区告示牌重叠时不画；
  //           与场景瓦片一样参与昼夜预混合；视口外跳过；不画在建筑内部（drawFloor）。
  const mailbox = mailboxCell(layout)
  if (mailbox !== null && onScreen(mailbox.x, mailbox.y)) paintTileAt(mailboxTile(input.mailboxUnread === true), mailbox.x, mailbox.y, scenePalette)

  // 2b'''''. 好感装饰（pixel-town-friendship）：社区告示牌之后、环境生物之前——按开放区固定家工位（scene.model.openMembers 的索引 →
  //           openAreaSeat）取 town-friendship.ts 的 openAreaFriendshipDecorations（已裁到 openArea 内），与地面一起按 daylight 预混合
  //           （scenePalette）；不读 scene.bots 的当前格 / 楼层，Bot 被委派到别处时装饰仍留在家的工位旁；Agent 不在 openMembers 不画；
  //           缺 friendship / 0 心时零绘制、基线逐字节不变；视口外跳过；房间内的装饰由 drawFloor 画。
  if (input.friendship !== undefined && input.friendship !== null) {
    for (const item of openAreaFriendshipDecorations(layout, scene.model.openMembers, input.friendship, (area, index) => openAreaSeat(area as FloorLayout, index))) {
      if (onScreen(item.x, item.y)) paintTileAt(item.tile, item.x, item.y, scenePalette)
    }
  }

  // 2c. 环境生物（pixel-office-ambient-actors）：地面、广场家具与长椅之后，建筑与村民之前——画在建筑与村民之下，
  //     不遮挡 Bot/Agent 与状态图标，也不进建筑包围盒。每条在当前格画 16x16 母版帧：站立基点与小人同一约定
  //     （anchor 像素对齐格底边中点像素），帧正好铺满当前格、不伸进邻格；位置始终是当前格（不做格间插值）；
  //     帧取静态帧（减少动态效果 / quiet）或 animPhase 两帧轮换；原调色板，不参与昼夜预混合（与小人口径一致）；
  //     蝴蝶在秋冬不显示（daylight 缺省按春），其余物种常显；cell 为 null 的生物（被村民挤走且无处可让）不画。
  for (const creature of scene.ambient) {
    if (creature.cell === null || isIndoors(layout, creature.cell)) continue
    if (creature.species === 'butterfly' && (daylight?.season === 'autumn' || daylight?.season === 'winter')) continue
    const sprite = atlas.ambient.find((item) => item.id === creature.species)
    if (sprite === undefined || sprite.frames.length === 0) continue
    const image = atlas.images.get(sprite.frames[staticFrames ? 0 : Math.abs(Math.trunc(animPhase)) % sprite.frames.length]!)
    if (image === undefined) continue
    const origin = ambientOrigin(creature.cell, sprite, cell, view.scale, ox, oy)
    if (origin.x >= view.width || origin.y >= view.height || origin.x + image.width * view.scale <= 0 || origin.y + image.height * view.scale <= 0) continue
    blitRect(buffer, {
      source: readImageIndices(atlas, image),
      sourceWidth: image.width,
      sourceHeight: image.height,
      sourceX: 0,
      sourceY: 0,
      width: image.width,
      height: image.height,
      destX: origin.x,
      destY: origin.y,
      scale: view.scale,
      palette: tilePalette
    })
  }

  // 3. 建筑外观与室外小人按画家序同层绘制：以下沿（建筑包围盒底边、小人脚底）的源像素 y 升序，同 y 按 x 升序——
  //    脚落在建筑里的小人不画（在屋顶之下）；街上的小人画在它上方那排建筑之前（3/4 俯视：靠下的在前面）。
  const roofOf = buildingIndexMap(layout, scene)
  // 招牌升级（pixel-town-development）：signs 项目解锁后，每栋建筑门列正上方的屋顶行在屋顶之上叠画 town-sign-gold（透明底，露出屋顶）
  const goldSign = projectTiles.find((item) => item.placement === 'building-sign-rows')
  const frameW = atlas.characterFrame.width * view.scale
  const frameH = atlas.characterFrame.height * view.scale
  const layer: { base: number; x: number; draw: () => void }[] = []
  for (const room of layout.rooms) {
    const roof = townRoofTile(roofOf.get(room.roomId) ?? 0)
    const lit = working.has(room.roomId)
    layer.push({
      base: (room.y + room.height) * cell + oy,
      x: room.x * cell + ox,
      draw: () => {
        for (let gy = room.y; gy < room.y + room.height; gy++) {
          for (let gx = room.x; gx < room.x + room.width; gx++) {
            if (!onScreen(gx, gy)) continue
            const tileId = townBuildingTile(room, gx, gy, roof, lit)
            // 有人工作的亮窗是灯光：保持窗框与原色，不参与预混合，也不用 lamp 色替代
            if (tileId !== null) paintTileAt(tileId, gx, gy, tileId === 'town-window-lit' ? tilePalette : scenePalette)
            if (goldSign !== undefined && gx === room.door.x && gy === room.y + room.height - 3) paintTileAt(goldSign.tile, gx, gy, scenePalette)
          }
        }
      }
    })
  }
  // 完成态的室外小人在正常动效下带打勾跳动与粒子（electron-office-actor-interaction）；减少动态效果或 quiet 只画静态图标。
  const doneIcon = atlas.statusIcons.find((i) => i.state === 'done')
  const doneImage = doneIcon === undefined ? undefined : atlas.images.get(doneIcon.image)
  const spriteDone = (bot: SceneBot): DoneEffect | null =>
    staticFrames || bot.status !== 'done' || doneImage === undefined
      ? null
      : doneEffectFor(bot, scene.tick, atlas.characterFrame.width, atlas.characterFrame.height, doneImage.width, doneImage.height)
  const addSprite = (cell: Cell | null, origin: { x: number; y: number }, appearance: Appearance, facing: string, status: string, moving: boolean, done: DoneEffect | null): void => {
    if (cell === null || isIndoors(layout, cell)) return
    if (origin.x >= view.width || origin.y >= view.height || origin.x + frameW <= 0 || origin.y + frameH <= 0) return
    layer.push({
      base: origin.y + frameH,
      x: origin.x,
      draw: () => paintSprite(buffer, atlas, origin, frameW, appearance, facing, status, moving, animPhase, staticFrames, view.scale, done)
    })
  }
  for (const bot of scene.bots) {
    addSprite(bot.cell, townBotOrigin(bot, prevScene, staticFrames, stepProgress, cell, frameW, frameH, ox, oy), scene.appearanceOf(bot.botId), bot.facing, bot.status, bot.moving, spriteDone(bot))
  }
  for (const agent of scene.agents) {
    if (agent.cell === null) continue
    // Agent 小人不走动插值，但与 Bot 用同一套取帧规则
    addSprite(agent.cell, spriteOrigin(agent.cell.x, agent.cell.y, cell, frameW, frameH, ox, oy), scene.agentAppearanceOf(agent.agentId), agent.facing, agent.status, agent.moving, null)
  }
  // 玩家化身（pixel-office-player-avatar）：只在室外（roomId 为 null）时画进全景，与小人混排进同一画家序；
  //    走动且非静态态时从上一格插值到目标格，减少动态效果或 quiet 取首帧并直接画在目标格；不画状态图标。
  const avatar = input.avatar ?? null
  if (avatar !== null && avatar.roomId === null) {
    const base = spriteOrigin(avatar.cell.x, avatar.cell.y, cell, frameW, frameH, ox, oy)
    const offset = avatar.moving && !staticFrames && avatar.prevCell !== null ? townStepOffset(avatar.prevCell, avatar.cell, stepProgress, cell) : { x: 0, y: 0 }
    const origin = { x: base.x + offset.x, y: base.y + offset.y }
    if (!(origin.x >= view.width || origin.y >= view.height || origin.x + frameW <= 0 || origin.y + frameH <= 0)) {
      layer.push({
        base: origin.y + frameH,
        x: origin.x,
        draw: () => paintSprite(buffer, atlas, origin, frameW, avatar.appearance, avatar.facing, null, avatar.moving, animPhase, staticFrames, view.scale, null)
      })
    }
  }
  layer.sort((a, b) => a.base - b.base || a.x - b.x)
  for (const item of layer) item.draw()

  // 4. 等待处理的建筑：包围盒顶行正上方一行、门列画 town-alert（原调色板；最上层，不被建筑与小人盖住）
  for (const room of layout.rooms) {
    if (!pending.has(room.roomId)) continue
    const alert = townAlertCell(room)
    if (onScreen(alert.x, alert.y)) paintTileAt('town-alert', alert.x, alert.y)
  }

  // 5. 悬停高亮：目标为建筑时在包围盒画 2 源像素高亮框（与 drawFloor 同风格，颜色只取原调色板极值）；
  //    没有 highlight 或目标不是建筑时一笔不画。
  if (input.highlight !== undefined && input.highlight !== null && input.highlight.kind === 'room') {
    const room = layout.rooms.find((box) => box.roomId === input.highlight?.id)
    if (room !== undefined) {
      paintHighlight(buffer, atlas, { x: ox + room.x * cell, y: oy + room.y * cell, width: room.width * cell, height: room.height * cell }, view)
    }
  }
  return buffer
}

/**
 * 路灯光晕（傍晚 / 夜晚）：路灯格本格按 centerAlpha、四周一圈 8 格按 ringAlpha，把 daylight.lamp 暖色叠在已画的地面之上；
 * 只落在小镇范围内（不染场景外底色），在建筑与小人之前画，所以随后被它们盖住。
 */
function paintLampGlow(buffer: PixelBuffer, layout: { readonly width: number; readonly height: number }, at: Cell, glow: LampGlow, ox: number, oy: number, cellPx: number): void {
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const gx = at.x + dx
      const gy = at.y + dy
      if (gx < 0 || gy < 0 || gx >= layout.width || gy >= layout.height) continue
      const alpha = dx === 0 && dy === 0 ? glow.centerAlpha : glow.ringAlpha
      const x0 = Math.max(0, ox + gx * cellPx)
      const y0 = Math.max(0, oy + gy * cellPx)
      const x1 = Math.min(buffer.width, ox + (gx + 1) * cellPx)
      const y1 = Math.min(buffer.height, oy + (gy + 1) * cellPx)
      for (let py = y0; py < y1; py++) {
        for (let px = x0; px < x1; px++) tintPixel(buffer, px, py, glow.color, alpha)
      }
    }
  }
}

/** 把一个颜色按透明度叠到缓冲里的一个不透明像素上（source-over 后取整）。 */
function tintPixel(buffer: PixelBuffer, x: number, y: number, color: Rgba, alpha: number): void {
  const o = (y * buffer.width + x) * 4
  const keep = 1 - alpha
  buffer.data[o] = Math.round(buffer.data[o] * keep + color.r * alpha)
  buffer.data[o + 1] = Math.round(buffer.data[o + 1] * keep + color.g * alpha)
  buffer.data[o + 2] = Math.round(buffer.data[o + 2] * keep + color.b * alpha)
  buffer.data[o + 3] = 255
}

/**
 * Bot 的落点（与 drawFloor 同一规则）：走动中且不处于静态态时加格间偏移。全景是一张小镇地图，跨街区出发的首拍
 * floorId 已指向目标街区而位置还差一格，所以这里的插值不比较 floorId（相邻世界格之间照常插值）。
 */
function townBotOrigin(bot: SceneBot, prevScene: Scene | null, staticFrames: boolean, progress: number, cell: number, frameW: number, frameH: number, ox: number, oy: number): { x: number; y: number } {
  if (bot.cell === null || !bot.moving) {
    return bot.cell === null ? { x: 0, y: 0 } : spriteOrigin(bot.cell.x, bot.cell.y, cell, frameW, frameH, ox, oy)
  }
  if (staticFrames) {
    const at = bot.targetCell ?? bot.cell
    return spriteOrigin(at.x, at.y, cell, frameW, frameH, ox, oy)
  }
  const base = spriteOrigin(bot.cell.x, bot.cell.y, cell, frameW, frameH, ox, oy)
  const prev = prevScene === null ? null : (prevScene.bots.find((p) => p.botId === bot.botId) ?? null)
  const offset = townStepOffset(prev?.cell ?? null, bot.cell, progress, cell)
  return { x: base.x + offset.x, y: base.y + offset.y }
}

/** 上一格到当前格的整数像素偏移（加在当前格的落点上）：progress 为 0 时落在上一格，为 1 时对齐当前格；像素风格下取整。 */
function townStepOffset(from: Cell | null, to: Cell, progress: number, cellPx: number): { x: number; y: number } {
  if (from === null || cellPx <= 0) return { x: 0, y: 0 }
  const p = Math.min(1, Math.max(0, progress))
  if (p >= 1) return { x: 0, y: 0 }
  const remain = 1 - p
  return {
    x: Math.round((from.x - to.x) * remain * cellPx),
    y: Math.round((from.y - to.y) * remain * cellPx)
  }
}

/** 小人落点：工位格底边中点对齐角色帧的脚底——帧比一格高，脚站在工位上、身体向上伸出。 */
/** 小人 / 化身帧的落点（像素画布内）：帧清单的站立基点对齐格底边中点；农场化身（draw-farm）与小镇同一约定。 */
export function spriteOrigin(cellX: number, cellY: number, cell: number, frameW: number, frameH: number, ox: number, oy: number): { x: number; y: number } {
  return {
    x: ox + cellX * cell + ((cell - frameW) / 2 | 0),
    y: oy + (cellY + 1) * cell - frameH
  }
}

/**
 * 环境生物落点：与小人 spriteOrigin 同一约定——帧清单里的站立基点（anchor 像素）对齐格底边中点像素，
 * 所以 16×16、anchor (8,15) 的母版帧正好铺满当前格（scale 1 时原点就是格左上角），不伸进邻格。
 */
export function ambientOrigin(cellAt: Cell, sprite: AmbientSprite, cellPx: number, scale: number, ox: number, oy: number): { x: number; y: number } {
  return {
    x: ox + cellAt.x * cellPx + (cellPx / 2 | 0) - sprite.anchor.x * scale,
    y: oy + (cellAt.y + 1) * cellPx - (sprite.anchor.y + 1) * scale
  }
}

/**
 * 画一个小人帧（与 drawFloor.drawSprite 同一套取帧、叠层与状态图标规则）：取帧按状态动画与动画相位，状态图标画在头顶正上方。
 * 完成动效（electron-office-actor-interaction）：正常动效下打勾图标按完成年龄上下跳动，四周画出四粒 2×2 的 status.done 色粒子；
 * 没有完成动效时逐像素不变。
 */
/** 画一个小人 / 化身帧（status 为 null 是玩家化身：走动取 walk、待机取 idle、不画状态图标）；农场化身复用同一画法与原调色板。 */
export function paintSprite(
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
  done: DoneEffect | null
): void {
  // status 为 null 是玩家化身：走动取 walk、待机取 idle，且不画状态图标
  const anim = moving && !staticFrames ? 'walk' : (status === null ? 'idle' : (atlas.derivation.stateAnims[status] ?? 'idle'))
  const frameIndex = frameIndexFor(animPhase, frameCountOf(atlas, anim, facing), staticFrames)
  const frame: CharacterFrame | null =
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
  return atlas.palette[best === -1 ? 0 : best]?.rgba ?? { r: 0, g: 0, b: 0, a: 255 }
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

/** 画 2 源像素高亮框（与 drawFloor 同风格）：外侧一圈最暗色、内侧一圈最亮色，两圈都落在目标矩形之内。 */
function paintHighlight(buffer: PixelBuffer, atlas: Atlas, rect: { x: number; y: number; width: number; height: number }, view: Viewport): void {
  const s = view.scale
  if (rect.width < 4 * s || rect.height < 4 * s) return
  const dark = paletteExtreme(atlas, 'dark')
  const bright = paletteExtreme(atlas, 'bright')
  const { x, y, width: w, height: h } = rect
  fillRectClipped(buffer, x, y, w, s, dark)
  fillRectClipped(buffer, x, y + h - s, w, s, dark)
  fillRectClipped(buffer, x, y + s, s, h - 2 * s, dark)
  fillRectClipped(buffer, x + w - s, y + s, s, h - 2 * s, dark)
  fillRectClipped(buffer, x + s, y + s, w - 2 * s, s, bright)
  fillRectClipped(buffer, x + s, y + h - 2 * s, w - 2 * s, s, bright)
  fillRectClipped(buffer, x + s, y + 2 * s, s, h - 4 * s, bright)
  fillRectClipped(buffer, x + w - 2 * s, y + 2 * s, s, h - 4 * s, bright)
}
