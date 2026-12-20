import { describe, expect, it } from 'vitest'
import { type Atlas, parseAtlas, readImageIndices, tileImage } from '../../main/scene/atlas'
import { CELL_WALL, type RoomBox } from '../../main/scene/layout'
import { blitRect, createBuffer, type PixelBuffer, type Rgba } from './blit'
import { daylightOverlay, mixRgba, type DaylightState } from './daylight'
import type { Viewport } from './draw-floor'
import { drawFarm, FARM_MARKER_PX, FARM_MARKER_SLOTS, type FarmAvatarDraw } from './draw-farm'
import { townGroundTile } from './draw-town'
import {
  CROP_SPECIES,
  type CropForm,
  type CropMarker,
  type CropSpecies,
  type CropStatus,
  type FarmCrop,
  type FarmCrops,
  type FarmPlot,
  type FarmTree,
  type TreeForm
} from './farm-crops'
import { FARM_EMPTY_FIELD_LENGTH, FARM_FIRST_PLOT_ROW, FARM_GARDEN_ROW, FARM_PLOT_STRIDE } from './farm-map'
import { avatarAppearance } from '../../main/scene/appearance'

/** 仓库根的真实图集（测试在 node 里跑）：渲染层 tsconfig 不带 node 类型，经非字面量的动态 import 读文件。 */
interface Fs {
  readFileSync(path: URL): Uint8Array
}
const fs = (await import('node:fs' as string)) as Fs
const root = new URL('../../../', import.meta.url)
const atlas: Atlas = parseAtlas(
  JSON.parse(new TextDecoder().decode(fs.readFileSync(new URL('assets/pixel/generated/frames.json', root)))) as unknown,
  fs.readFileSync(new URL('assets/pixel/generated/atlas.bin', root))
)

const S = 16
const BG: Rgba = { r: 1, g: 2, b: 3, a: 255 }
const FULL: Viewport = { width: 640, height: 320, scrollX: 0, scrollY: 0, scale: 1 }
const SPECIFIC_FORMS: readonly CropForm[] = ['seedling', 'sprout', 'large', 'heading', 'mature']
const GENERIC_FORMS: readonly CropForm[] = ['yellowing', 'withered']
const TREE_FORMS: readonly TreeForm[] = ['sapling', 'leafy', 'blossom', 'fruiting']
/** 手写的期望点阵（不从 draw-farm 导入）：问号与 PixelIcon 的 question 逐行相同；水滴顶尖底圆。 */
const QUESTION = ['.####...', '##..##..', '....##..', '...##...', '..##....', '..##....', '........', '..##....']
const WATER = ['....#...', '...###..', '..#####.', '.#######', '.#######', '.#######', '..#####.', '...###..']

function crop(id: string, species: CropSpecies = 'wheat', form: CropForm = 'seedling', status: CropStatus = 'active', marker: CropMarker = null): FarmCrop {
  return { id, species, status, form, marker, labelKey: `key-${form}`, updatedAt: 0 }
}
function tree(form: TreeForm): FarmTree {
  return { form, labelKey: `key-${form}`, complete: false }
}
function plot(roomId: string, crops: readonly FarmCrop[], t: FarmTree | null = null): FarmPlot {
  return { roomId, crops, tree: t }
}
function roomBox(roomId: string): RoomBox {
  return { roomId, x: 0, y: 0, width: 3, height: 3, interior: { x: 1, y: 1, width: 1, height: 1 }, door: { x: 1, y: 2 }, seats: [] }
}
interface Opts {
  view?: Partial<Viewport>
  daylight?: DaylightState | null
  rooms?: readonly RoomBox[]
  /** 隐藏的 task id（pixel-town-harvest）。 */
  hidden?: ReadonlySet<string>
  /** 农场化身（pixel-town-harvest）。 */
  avatar?: FarmAvatarDraw | null
}
/** 默认：1 倍、不滚动、640×320 视口（世界格 (gx,gy) 的缓冲起点就是 (gx·16, gy·16)）。 */
function render(farm: FarmCrops, opts: Opts = {}): PixelBuffer {
  const rooms = opts.rooms ?? [roomBox('r')]
  return drawFarm({ layout: { rooms }, farm, order: rooms.map((box) => box.roomId), atlas, view: { ...FULL, ...opts.view }, background: BG, daylight: opts.daylight ?? null, hidden: opts.hidden, avatar: opts.avatar ?? null })
}
function grass(gx: number, gy: number, season?: DaylightState['season']): string {
  return townGroundTile(gx, gy, CELL_WALL, season)
}
function paletteFor(daylight: DaylightState | null): Rgba[] {
  const base = atlas.palette.map((entry) => entry.rgba)
  const overlay = daylight === null ? null : daylightOverlay(daylight.phase)
  return overlay === null ? base : base.map((rgba) => mixRgba(rgba, overlay.color, overlay.alpha))
}
function rgba(c: Rgba): string {
  return `${c.r},${c.g},${c.b},${c.a}`
}
function px(buffer: PixelBuffer, x: number, y: number): string {
  const o = (y * buffer.width + x) * 4
  return `${buffer.data[o]},${buffer.data[o + 1]},${buffer.data[o + 2]},${buffer.data[o + 3]}`
}
/** 断言缓冲里以 (x0,y0) 为起点的 16·scale 正方形恰好等于这些瓦片按序叠加的结果（调色板按 daylight 预混合）。 */
function expectTiles(buffer: PixelBuffer, x0: number, y0: number, tileIds: readonly string[], daylight: DaylightState | null, scale: number): void {
  const size = S * scale
  const want = createBuffer(size, size, { r: 0, g: 0, b: 0, a: 0 })
  const palette = paletteFor(daylight)
  for (const id of tileIds) {
    const image = tileImage(atlas, id)
    if (image === null) throw new Error(`图集缺瓦片 ${id}`)
    blitRect(want, {
      source: readImageIndices(atlas, image),
      sourceWidth: image.width,
      sourceHeight: image.height,
      sourceX: 0,
      sourceY: 0,
      width: image.width,
      height: image.height,
      destX: 0,
      destY: 0,
      scale,
      palette
    })
  }
  const label = `格 (${x0},${y0}) ← ${tileIds.join(' + ')}`
  for (let y = 0; y < size; y++) {
    const from = ((y0 + y) * buffer.width + x0) * 4
    expect([...buffer.data.slice(from, from + size * 4)], `${label} 第 ${y} 行`).toEqual([...want.data.slice(y * size * 4, (y + 1) * size * 4)])
  }
}
function expectCell(buffer: PixelBuffer, gx: number, gy: number, tileIds: readonly string[], daylight: DaylightState | null = null, scrollX = 0, scrollY = 0, scale = 1): void {
  expectTiles(buffer, gx * S * scale - scrollX, gy * S * scale - scrollY, tileIds, daylight, scale)
}
/** 作物 (gx,gy) 头顶 8×8 区域里与「同一农场去掉标记」的渲染不同的像素：形状点阵与用到的颜色（1 倍、不滚动）。 */
function markerOf(marked: PixelBuffer, base: PixelBuffer, gx: number, gy: number): { rows: string[]; colours: string[]; count: number } {
  const rows: string[] = []
  const colours = new Set<string>()
  let count = 0
  const x0 = gx * S + ((S - FARM_MARKER_PX) / 2 | 0)
  const y0 = gy * S - FARM_MARKER_PX
  for (let y = 0; y < FARM_MARKER_PX; y++) {
    let row = ''
    for (let x = 0; x < FARM_MARKER_PX; x++) {
      const m = px(marked, x0 + x, y0 + y)
      if (m === px(base, x0 + x, y0 + y)) row += '.'
      else {
        row += '#'
        colours.add(m)
        count++
      }
    }
    rows.push(row)
  }
  return { rows, colours: [...colours].sort(), count }
}
function slotRgba(name: string): Rgba {
  const entry = atlas.paletteByName.get(name)
  if (entry === undefined) throw new Error(`图集缺色槽 ${name}`)
  return entry.rgba
}

describe('draw-farm：农场画布绘制（真实图集）', () => {
  it('六种作物 × 五形态各取自己的瓦片；发黄 / 枯萎取通用片，不分种类', () => {
    for (const species of CROP_SPECIES) {
      const forms: readonly CropForm[] = [...SPECIFIC_FORMS, ...GENERIC_FORMS]
      const crops = forms.map((form, index) => crop(`${species}-${index}`, species, form))
      const buffer = render({ plots: [plot('r', crops)], garden: [] })
      crops.forEach((item, j) => {
        const gx = 1 + j
        const id = GENERIC_FORMS.includes(item.form) ? `farm-crop-${item.form}` : `farm-crop-${species}-${item.form}`
        expectCell(buffer, gx, FARM_FIRST_PLOT_ROW, [grass(gx, FARM_FIRST_PLOT_ROW), 'farm-soil', id])
      })
    }
  })

  it('四档果树画在垄末，取 farm-tree-{form}；作物在它前面连续排列', () => {
    const buffer = render({ plots: TREE_FORMS.map((form, i) => plot(`r-${i}`, [crop(`c-${i}`)], tree(form))), garden: [] })
    TREE_FORMS.forEach((form, i) => {
      // 【适配理由：pixel-town-harvest 每条垄占两行（垄行 + 走道），第 i 垄的行号是 FARM_FIRST_PLOT_ROW + i × FARM_PLOT_STRIDE】
      const gy = FARM_FIRST_PLOT_ROW + i * FARM_PLOT_STRIDE
      expectCell(buffer, 0, gy, [grass(0, gy), 'farm-sign'])
      expectCell(buffer, 1, gy, [grass(1, gy), 'farm-soil', 'farm-crop-wheat-seedling'])
      expectCell(buffer, 2, gy, [grass(2, gy), 'farm-soil', `farm-tree-${form}`])
      expectCell(buffer, 3, gy, [grass(3, gy)])
    })
  })

  it('画家序：地面 → 土垄 → 固定景物 → 作物 / 果树；每一格都是按序叠加的结果', () => {
    const buffer = render({ plots: [plot('r', [crop('a', 'wheat', 'mature')], tree('leafy'))], garden: [crop('g', 'carrot', 'large')] })
    expectCell(buffer, 6, 0, [grass(6, 0)]) // 空草地：只有地面
    expectCell(buffer, 1, FARM_GARDEN_ROW, [grass(1, 1), 'farm-soil']) // 菜园土：地面 + 土垄
    expectCell(buffer, 0, FARM_GARDEN_ROW, [grass(0, 1), 'farm-soil', 'farm-crop-carrot-large']) // 菜园作物
    expectCell(buffer, 0, 0, [grass(0, 0), 'farm-house']) // 农舍
    expectCell(buffer, 2, 0, [grass(2, 0), 'farm-bin']) // 出货箱
    expectCell(buffer, 0, FARM_FIRST_PLOT_ROW, [grass(0, 3), 'farm-sign']) // 垄头木牌
    expectCell(buffer, 1, FARM_FIRST_PLOT_ROW, [grass(1, 3), 'farm-soil', 'farm-crop-wheat-mature'])
    expectCell(buffer, 2, FARM_FIRST_PLOT_ROW, [grass(2, 3), 'farm-soil', 'farm-tree-leafy'])
    expectCell(buffer, 3, FARM_FIRST_PLOT_ROW, [grass(3, 3)])
    expect(px(buffer, 600, 310)).toBe(rgba(BG)) // 农场之外是底色
  })

  it('标记最后画：review 头顶问号取 status.waiting，blocked 头顶水滴取 status.error，形状与颜色都不同', () => {
    expect({ ...FARM_MARKER_SLOTS }).toEqual({ question: 'status.waiting', water: 'status.error' })
    const crops = [
      crop('a', 'wheat', 'seedling', 'review', 'question'),
      crop('b', 'corn', 'seedling', 'blocked', 'water'),
      crop('c', 'tomato', 'seedling', 'active'),
      crop('d', 'pumpkin', 'seedling', 'done'),
      crop('e', 'radish', 'seedling', 'cancelled')
    ]
    const marked = render({ plots: [plot('r', crops)], garden: [] })
    const base = render({ plots: [plot('r', crops.map((item) => ({ ...item, marker: null })))], garden: [] })
    const question = markerOf(marked, base, 1, FARM_FIRST_PLOT_ROW)
    const water = markerOf(marked, base, 2, FARM_FIRST_PLOT_ROW)
    expect(question.rows).toEqual(QUESTION)
    expect(water.rows).toEqual(WATER)
    expect(question.colours).toEqual([rgba(slotRgba('status.waiting'))])
    expect(water.colours).toEqual([rgba(slotRgba('status.error'))])
    expect(question.rows).not.toEqual(water.rows)
    expect(question.colours).not.toEqual(water.colours)
    // 其余状态的作物头顶没有标记；标记不改作物格本身
    for (const gx of [3, 4, 5]) expect(markerOf(marked, base, gx, FARM_FIRST_PLOT_ROW).count).toBe(0)
    expectCell(marked, 1, FARM_FIRST_PLOT_ROW, [grass(1, 3), 'farm-soil', 'farm-crop-wheat-seedling'])
  })

  it('标记最后画：盖在上一行格子的下半部之上（作物瓦片正上方），该格上半部不受影响', () => {
    const gardenMarked = render({ plots: [], garden: [crop('g', 'carrot', 'large', 'review', 'question')] })
    const gardenBase = render({ plots: [], garden: [crop('g', 'carrot', 'large')] })
    // 菜园作物在 y=1：标记占缓冲 y∈[8,16)，正是农舍格 (0,0) 的下半部
    expect(markerOf(gardenMarked, gardenBase, 0, FARM_GARDEN_ROW).rows).toEqual(QUESTION)
    for (let y = 0; y < FARM_MARKER_PX; y++) expect(px(gardenMarked, 7, y)).toBe(px(gardenBase, 7, y))
  })

  it('昼夜与季节：季节草换瓦片，傍晚 / 夜晚场景瓦片预混合，标记保持原色', () => {
    const farm: FarmCrops = { plots: [plot('r', [crop('a', 'wheat', 'mature', 'review', 'question')])], garden: [] }
    const plain = render(farm)
    const winter = render(farm, { daylight: { phase: 'day', season: 'winter' } })
    const night = render(farm, { daylight: { phase: 'night', season: 'summer' } })
    const at = (buffer: PixelBuffer): string => px(buffer, 5 * S + 8, FARM_GARDEN_ROW * S + 8)
    // 同一草格：不传 daylight 是非季节草与原调色板；冬天换季节草（白天的调色板仍是原色），两幅画面不同
    expectCell(plain, 5, FARM_GARDEN_ROW, [grass(5, FARM_GARDEN_ROW)])
    expectCell(winter, 5, FARM_GARDEN_ROW, [grass(5, FARM_GARDEN_ROW, 'winter')])
    expect(at(winter)).not.toBe(at(plain))
    // 夜晚：地面、土垄、作物都按 night 色预混合
    expectCell(night, 1, FARM_FIRST_PLOT_ROW, [grass(1, FARM_FIRST_PLOT_ROW, 'summer'), 'farm-soil', 'farm-crop-wheat-mature'], { phase: 'night', season: 'summer' })
    // 标记不参与预混合：问号像素仍是 status.waiting 原色
    const waiting = slotRgba('status.waiting')
    const overlay = daylightOverlay('night')
    if (overlay === null) throw new Error('夜晚应有叠加色')
    expect(px(night, 1 * S + 5, FARM_FIRST_PLOT_ROW * S - FARM_MARKER_PX)).toBe(rgba(waiting))
    expect(rgba(waiting)).not.toBe(rgba(mixRgba(waiting, overlay.color, overlay.alpha)))
  })

  it('不画小镇与房间：房间盒的位置尺寸都不影响画面，缓冲里只有背景色与农场瓦片的调色板色', () => {
    const farm: FarmCrops = { plots: [plot('r', [crop('a', 'carrot', 'mature')])], garden: [crop('g')] }
    const bare = render(farm)
    const moved = render(farm, { rooms: [{ ...roomBox('r'), x: 5, y: 7, width: 12, height: 9, door: { x: 11, y: 15 } }] })
    const none = render(farm, { rooms: [] })
    expect([...moved.data]).toEqual([...bare.data])
    expect([...none.data]).toEqual([...bare.data])
    const allowed = new Set<string>([rgba(BG)])
    for (const id of ['town-grass', 'town-grass-weeds-a', 'town-grass-weeds-b', 'farm-soil', 'farm-house', 'farm-bin']) {
      const image = tileImage(atlas, id)
      if (image === null) throw new Error(`图集缺瓦片 ${id}`)
      for (const index of readImageIndices(atlas, image)) {
        const entry = atlas.palette[index]
        if (entry !== undefined && entry.rgba.a !== 0) allowed.add(rgba(entry.rgba))
      }
    }
    const empty = render({ plots: [], garden: [] })
    let foreign = 0
    for (let o = 0; o < empty.data.length; o += 4) {
      if (!allowed.has(`${empty.data[o]},${empty.data[o + 1]},${empty.data[o + 2]},${empty.data[o + 3]}`)) foreign++
    }
    expect(foreign).toBe(0)
  })

  it('空农场：农舍、出货箱与空田土垄都在，没有木牌；有群但全空时只多垄头木牌', () => {
    const empty = render({ plots: [], garden: [] })
    expectCell(empty, 0, 0, [grass(0, 0), 'farm-house'])
    expectCell(empty, 2, 0, [grass(2, 0), 'farm-bin'])
    for (let i = 0; i < FARM_EMPTY_FIELD_LENGTH; i++) expectCell(empty, i, FARM_FIRST_PLOT_ROW, [grass(i, FARM_FIRST_PLOT_ROW), 'farm-soil'])
    expectCell(empty, FARM_EMPTY_FIELD_LENGTH, FARM_FIRST_PLOT_ROW, [grass(FARM_EMPTY_FIELD_LENGTH, FARM_FIRST_PLOT_ROW)])
    const idle = render({ plots: [plot('r', [])], garden: [] })
    expectCell(idle, 0, FARM_FIRST_PLOT_ROW, [grass(0, 3), 'farm-sign'])
    expectCell(idle, 1, FARM_FIRST_PLOT_ROW, [grass(1, 3)])
    // 【适配理由：pixel-town-harvest 空垄之后留一行走道，空田在垄与走道之后（第 5 行）】
    expectCell(idle, 0, FARM_FIRST_PLOT_ROW + 1, [grass(0, 4)])
    for (let i = 0; i < FARM_EMPTY_FIELD_LENGTH; i++) expectCell(idle, i, FARM_FIRST_PLOT_ROW + FARM_PLOT_STRIDE, [grass(i, 5), 'farm-soil'])
  })

  it('裁剪与缩放：滚动后的落点、越界部分被裁、农场之外是底色；3 倍放大时标记是 3×3 块；零尺寸视口不抛错', () => {
    const farm: FarmCrops = { plots: [plot('r', [crop('a', 'wheat', 'mature', 'review', 'question'), crop('b', 'carrot', 'large')])], garden: [crop('g', 'tomato', 'sprout')] }
    const waiting = rgba(slotRgba('status.waiting'))
    const scrolled = render(farm, { view: { width: 40, height: 40, scrollX: 14, scrollY: 46, scale: 1 } })
    expect(scrolled.width).toBe(40)
    expect(scrolled.height).toBe(40)
    expectCell(scrolled, 1, FARM_FIRST_PLOT_ROW, [grass(1, 3), 'farm-soil', 'farm-crop-wheat-mature'], null, 14, 46)
    // 问号只剩最底一行露在缓冲第 1 行（点阵第 7 行的第 2、3 列）；缓冲第 0 行对应点阵第 6 行是空的
    expect(px(scrolled, 8, 1)).toBe(waiting)
    expect(px(scrolled, 8, 0)).not.toBe(waiting)
    expect(px(scrolled, 7, 1)).not.toBe(waiting)
    // 世界第 4 行起没有农场内容：整行都是底色
    for (let x = 0; x < 40; x += 1) expect(px(scrolled, x, 39)).toBe(rgba(BG))
    // 3 倍放大：格 48 像素，标记 24 像素，每个点阵像素是 3×3 块（点阵第 0 行是 .####...）
    const big = render(farm, { view: { width: 200, height: 200, scrollX: 0, scrollY: 0, scale: 3 } })
    expectCell(big, 1, FARM_FIRST_PLOT_ROW, [grass(1, 3), 'farm-soil', 'farm-crop-wheat-mature'], null, 0, 0, 3)
    for (let dy = 0; dy < 3; dy++) for (let dx = 0; dx < 3; dx++) expect(px(big, 63 + dx, 120 + dy)).toBe(waiting)
    expect(px(big, 60, 120)).not.toBe(waiting)
    expect(px(big, 75, 120)).not.toBe(waiting)
    expect(render(farm, { view: { width: 0, height: 0, scrollX: 0, scrollY: 0, scale: 1 } }).data.length).toBe(0)
  })

  it('隐藏的作物（pixel-town-harvest）：hidden 里的 task id 不画作物与标记，土垄与几何保留；其它作物与果树照画', () => {
    const farm = {
      plots: [plot('r', [crop('a'), crop('b', 'wheat', 'mature', 'done'), crop('c', 'carrot', 'heading', 'review', 'question')], tree('leafy'))],
      garden: [crop('g', 'pumpkin', 'mature', 'done')]
    }
    const hidden = render(farm, { hidden: new Set(['b', 'g']) })
    // 隐藏格只剩草 + 土垄（与没有作物时完全一样）
    expectCell(hidden, 2, FARM_FIRST_PLOT_ROW, [grass(2, FARM_FIRST_PLOT_ROW), 'farm-soil'])
    expectCell(hidden, 0, FARM_GARDEN_ROW, [grass(0, FARM_GARDEN_ROW), 'farm-soil'])
    // 未隐藏的作物与果树照画
    expectCell(hidden, 1, FARM_FIRST_PLOT_ROW, [grass(1, FARM_FIRST_PLOT_ROW), 'farm-soil', 'farm-crop-wheat-seedling'])
    expectCell(hidden, 3, FARM_FIRST_PLOT_ROW, [grass(3, FARM_FIRST_PLOT_ROW), 'farm-soil', 'farm-crop-carrot-heading'])
    expectCell(hidden, 4, FARM_FIRST_PLOT_ROW, [grass(4, FARM_FIRST_PLOT_ROW), 'farm-soil', 'farm-tree-leafy'])
    // 对照：完整渲染里那两格有作物
    const full = render(farm)
    expectCell(full, 2, FARM_FIRST_PLOT_ROW, [grass(2, FARM_FIRST_PLOT_ROW), 'farm-soil', 'farm-crop-wheat-mature'])
    expect(full.data).not.toEqual(hidden.data)
  })

  it('农场化身（pixel-town-harvest）：画在作物之上的所在格，复用小镇化身的母版帧与原调色板——傍晚不被压暗；不传时一笔不画', () => {
    const farm = { plots: [plot('r', [crop('a')])], garden: [] }
    const appearance = avatarAppearance(atlas, 'pixel-avatar')
    const avatar: FarmAvatarDraw = { cell: { x: 1, y: 2 }, facing: 'down', moving: false, appearance }
    const plain = render(farm)
    const drawn = render(farm, { avatar })
    expect(drawn.data).not.toEqual(plain.data)
    expect(render(farm, { avatar: null }).data).toEqual(plain.data)
    // 差异只落在化身帧覆盖的矩形里：帧 32×48，底边对齐格 (1,2) 的底边、水平居中 → x ∈ [8, 40)、y ∈ [0, 48)
    const frame = atlas.characterFrame
    const x0 = 1 * S + ((S - frame.width) / 2 | 0)
    const y0 = 3 * S - frame.height
    const changed: { x: number; y: number; c: string }[] = []
    for (let y = 0; y < drawn.height; y++) {
      for (let x = 0; x < drawn.width; x++) {
        const a = px(drawn, x, y)
        const b = px(plain, x, y)
        if (a !== b) {
          expect(x >= x0 && x < x0 + frame.width && y >= y0 && y < y0 + frame.height, `像素 (${x},${y}) 在化身帧矩形外`).toBe(true)
          changed.push({ x, y, c: a })
        }
      }
    }
    expect(changed.length).toBeGreaterThan(0)
    // 傍晚：场景瓦片预混合压暗，化身像素保持原色（与白天逐像素相同）
    const dusk = { phase: 'dusk', season: 'spring' } as DaylightState
    const duskDrawn = render(farm, { avatar, daylight: dusk })
    for (const { x, y, c } of changed) expect(px(duskDrawn, x, y), `化身像素 (${x},${y})`).toBe(c)
    // 而同一帧里的草地在傍晚确实变了
    expect(px(duskDrawn, 0, 2 * S)).not.toBe(px(plain, 0, 2 * S))
  })
})
