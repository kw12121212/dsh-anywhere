/**
 * 农场画布绘制（纯逻辑，变更 pixel-town-farm-map）：把 buildFarmLayout 的农场几何与 farm-crops 的作物 / 果树 / 菜园 / 空田
 * 画成一张位图（PixelBuffer）。不依赖 DOM、Canvas 与 Electron API；调用方把结果 putImageData。
 *
 * 农场是独立于小镇的另一张地图：本模块不画小镇全景、道路与建筑内部，也不改场景规格、小镇布局与 golden。
 * 几何全部来自 buildFarmLayout；各垄的作物与果树用同一组参数经 orderedFarmPlots 取回（同一纯函数、同一顺序），
 * 所以第 i 垄的第 j 格就是第 i 群的第 j 株作物，垄末格是该群的果树。
 *
 * 画家序：地面（草地 / 季节草）→ 土垄 → 固定景物（农舍、出货箱、垄头木牌）→ 作物与果树 → 作物头顶标记 → 农场化身。
 * 地面、土垄、景物、作物与果树和场景瓦片一样参与昼夜预混合（scenePalette）；标记与小镇的状态图标同例用原调色板，
 * 傍晚 / 夜晚不被压暗或染色。不传 daylight 时就是原调色板与非季节草。图集缺某片瓦片或某个色槽时跳过那一笔，不报错。
 *
 * 标记（架构师 2026-12-19 裁定）：在农场画布缓冲里用内联 8×8 像素点阵直写，不是 DOM 叠加；不新增图标资产、瓦片或色槽。
 * 等你验收画问号（与 PixelIcon 的 question 同一点阵），颜色取既有 status.waiting；受阻缺水画水滴（顶尖底圆），
 * 颜色取既有 status.error。形状与颜色双重区分，不只靠颜色。标记画在作物瓦片的正上方一行（作物成熟时会占满整格，
 * 格内没有余地），随整数倍缩放，越界部分由 blitRect 裁剪。
 *
 * 收获（pixel-town-harvest）：hidden 里的 task id（本机已标记或已自动入箱）不画作物与标记，土垄与几何保留；
 * 农场化身（avatar）复用小镇化身的母版帧与 Appearance，以原调色板画在作物之上的所在格，不参与昼夜预混合。
 */

import { type Appearance } from '../../main/scene/appearance'
import { type Atlas, readImageIndices, tileImage } from '../../main/scene/atlas'
import { CELL_WALL, type FloorLayout } from '../../main/scene/layout'
import { blitRect, createBuffer, type PixelBuffer, type Rgba } from './blit'
import { daylightOverlay, mixPalette, type DaylightState } from './daylight'
import type { Viewport } from './draw-floor'
import { paintSprite, spriteOrigin, townGroundTile } from './draw-town'
import { type CropMarker, type FarmCrop, type FarmCrops } from './farm-crops'
import { buildFarmLayout, type Cell, cropTileId, FARM_CELL_PX, orderedFarmPlots, treeTileId } from './farm-map'

export interface DrawFarmInput {
  /** 小镇布局：只读 rooms 的 roomId（建筑顺序之外的房间按防御规则追加）。 */
  layout: Pick<FloorLayout, 'rooms'>
  /** buildFarmCrops 的输出。 */
  farm: FarmCrops
  /** 建筑顺序（farmBuildingOrder 的结果）。 */
  order: readonly string[]
  atlas: Atlas
  view: Viewport
  /** 农场外的底色（视口大于农场时露出的部分）。 */
  background: Rgba
  /** 昼夜与季节：传了才换季节草、按时段预混合场景瓦片；不传（或 null）保持原调色板与非季节草。 */
  daylight?: DaylightState | null
  /** 农场化身（pixel-town-harvest）：传了就画在作物之上的所在格；不传（或 null）一笔不画。 */
  avatar?: FarmAvatarDraw | null
  /** 隐藏的 task id（本机已标记或已自动入箱）：这些作物与标记不画，土垄与几何保留。 */
  hidden?: ReadonlySet<string>
  /** 走路帧相位与静态态：化身 moving 时取帧；减少动态效果 / quiet 传 staticFrames。 */
  animPhase?: number
  staticFrames?: boolean
}

/** 农场化身的绘制态：格、朝向、是否走动与造型（与小镇化身的固定专属造型同一来源）。 */
export interface FarmAvatarDraw {
  readonly cell: Cell
  readonly facing: string
  readonly moving: boolean
  readonly appearance: Appearance
}

/** 作物头顶标记的边长（源像素），与 PixelIcon 的 8×8 图标同尺寸。 */
export const FARM_MARKER_PX = 8

/** 着色标记的种类（CropMarker 去掉「无标记」）。 */
export type FarmMarker = Exclude<CropMarker, null>

/**
 * 标记所用的既有调色板槽位：与 inworld-info 的任务状态槽位（taskReview / taskBlocked）同一取法，不新增色值。
 * 问号与水滴的颜色不同，形状也不同。
 */
export const FARM_MARKER_SLOTS: Readonly<Record<FarmMarker, string>> = {
  question: 'status.waiting',
  water: 'status.error'
}

/** 问号点阵（'#' 着色）：与 PixelIcon.tsx 的 question 图标逐行相同。 */
const QUESTION_GLYPH: readonly string[] = [
  '.####...',
  '##..##..',
  '....##..',
  '...##...',
  '..##....',
  '..##....',
  '........',
  '..##....'
]

/** 水滴点阵（'#' 着色）：顶尖底圆的实心水滴。 */
const WATER_GLYPH: readonly string[] = [
  '....#...',
  '...###..',
  '..#####.',
  '.#######',
  '.#######',
  '.#######',
  '..#####.',
  '...###..'
]

const TRANSPARENT: Rgba = { r: 0, g: 0, b: 0, a: 0 }

/** 点阵转成 blitRect 的源位图（行主序，1 为着色格）；行数或列数不是 8 时抛错，图集画不出错位的标记。 */
function glyphToSource(glyph: readonly string[]): Uint8Array {
  if (glyph.length !== FARM_MARKER_PX || glyph.some((row) => row.length !== FARM_MARKER_PX)) {
    throw new Error(`marker glyph must be ${FARM_MARKER_PX}x${FARM_MARKER_PX}`)
  }
  const source = new Uint8Array(FARM_MARKER_PX * FARM_MARKER_PX)
  glyph.forEach((row, y) => {
    for (let x = 0; x < FARM_MARKER_PX; x++) if (row[x] === '#') source[y * FARM_MARKER_PX + x] = 1
  })
  return source
}

const MARKER_SOURCES: Readonly<Record<FarmMarker, Uint8Array>> = {
  question: glyphToSource(QUESTION_GLYPH),
  water: glyphToSource(WATER_GLYPH)
}

export function drawFarm(input: DrawFarmInput): PixelBuffer {
  const { atlas, view, background } = input
  const daylight = input.daylight ?? null
  const hidden = input.hidden ?? null
  const farmLayout = buildFarmLayout(input.layout, input.farm, input.order)
  const plots = orderedFarmPlots(input.layout, input.farm, input.order)
  const buffer = createBuffer(view.width, view.height, background)
  const scale = view.scale
  const cell = FARM_CELL_PX * scale
  const ox = -view.scrollX
  const oy = -view.scrollY
  const tilePalette = atlas.palette.map((entry) => entry.rgba)
  // 傍晚 / 夜晚：场景瓦片用与 daylight 色预混合的调色板（白天与不传 daylight 时就是原调色板）；农场外底色不参与
  const overlay = daylight === null ? null : daylightOverlay(daylight.phase)
  const scenePalette = overlay === null ? tilePalette : mixPalette(tilePalette, overlay.color, overlay.alpha)

  const onScreen = (gx: number, gy: number): boolean => {
    const px = ox + gx * cell
    const py = oy + gy * cell
    return px < view.width && py < view.height && px + cell > 0 && py + cell > 0
  }
  const paintImage = (image: NonNullable<ReturnType<typeof tileImage>>, destX: number, destY: number, palette: readonly Rgba[]): void => {
    blitRect(buffer, {
      source: readImageIndices(atlas, image),
      sourceWidth: image.width,
      sourceHeight: image.height,
      sourceX: 0,
      sourceY: 0,
      width: image.width,
      height: image.height,
      destX,
      destY,
      scale,
      palette
    })
  }
  // 整格落在视口外的跳过；图集缺该瓦片时跳过这一格，不报错，其余照常
  const paintCell = (at: Cell, tileId: string): void => {
    if (!onScreen(at.x, at.y)) return
    const image = tileImage(atlas, tileId)
    if (image !== null) paintImage(image, ox + at.x * cell, oy + at.y * cell, scenePalette)
  }

  // 1. 地面层：整张农场铺草地 / 杂草（有季节时走季节草），与小镇同一处地面映射
  for (let gy = 0; gy < farmLayout.height; gy++) {
    for (let gx = 0; gx < farmLayout.width; gx++) {
      if (!onScreen(gx, gy)) continue
      paintCell({ x: gx, y: gy }, townGroundTile(gx, gy, CELL_WALL, daylight?.season))
    }
  }

  // 2. 土垄层：私聊菜园行、各群垄（作物格与垄末果树格）、空田
  for (const at of farmLayout.garden.soil) paintCell(at, 'farm-soil')
  for (const row of farmLayout.plots) for (const at of row.soil) paintCell(at, 'farm-soil')
  for (const at of farmLayout.emptyField ?? []) paintCell(at, 'farm-soil')

  // 3. 固定景物：农舍、出货箱、每条垄垄头的木牌
  paintCell(farmLayout.house, 'farm-house')
  paintCell(farmLayout.bin, 'farm-bin')
  for (const row of farmLayout.plots) paintCell(row.sign, 'farm-sign')

  // 4. 作物与果树：菜园作物在菜园行，群作物沿垄连续，果树在垄末；带标记的作物留到最后画
  const marked: { at: Cell; marker: FarmMarker }[] = []
  const paintCrop = (crop: FarmCrop, at: Cell): void => {
    if (hidden !== null && hidden.has(crop.id)) return
    paintCell(at, cropTileId(crop))
    if (crop.marker !== null) marked.push({ at, marker: crop.marker })
  }
  farmLayout.garden.crops.forEach((at, index) => {
    const crop = input.farm.garden[index]
    if (crop !== undefined) paintCrop(crop, at)
  })
  farmLayout.plots.forEach((row, index) => {
    const plot = plots[index]
    if (plot === undefined) return
    row.crops.forEach((at, cropIndex) => {
      const crop = plot.crops[cropIndex]
      if (crop !== undefined) paintCrop(crop, at)
    })
    if (row.tree !== null && plot.tree !== null) paintCell(row.tree, treeTileId(plot.tree.form))
  })

  // 5. 标记：作物瓦片正上方一行、水平居中，原调色板（傍晚 / 夜晚不被压暗）；图集缺该色槽时不画，不报错
  const markerPx = FARM_MARKER_PX * scale
  for (const { at, marker } of marked) {
    const colour = atlas.paletteByName.get(FARM_MARKER_SLOTS[marker])?.rgba
    if (colour === undefined) continue
    // 源是内联点阵（不是图集里的图像），调色板只有两项：0 不画、1 标记色
    blitRect(buffer, {
      source: MARKER_SOURCES[marker],
      sourceWidth: FARM_MARKER_PX,
      sourceHeight: FARM_MARKER_PX,
      sourceX: 0,
      sourceY: 0,
      width: FARM_MARKER_PX,
      height: FARM_MARKER_PX,
      destX: ox + at.x * cell + ((cell - markerPx) / 2 | 0),
      destY: oy + at.y * cell - markerPx,
      scale,
      palette: [TRANSPARENT, colour]
    })
  }
  // 6. 农场化身（pixel-town-harvest）：复用小镇化身的母版帧与 Appearance，原调色板（不参与昼夜预混合），画在作物与标记之上
  const avatar = input.avatar ?? null
  if (avatar !== null) {
    const frameW = atlas.characterFrame.width * scale
    const frameH = atlas.characterFrame.height * scale
    const origin = spriteOrigin(avatar.cell.x, avatar.cell.y, cell, frameW, frameH, ox, oy)
    paintSprite(buffer, atlas, origin, frameW, avatar.appearance, avatar.facing, null, avatar.moving, input.animPhase ?? 0, input.staticFrames ?? false, scale, null)
  }
  return buffer
}
