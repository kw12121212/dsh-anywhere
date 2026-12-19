import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas } from '../../main/scene/atlas'
import { type FloorLayout } from '../../main/scene/layout'
import { buildScene, type Scene } from '../../main/scene/scene'
import { type SceneSpec, parseSceneSpec } from '../../main/scene/spec'
import { clampFrame, fitFrame, fitScale, panBy, zoomBy } from './camera'
import { CROP_SPECIES, type CropForm, type CropSpecies, type FarmCrop, type FarmCrops, type FarmPlot, type FarmTree, type TreeForm } from './farm-crops'
import {
  FARM_EMPTY_FIELD_LENGTH,
  FARM_FIRST_PLOT_ROW,
  FARM_GARDEN_MIN_LENGTH,
  FARM_MIN_WIDTH,
  FARM_PLOT_STRIDE,
  buildFarmLayout,
  cropTileId,
  farmBuildingOrder,
  farmFramingPx,
  farmSignCell,
  isGenericCropForm,
  orderedFarmPlots,
  treeTileId
} from './farm-map'
import { buildingIndexMap } from './town'

/** 仓库根的真实图集、场景规格、瓦片定义与 12 份夹具（测试在 node 里跑）：渲染层 tsconfig 不带 node 类型，经非字面量的动态 import 读文件。 */
interface Fs {
  readFileSync(path: URL): Uint8Array
  readdirSync(path: URL): string[]
  existsSync(path: URL): boolean
}
const fs = (await import('node:fs' as string)) as Fs
const root = new URL('../../../', import.meta.url)
const text = (path: string): string => new TextDecoder().decode(fs.readFileSync(new URL(path, root)))
const spec: SceneSpec = parseSceneSpec(text('testdata/pixel-office/scene-spec.json'))
const atlas: Atlas = parseAtlas(JSON.parse(text('assets/pixel/generated/frames.json')) as unknown, fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root)))
const tileIds: readonly string[] = (JSON.parse(text('assets/pixel/tiles.json')) as { tiles: { id: string }[] }).tiles.map((tile) => tile.id)

const fixtureRoot = new URL('testdata/pixel-office/fixtures/', root)
const fixtureIds = fs.readdirSync(fixtureRoot).filter((id) => fs.existsSync(new URL(`${id}/state.json`, fixtureRoot))).sort()
const envelope = (fixtureId: string, file: 'state' | 'live'): unknown =>
  (JSON.parse(text(`testdata/pixel-office/fixtures/${fixtureId}/${file}.json`)) as { value: unknown }).value

function layoutOf(state: unknown, live: unknown): FloorLayout {
  const scene: Scene = buildScene(spec, atlas, state, live, null, 0)
  return scene.layouts.values().next().value as FloorLayout
}

interface Team {
  sections: { id: string; name?: string }[]
  rooms: { id: string; sectionId: string | null; members: string[] }[]
}

/** 手工团队快照：按场景管线建出首帧场景，取小镇布局与场景模型。 */
function townOf(team: Team): { layout: FloorLayout; scene: Scene } {
  const bots = team.rooms.flatMap((room) => room.members.map((memberId) => ({ id: memberId, name: `Bot ${memberId}`, sectionId: null, sessionId: memberId, role: '工程师' })))
  const state = {
    mainBotIds: [] as string[],
    sections: team.sections,
    rooms: team.rooms.map((room) => ({ id: room.id, members: room.members, sectionId: room.sectionId, sessionId: room.id })),
    bots,
    agents: [] as { id: string; name: string }[]
  }
  const scene: Scene = buildScene(spec, atlas, state, null, null, 0)
  return { layout: scene.layouts.values().next().value as FloorLayout, scene }
}

/**
 * 两个街区，且 roomId 的全局码点序与街区顺序相反：分组顺序是乙（sec-b）在前、甲（sec-a）在后，
 * 乙街区的房间叫 room-a、room-c，甲街区的叫 room-b、room-d、room-empty，另有未归组的 room-open。
 * 建筑顺序是 未归组 → 乙 → 甲，即 room-open、room-a、room-c、room-b、room-d、room-empty；
 * 而 layout.rooms 的全局 roomId 序是 room-a、room-b、room-c、room-d、room-empty、room-open。
 */
const twoBlocks = (): Team => ({
  sections: [{ id: 'sec-b', name: '乙' }, { id: 'sec-a', name: '甲' }],
  rooms: [
    { id: 'room-a', sectionId: 'sec-b', members: ['m-a'] },
    { id: 'room-c', sectionId: 'sec-b', members: ['m-c'] },
    { id: 'room-b', sectionId: 'sec-a', members: ['m-b'] },
    { id: 'room-d', sectionId: 'sec-a', members: ['m-d'] },
    { id: 'room-empty', sectionId: 'sec-a', members: ['m-e'] },
    { id: 'room-open', sectionId: null, members: ['m-o'] }
  ]
})

const crop = (id: string, form: CropForm = 'seedling', species: CropSpecies = 'wheat', marker: FarmCrop['marker'] = null): FarmCrop => ({
  id,
  species,
  status: 'active',
  form,
  marker,
  labelKey: `key-${form}`,
  updatedAt: 0
})
const tree = (form: TreeForm = 'leafy'): FarmTree => ({ form, labelKey: `key-${form}`, complete: false })
const plot = (roomId: string, count: number, withTree: FarmTree | null = null): FarmPlot => ({
  roomId,
  crops: Array.from({ length: count }, (_, index) => crop(`t-${roomId}-${index}`)),
  tree: withTree
})
const farmOf = (plots: readonly FarmPlot[], garden: readonly FarmCrop[] = []): FarmCrops => ({ plots, garden })
const at = (cell: { x: number; y: number } | null): string => (cell === null ? 'null' : `${cell.x},${cell.y}`)
const cellsOf = (cells: readonly { x: number; y: number }[]): string[] => cells.map(at)
const CROP_FORMS: readonly CropForm[] = ['seedling', 'sprout', 'large', 'heading', 'mature']

describe('入口路牌格（farm-map-entry-and-navigation）', () => {
  it('12 份夹具：有走廊行的取第一条的最东格，没有走廊行的不给路牌格', () => {
    expect(fixtureIds).toHaveLength(12)
    const withRow: string[] = []
    const withoutRow: string[] = []
    for (const fixtureId of fixtureIds) {
      const layout = layoutOf(envelope(fixtureId, 'state'), fs.existsSync(new URL(`${fixtureId}/live.json`, fixtureRoot)) ? envelope(fixtureId, 'live') : null)
      const row = layout.corridorRows[0]
      if (row === undefined) {
        withoutRow.push(fixtureId)
        expect(farmSignCell(layout), fixtureId).toBeNull()
      } else {
        withRow.push(fixtureId)
        expect(farmSignCell(layout), fixtureId).toEqual({ x: row.xTo, y: row.y })
      }
    }
    expect(withRow.length + withoutRow.length).toBe(12)
    expect(withRow.length).toBeGreaterThan(0)
  })

  it('没有走廊行，或该格落在小镇范围外（越界、负数、非整数）时不给路牌格', () => {
    const layout = layoutOf(envelope('simple-packing', 'state'), null)
    const base = { width: layout.width, height: layout.height, corridorRows: layout.corridorRows }
    expect(farmSignCell({ ...base, corridorRows: [] })).toBeNull()
    expect(farmSignCell({ ...base, corridorRows: [{ xFrom: 0, xTo: layout.width, y: 3 }] })).toBeNull()
    expect(farmSignCell({ ...base, corridorRows: [{ xFrom: 0, xTo: 2, y: layout.height }] })).toBeNull()
    expect(farmSignCell({ ...base, corridorRows: [{ xFrom: 0, xTo: -1, y: 3 }] })).toBeNull()
    expect(farmSignCell({ ...base, corridorRows: [{ xFrom: 0, xTo: 2, y: -4 }] })).toBeNull()
    expect(farmSignCell({ ...base, corridorRows: [{ xFrom: 0, xTo: 2.5, y: 3 }] })).toBeNull()
    // 边界内：最东一列与最下一行仍算在范围内
    expect(farmSignCell({ ...base, corridorRows: [{ xFrom: 0, xTo: layout.width - 1, y: layout.height - 1 }] })).toEqual({ x: layout.width - 1, y: layout.height - 1 })
  })
})

describe('垄序同建筑顺序（farm-map-plots-layout-and-order）', () => {
  it('两个街区、roomId 全局序与街区顺序相反：建筑顺序是 未归组 → 街区顺序 → 街区内码点序，与 buildingIndexMap 一致', () => {
    const { layout, scene } = townOf(twoBlocks())
    expect(layout.rooms.map((box) => box.roomId)).toEqual(['room-a', 'room-b', 'room-c', 'room-d', 'room-empty', 'room-open'])
    const order = farmBuildingOrder(scene.model)
    expect(order).toEqual(['room-open', 'room-a', 'room-c', 'room-b', 'room-d', 'room-empty'])
    expect(order).not.toEqual(layout.rooms.map((box) => box.roomId))
    expect(order).toEqual([...buildingIndexMap(layout, scene).keys()])
  })

  it('各群垄按建筑顺序排列；空 tasks 的群仍保留；额外房间按输入顺序追加在最后', () => {
    const { layout, scene } = townOf(twoBlocks())
    const order = farmBuildingOrder(scene.model)
    const input = [plot('room-d', 1), plot('room-a', 1), plot('room-x', 1), plot('room-c', 1), plot('room-b', 1), plot('room-empty', 0)]
    const snapshot = input.map((item) => item.roomId)
    const ordered = orderedFarmPlots(layout, farmOf(input), order)
    expect(ordered.map((item) => item.roomId)).toEqual(['room-a', 'room-c', 'room-b', 'room-d', 'room-empty', 'room-x'])
    // 空 tasks 的 room-empty 那一垄还在，且就是输入里的同一个对象（不复制、不改输入）
    expect(ordered.find((item) => item.roomId === 'room-empty')?.crops).toEqual([])
    expect(ordered[0]).toBe(input[1])
    expect(input.map((item) => item.roomId)).toEqual(snapshot)
  })

  it('按 layout.rooms 的全局 roomId 序排会得到另一个顺序（改回去本用例即失败）', () => {
    const { layout, scene } = townOf(twoBlocks())
    const order = farmBuildingOrder(scene.model)
    const farm = farmOf([plot('room-d', 1), plot('room-a', 1), plot('room-c', 1), plot('room-b', 1)])
    const byLayoutRooms = layout.rooms.map((box) => box.roomId).filter((roomId) => farm.plots.some((item) => item.roomId === roomId))
    expect(byLayoutRooms).toEqual(['room-a', 'room-b', 'room-c', 'room-d'])
    expect(orderedFarmPlots(layout, farm, order).map((item) => item.roomId)).toEqual(['room-a', 'room-c', 'room-b', 'room-d'])
  })

  it('布局里有、建筑顺序里没有的房间按码点序排在已知建筑之后；没有垄的群不出现', () => {
    const layout = { rooms: [{ roomId: 'room-z' }, { roomId: 'room-k' }, { roomId: 'room-a' }].map((box) => ({ ...box, x: 0, y: 0, width: 3, height: 3, interior: { x: 1, y: 1, width: 1, height: 1 }, door: { x: 1, y: 2 }, seats: [] })) }
    const ordered = orderedFarmPlots(layout, farmOf([plot('room-x', 1), plot('room-k', 1), plot('room-z', 1), plot('room-a', 1)]), ['room-a'])
    expect(ordered.map((item) => item.roomId)).toEqual(['room-a', 'room-k', 'room-z', 'room-x'])
  })
})

describe('农场几何（确定性）', () => {
  // 【适配理由：pixel-town-harvest 把每条群垄改为占两行——垄行之后（含最后一条）各留一行可通行草地走道，空田在全部垄与走道之后；
  //  宽度仍只随最长垄、高度随垄数与走道增长。垄序、木牌 / 作物 / 果树的相对位置、固定景物与最小宽度断言不变，只换行号与高度期望。】
  it('农舍、出货箱与私聊菜园位置固定，不随群数变化；群垄从第 3 行起每群一垄、每垄占两行', () => {
    const few = buildFarmLayout({ rooms: [] }, farmOf([plot('r-1', 2), plot('r-2', 0, tree()), plot('r-3', 3)]), ['r-1', 'r-2', 'r-3'])
    const many = buildFarmLayout({ rooms: [] }, farmOf([plot('r-1', 1), plot('r-2', 1), plot('r-3', 1), plot('r-4', 1), plot('r-5', 1)]), ['r-1', 'r-2', 'r-3', 'r-4', 'r-5'])
    expect(FARM_PLOT_STRIDE).toBe(2)
    expect(at(few.house)).toBe('0,0')
    expect(at(many.house)).toBe('0,0')
    expect(at(few.bin)).toBe('2,0')
    expect(at(many.bin)).toBe('2,0')
    expect(few.garden.y).toBe(1)
    expect(few.plots.map((row) => row.y)).toEqual([FARM_FIRST_PLOT_ROW, 5, 7])
    expect(FARM_FIRST_PLOT_ROW).toBe(3)
    // 第 1 垄：木牌在垄头，2 株作物连续在 x=1、2，没有树，垄长 3
    expect(at(few.plots[0].sign)).toBe('0,3')
    expect(cellsOf(few.plots[0].crops)).toEqual(['1,3', '2,3'])
    expect(few.plots[0].tree).toBeNull()
    expect(cellsOf(few.plots[0].soil)).toEqual(['1,3', '2,3'])
    expect(few.plots[0].length).toBe(3)
    // 第 2 垄（第 5 行，第 4 行是走道）：空 tasks 但有果树——果树在垄末 x=1，垄长 2
    expect(cellsOf(few.plots[1].crops)).toEqual([])
    expect(at(few.plots[1].tree)).toBe('1,5')
    expect(cellsOf(few.plots[1].soil)).toEqual(['1,5'])
    expect(few.plots[1].length).toBe(2)
    // 第 3 垄（第 7 行，第 6 行是走道）：3 株
    expect(cellsOf(few.plots[2].crops)).toEqual(['1,7', '2,7', '3,7'])
    expect(few.plots[2].length).toBe(4)
    expect(few.emptyField).toBeNull()
  })

  it('菜园行固定在第 1 行从最左格起；少于 4 株时土垄仍铺 4 格', () => {
    const three = buildFarmLayout({ rooms: [] }, farmOf([], [crop('g-0'), crop('g-1'), crop('g-2')]), [])
    expect(FARM_GARDEN_MIN_LENGTH).toBe(4)
    expect(cellsOf(three.garden.soil)).toEqual(['0,1', '1,1', '2,1', '3,1'])
    expect(cellsOf(three.garden.crops)).toEqual(['0,1', '1,1', '2,1'])
    const five = buildFarmLayout({ rooms: [] }, farmOf([], [crop('g-0'), crop('g-1'), crop('g-2'), crop('g-3'), crop('g-4')]), [])
    expect(cellsOf(five.garden.soil)).toEqual(['0,1', '1,1', '2,1', '3,1', '4,1'])
    expect(five.garden.crops).toHaveLength(5)
  })

  it('有树时果树在垄末、作物格在前；垄长与木牌各占一格', () => {
    const layout = buildFarmLayout({ rooms: [] }, farmOf([plot('r-1', 4, tree('fruiting'))]), ['r-1'])
    expect(cellsOf(layout.plots[0].crops)).toEqual(['1,3', '2,3', '3,3', '4,3'])
    expect(at(layout.plots[0].tree)).toBe('5,3')
    expect(cellsOf(layout.plots[0].soil)).toEqual(['1,3', '2,3', '3,3', '4,3', '5,3'])
    expect(layout.plots[0].length).toBe(6)
  })

  it('垄长随作物数增长并撑宽地图；宽度只随最长垄、高度随垄数与走道增长；最短保持 8 格宽', () => {
    expect(FARM_MIN_WIDTH).toBe(8)
    const short = buildFarmLayout({ rooms: [] }, farmOf([plot('r', 2)]), ['r'])
    expect(short.width).toBe(8)
    // 一垄：农舍行、菜园行、走道行、垄行、垄后走道行 = 5
    expect(short.height).toBe(5)
    const twenty = buildFarmLayout({ rooms: [] }, farmOf([plot('r', 20)]), ['r'])
    expect(twenty.plots[0].length).toBe(21)
    expect(twenty.width).toBe(22)
    expect(twenty.height).toBe(5)
    const thirty = buildFarmLayout({ rooms: [] }, farmOf([plot('r', 30)]), ['r'])
    expect(thirty.width).toBe(32)
    const fiveRows = buildFarmLayout({ rooms: [] }, farmOf([plot('r-1', 1), plot('r-2', 1), plot('r-3', 1), plot('r-4', 1), plot('r-5', 1)]), ['r-1', 'r-2', 'r-3', 'r-4', 'r-5'])
    expect(fiveRows.height).toBe(13)
    // 取景矩形向四周多留 1 格
    expect(thirty.framing).toEqual({ x: -1, y: -1, width: 34, height: 7 })
  })

  it('空农场：没有任何作物与果树时画一条空田土垄，固定景物照旧', () => {
    expect(FARM_EMPTY_FIELD_LENGTH).toBe(6)
    const nothing = buildFarmLayout({ rooms: [] }, farmOf([]), [])
    expect(nothing.plots).toEqual([])
    expect(nothing.emptyField).not.toBeNull()
    expect(cellsOf(nothing.emptyField ?? [])).toEqual(['0,3', '1,3', '2,3', '3,3', '4,3', '5,3'])
    expect(nothing.width).toBe(8)
    expect(nothing.height).toBe(4)
    expect(at(nothing.house)).toBe('0,0')
    expect(at(nothing.bin)).toBe('2,0')
    // 有群但都空 tasks、也没有树：仍是空农场，空群保留一条只有木牌的垄
    const bare = buildFarmLayout({ rooms: [] }, farmOf([plot('r-1', 0), plot('r-2', 0)]), ['r-1', 'r-2'])
    expect(bare.emptyField).not.toBeNull()
    // 空田在两条垄（第 3、5 行）及其走道（第 4、6 行）之后
    expect(at(bare.emptyField?.[0] ?? null)).toBe('0,7')
    expect(bare.plots.map((row) => row.length)).toEqual([1, 1])
    expect(bare.height).toBe(8)
    // 只要有果树或菜园作物就不算空农场
    expect(buildFarmLayout({ rooms: [] }, farmOf([plot('r-1', 0, tree())]), ['r-1']).emptyField).toBeNull()
    expect(buildFarmLayout({ rooms: [] }, farmOf([], [crop('g-0')]), []).emptyField).toBeNull()
  })

  it('同一输入两次结果相同，且垄序就是传入的建筑顺序', () => {
    const { layout, scene } = townOf(twoBlocks())
    const order = farmBuildingOrder(scene.model)
    const farm = farmOf([plot('room-d', 2), plot('room-a', 1), plot('room-b', 1, tree()), plot('room-c', 1)], [crop('g-0')])
    const first = buildFarmLayout(layout, farm, order)
    const second = buildFarmLayout(layout, farm, order)
    expect(JSON.stringify(first)).toBe(JSON.stringify(second))
    expect(first.plots.map((row) => row.roomId)).toEqual(['room-a', 'room-c', 'room-b', 'room-d'])
    expect(at(first.plots[2].tree)).toBe('2,7')
  })
})

describe('作物与果树的瓦片映射（farm-map-crop-forms-tiles-and-daylight）', () => {
  it('6 种作物 × 5 形态得到 30 个互不相同的瓦片 id，全部在瓦片定义里', () => {
    expect(CROP_SPECIES).toHaveLength(6)
    const ids = CROP_SPECIES.flatMap((species) => CROP_FORMS.map((form) => cropTileId(crop(`t-${species}-${form}`, form, species))))
    expect(ids).toHaveLength(30)
    expect(new Set(ids).size).toBe(30)
    expect(ids.filter((id) => !tileIds.includes(id))).toEqual([])
    expect(ids.slice(0, 5)).toEqual(['farm-crop-wheat-seedling', 'farm-crop-wheat-sprout', 'farm-crop-wheat-large', 'farm-crop-wheat-heading', 'farm-crop-wheat-mature'])
  })

  it('发黄与枯萎用通用片，不分种类；状态标记不改变瓦片', () => {
    expect(cropTileId(crop('a', 'yellowing', 'wheat'))).toBe('farm-crop-yellowing')
    expect(cropTileId(crop('b', 'withered', 'pumpkin'))).toBe('farm-crop-withered')
    expect(isGenericCropForm('yellowing')).toBe(true)
    expect(isGenericCropForm('withered')).toBe(true)
    expect(isGenericCropForm('mature')).toBe(false)
    expect(cropTileId(crop('c', 'heading', 'tomato', 'question'))).toBe('farm-crop-tomato-heading')
    expect(cropTileId(crop('d', 'large', 'tomato', 'water'))).toBe('farm-crop-tomato-large')
    expect(tileIds).toContain('farm-crop-yellowing')
    expect(tileIds).toContain('farm-crop-withered')
  })

  it('果树四档各取一片，全部在瓦片定义里', () => {
    const forms: readonly TreeForm[] = ['sapling', 'leafy', 'blossom', 'fruiting']
    const ids = forms.map(treeTileId)
    expect(ids).toEqual(['farm-tree-sapling', 'farm-tree-leafy', 'farm-tree-blossom', 'farm-tree-fruiting'])
    expect(ids.filter((id) => !tileIds.includes(id))).toEqual([])
    for (const id of ['farm-soil', 'farm-sign', 'farm-house', 'farm-bin', 'town-farm-sign']) expect(tileIds, id).toContain(id)
  })
})

describe('取景与宽地图的相机（平移边界）', () => {
  const VIEW_W = 320
  const VIEW_H = 240

  it('取景矩形换算成源像素：一格 16 像素，含 1 格边距', () => {
    const layout = buildFarmLayout({ rooms: [] }, farmOf([]), [])
    expect(layout.framing).toEqual({ x: -1, y: -1, width: 10, height: 6 })
    expect(farmFramingPx(layout)).toEqual({ x: -16, y: -16, width: 160, height: 96 })
  })

  it('小农场整体放得下：整数倍适配并居中，拖动不改变取景', () => {
    const bounds = farmFramingPx(buildFarmLayout({ rooms: [] }, farmOf([]), []))
    expect(fitScale(bounds, VIEW_W, VIEW_H)).toBe(2)
    const frame = clampFrame(fitFrame(bounds, VIEW_W, VIEW_H), bounds, VIEW_W, VIEW_H, 1)
    expect(frame).toEqual({ x: -16, y: -28, scale: 2 })
    expect(panBy(frame, bounds, VIEW_W, VIEW_H, 1, 500, -300)).toEqual(frame)
  })

  it('长垄撑宽地图：适配倍数降到 1，可左右平移且钳在取景边界内，放大后仍可平移', () => {
    const layout = buildFarmLayout({ rooms: [] }, farmOf([plot('r', 30)]), ['r'])
    const bounds = farmFramingPx(layout)
    // 一垄占两行（垄行 + 走道）：地图高 5 格、取景高 7 格 = 112 像素
    expect(bounds).toEqual({ x: -16, y: -16, width: 544, height: 112 })
    expect(fitScale(bounds, VIEW_W, VIEW_H)).toBe(1)
    const frame = clampFrame(fitFrame(bounds, VIEW_W, VIEW_H), bounds, VIEW_W, VIEW_H, 1)
    // 水平：内容 544 宽于视口 320，可平移范围是 [-16, 208]；垂直：112 矮于视口 240，居中
    expect(frame.scale).toBe(1)
    expect(frame.x).toBeGreaterThanOrEqual(-16)
    expect(frame.x).toBeLessThanOrEqual(208)
    expect(frame.y).toBe(-80)
    const farLeft = panBy(frame, bounds, VIEW_W, VIEW_H, 1, 100000, 0)
    expect(farLeft.x).toBe(-16)
    const farRight = panBy(frame, bounds, VIEW_W, VIEW_H, 1, -100000, 0)
    expect(farRight.x).toBe(208)
    const zoomed = zoomBy(frame, bounds, VIEW_W, VIEW_H, 1, 1)
    expect(zoomed.scale).toBe(2)
    expect(panBy(zoomed, bounds, VIEW_W, VIEW_H, 1, -100000, 0).x).toBe(-16 + 544 - 160)
    expect(panBy(zoomed, bounds, VIEW_W, VIEW_H, 1, 100000, 0).x).toBe(-16)
    // 缩放不越过上限 16
    expect(zoomBy(frame, bounds, VIEW_W, VIEW_H, 1, 99).scale).toBe(16)
  })
})
