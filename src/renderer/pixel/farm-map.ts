/**
 * 农场地图几何（变更 pixel-town-farm-map）：渲染侧的确定性规则，不进 scene-spec、Scene/encodeScene 与 golden，
 * 也不改小镇布局、可走性与寻路。本文件是纯逻辑——不依赖 DOM、node 与 Electron，当前时刻全部来自已入库的 buildFarmCrops 输出。
 *
 * 坐标是农场自有网格的格坐标（一格 16 源像素），与小镇布局互不相干；draw-farm 按 buildFarmLayout 的结果用图集瓦片绘制。
 */
import { type FloorLayout, townBlockOrder } from '../../main/scene/layout'
import { type SceneModel } from '../../main/scene/model'
import { codepointCompare } from '../../main/scene/spec'
import { type CropForm, type FarmCrop, type FarmCrops, type FarmPlot, type TreeForm } from './farm-crops'

export interface Cell {
  readonly x: number
  readonly y: number
}

/** 世界格矩形。 */
export interface FarmRect {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

// —— 入口路牌 ——

/**
 * 小镇全景东侧主路行最东格：第一条走廊行（corridorRows[0]，主路行）的 xTo。没有走廊行，或该格落在小镇范围外时返回 null（不画路牌、不生成热区）。
 */
export function farmSignCell(layout: Pick<FloorLayout, 'corridorRows' | 'width' | 'height'>): Cell | null {
  const row = layout.corridorRows[0]
  if (row === undefined) return null
  const { xTo: x, y } = row
  if (!Number.isInteger(x) || !Number.isInteger(y)) return null
  if (x < 0 || y < 0 || x >= layout.width || y >= layout.height) return null
  return { x, y }
}

// —— 垄序：同 pixel-town-scene-spec 的建筑顺序 ——

/** 建筑顺序的输入：与 townBlockOrder、layoutTown 与 buildingIndexMap 相同的模型字段。 */
export type FarmOrderModel = Pick<SceneModel, 'floors' | 'rooms' | 'openFloorId'>

/**
 * 建筑顺序（roomId 序列）：街区顺序取 townBlockOrder（未归组房间所在的开放工位区在前，再按 state.sections 顺序），
 * 街区内按 roomId 码点升序。与 town.ts 的 buildingIndexMap 同一口径。
 * 不能直接用 layout.rooms：layoutTown 把它按 roomId 全局排序，房间跨街区时与建筑顺序不同。
 */
export function farmBuildingOrder(model: FarmOrderModel): string[] {
  const blocks = townBlockOrder(
    model.floors.map((floor) => floor.floorId),
    model.rooms,
    model.openFloorId
  )
  const ordered: string[] = []
  for (const blockId of blocks) {
    const roomIds = model.rooms.filter((room) => room.floorId === blockId).map((room) => room.roomId)
    roomIds.sort(codepointCompare)
    ordered.push(...roomIds)
  }
  return ordered
}

/**
 * 按建筑顺序排列各群垄。order 是 farmBuildingOrder 的结果；空 tasks 的群仍保留一垄。
 * 建筑顺序里没有、但小镇布局里有的房间（模型与布局不一致时的防御）按 roomId 码点升序排在已知建筑之后；
 * 两者都没有的额外房间按输入顺序追加。
 */
export function orderedFarmPlots(layout: Pick<FloorLayout, 'rooms'>, farm: Pick<FarmCrops, 'plots'>, order: readonly string[]): FarmPlot[] {
  const byRoom = new Map<string, FarmPlot[]>()
  for (const plot of farm.plots) {
    const list = byRoom.get(plot.roomId)
    if (list === undefined) byRoom.set(plot.roomId, [plot])
    else list.push(plot)
  }
  const placed = new Set<FarmPlot>()
  const out: FarmPlot[] = []
  const take = (roomId: string): void => {
    for (const plot of byRoom.get(roomId) ?? []) {
      if (placed.has(plot)) continue
      placed.add(plot)
      out.push(plot)
    }
  }
  for (const roomId of order) take(roomId)
  const ordered = new Set(order)
  const layoutOnly = layout.rooms.map((box) => box.roomId).filter((roomId) => !ordered.has(roomId)).sort(codepointCompare)
  for (const roomId of layoutOnly) take(roomId)
  for (const plot of farm.plots) {
    if (placed.has(plot)) continue
    placed.add(plot)
    out.push(plot)
  }
  return out
}

// —— 确定性几何 ——

/** 农舍所在的行；出货箱与农舍隔一格走道。 */
export const FARM_HOUSE_ROW = 0
export const FARM_GARDEN_ROW = 1
/** 农舍行、菜园行之后的走道行数；走道之后群垄从下一行起每垄两行（垄行加其后一行走道，见 FARM_PLOT_STRIDE）。 */
export const FARM_WALK_ROWS = 1
/** 第一条群垄所在的行：农舍行、菜园行、走道之后。 */
export const FARM_FIRST_PLOT_ROW = FARM_GARDEN_ROW + FARM_WALK_ROWS + 1
/**
 * 每条群垄占的行数（pixel-town-harvest）：垄行本身加其后一行可通行草地走道，最后一条垄后也留；
 * 走道让任一作物上方都有可站立的相邻格，农场化身才能走到成熟作物旁收获。
 */
export const FARM_PLOT_STRIDE = 2
/** 地图至少 8 格宽、菜园土垄至少 4 格长：空农场也画得出固定景物。 */
export const FARM_MIN_WIDTH = 8
export const FARM_GARDEN_MIN_LENGTH = 4
/** 空农场的那条空田土垄的长度。 */
export const FARM_EMPTY_FIELD_LENGTH = 6
/** 取景向四周多留的边距（格），与小镇取景的 1 格边距一致。 */
export const FARM_FRAMING_PAD = 1
/** 一格的边长（源像素），与相机口径一致。 */
export const FARM_CELL_PX = 16

/** 一条群垄的几何：垄头木牌、土垄上的作物与垄末果树。 */
export interface FarmPlotRow {
  readonly roomId: string
  readonly y: number
  /** 垄头木牌。 */
  readonly sign: Cell
  /** 土垄格：作物格在前，果树格在末（有树时）。 */
  readonly soil: readonly Cell[]
  /** 每株作物一格，与 plot.crops 同序、连续排列。 */
  readonly crops: readonly Cell[]
  /** 垄末果树；没有目标树时为 null。 */
  readonly tree: Cell | null
  /** 垄长（格）：木牌 1 格 + 作物数 + 果树 1 格（有树时）。 */
  readonly length: number
}

/** 私聊菜园行：固定在农舍下一行，从最左格起连续排列。 */
export interface FarmGardenRow {
  readonly y: number
  readonly soil: readonly Cell[]
  readonly crops: readonly Cell[]
}

export interface FarmLayout {
  /** 地图尺寸（格）：宽度随最长一垄与菜园增长，高度按垄数增长。 */
  readonly width: number
  readonly height: number
  readonly house: Cell
  readonly bin: Cell
  readonly garden: FarmGardenRow
  /** 已按建筑顺序排好；空 tasks 的群也有一垄。 */
  readonly plots: readonly FarmPlotRow[]
  /** 没有任何作物与果树时的那条空田土垄；否则为 null。 */
  readonly emptyField: readonly Cell[] | null
  /** 取景矩形（世界格），含 1 格边距。 */
  readonly framing: FarmRect
}

/**
 * 农场的确定性几何。垄序由 order 给定（farmBuildingOrder → orderedFarmPlots），与 orderedFarmPlots 用同一组参数：
 * 农舍在 (0,0)、出货箱在 (2,0)，私聊菜园固定在第 1 行，群垄从第 3 行起每群一垄、每垄占两行——垄头木牌、作物连续一格一株、
 * 有果树时在垄末；垄行之后（包括最后一条垄之后）各留一行可通行草地走道，空田位于全部垄与走道之后。
 * 垄长随作物数增长并撑宽地图（宽度只随最长垄），高度随垄数与走道增长；没有任何作物与果树时画一条空田土垄，固定景物照旧。
 */
export function buildFarmLayout(layout: Pick<FloorLayout, 'rooms'>, farm: FarmCrops, order: readonly string[]): FarmLayout {
  const plots = orderedFarmPlots(layout, farm, order)
  const firstPlotRow = FARM_FIRST_PLOT_ROW

  const gardenLength = Math.max(farm.garden.length, FARM_GARDEN_MIN_LENGTH)
  const garden: FarmGardenRow = {
    y: FARM_GARDEN_ROW,
    soil: Array.from({ length: gardenLength }, (_, i) => ({ x: i, y: FARM_GARDEN_ROW })),
    crops: farm.garden.map((_, i) => ({ x: i, y: FARM_GARDEN_ROW }))
  }

  const rows: FarmPlotRow[] = plots.map((plot, index) => {
    const y = firstPlotRow + index * FARM_PLOT_STRIDE
    const crops = plot.crops.map((_, i) => ({ x: 1 + i, y }))
    const tree = plot.tree === null ? null : { x: 1 + plot.crops.length, y }
    const soil = tree === null ? crops : [...crops, tree]
    return { roomId: plot.roomId, y, sign: { x: 0, y }, soil, crops, tree, length: 1 + plot.crops.length + (tree === null ? 0 : 1) }
  })

  const empty = farm.plots.every((plot) => plot.crops.length === 0 && plot.tree === null) && farm.garden.length === 0
  // 空田画在全部群垄及其走道之后，不与空群的垄重叠。
  const emptyFieldRow = firstPlotRow + rows.length * FARM_PLOT_STRIDE
  const emptyField = empty ? Array.from({ length: FARM_EMPTY_FIELD_LENGTH }, (_, i) => ({ x: i, y: emptyFieldRow })) : null

  const longest = Math.max(gardenLength, ...rows.map((row) => row.length), emptyField?.length ?? 0)
  const width = Math.max(FARM_MIN_WIDTH, longest + 1)
  const height = firstPlotRow + rows.length * FARM_PLOT_STRIDE + (emptyField === null ? 0 : 1)
  return {
    width,
    height,
    house: { x: 0, y: FARM_HOUSE_ROW },
    bin: { x: 2, y: FARM_HOUSE_ROW },
    garden,
    plots: rows,
    emptyField,
    framing: {
      x: -FARM_FRAMING_PAD,
      y: -FARM_FRAMING_PAD,
      width: width + 2 * FARM_FRAMING_PAD,
      height: height + 2 * FARM_FRAMING_PAD
    }
  }
}

// —— 瓦片映射 ——

/** 作物瓦片：按形态取 farm-crop-{species}-{form}；发黄与枯萎是通用片，不分种类。 */
export function cropTileId(crop: Pick<FarmCrop, 'species' | 'form'>): string {
  if (crop.form === 'yellowing' || crop.form === 'withered') return `farm-crop-${crop.form}`
  return `farm-crop-${crop.species}-${crop.form}`
}

/** 果树瓦片：四档各一片。 */
export function treeTileId(form: TreeForm): string {
  return `farm-tree-${form}`
}

/** 作物是否用通用片（发黄、枯萎）。 */
export function isGenericCropForm(form: CropForm): boolean {
  return form === 'yellowing' || form === 'withered'
}

/** 取景矩形换算成源像素，供相机（fitFrame/clampFrame/panBy/zoomBy）与绘制共用。 */
export function farmFramingPx(layout: Pick<FarmLayout, 'framing'>): FarmRect {
  const { framing } = layout
  return {
    x: framing.x * FARM_CELL_PX,
    y: framing.y * FARM_CELL_PX,
    width: framing.width * FARM_CELL_PX,
    height: framing.height * FARM_CELL_PX
  }
}
