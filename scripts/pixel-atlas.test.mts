import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import {
  DEFINITION_FILES,
  EXPECTED_AMBIENT_FRAMES_PER_SPECIES,
  EXPECTED_AMBIENT_SPECIES,
  EXPECTED_FRAME_COUNT,
  EXPECTED_STATUS_ICON_COUNT,
  EXPECTED_TILE_COUNT,
  FARM_TILE_IDS,
  FRIENDSHIP_TILE_IDS,
  INTERIOR_TILE_IDS,
  MAILBOX_TILE_IDS,
  REQUIRED_TILE_IDS,
  STATUS_STATES,
  TOWN_TILE_IDS,
  buildRamps,
  checkDerivation,
  checkManifestPartIds,
  compareAtlasPixels,
  compile,
  frameSignature,
  lightenOf,
  loadDefinitions,
  main,
  packImages,
  parseHexColor,
  readTokenPath,
  renderIndexed,
  renderRgba,
  resolvePalette,
  resolveTemplate,
  shadeOf,
  slotActive,
  slotOrigin,
  validate,
  writeGenerated,
  type Appearance,
  type FrameSpec,
  type LayoutSlot,
  type PaletteEntry,
  type Rgba,
} from './pixel-atlas.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const tokens = JSON.parse(readFileSync(join(repoRoot, 'testdata', 'design', 'tokens.json'), 'utf8'))
const tempDirs: string[] = []

// 本文件会真跑 sharp 编码与解码，Windows 上整套并行时单条可能贴近默认 5s 上限；统一放宽到 30s。
vi.setConfig({ testTimeout: 30_000 })

function fixtureRepo(mutate?: (root: string) => void): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-anywhere-pixel-atlas-'))
  tempDirs.push(root)
  mkdirSync(join(root, 'assets', 'pixel'), { recursive: true })
  mkdirSync(join(root, 'testdata', 'design'), { recursive: true })
  for (const file of DEFINITION_FILES) {
    cpSync(join(repoRoot, 'assets', 'pixel', file), join(root, 'assets', 'pixel', file))
  }
  cpSync(join(repoRoot, 'testdata', 'design', 'tokens.json'), join(root, 'testdata', 'design', 'tokens.json'))
  mutate?.(root)
  return root
}

function editJson(path: string, mutate: (value: any) => void): void {
  const value = JSON.parse(readFileSync(path, 'utf8'))
  mutate(value)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

async function regenerate(root: string): Promise<void> {
  writeGenerated(root, await compile(root))
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('色值派生', () => {
  it('暗阶与亮阶按文档化的整数公式派生', () => {
    expect(shadeOf('#E53935')).toBe('#a42926')
    expect(lightenOf('#E53935')).toBe('#ec706d')
  })

  it('ramps 全部由 tokens.pixel 派生，默认主色取 botMainColors 的第一项', () => {
    const ramps = buildRamps(tokens)
    expect(Object.keys(ramps.mainColorRamps)).toHaveLength(10)
    expect(ramps.defaultMainColor).toBe('red')
    expect(ramps.mainColorRamps.red).toEqual({ base: '#E53935', shade: '#a42926', light: '#ec706d' })
    expect(ramps.skinRamps).toEqual({
      light: { base: '#f1c9a5', shade: '#b8825a' },
      dark: { base: '#b8825a', shade: '#26262e' },
    })
  })

  it('色值格式非法时抛错', () => {
    expect(() => parseHexColor('c2a878')).toThrow(/#rrggbb/)
  })
})

describe('resolvePalette', () => {
  const defs = loadDefinitions(repoRoot)
  const ramps = buildRamps(tokens)
  const palette = resolvePalette(defs.slots, tokens, ramps)

  it('0 号槽位固定为透明，其余槽位解析自 tokens.pixel 或 ramps', () => {
    // 32 个既有槽位 + grass/roof/roofAlt 三组三阶（追加在末尾，既有槽位的字符与索引不变）。
    expect(palette).toHaveLength(41)
    expect(palette[0]).toMatchObject({ index: 0, name: 'transparent', rgba: [0, 0, 0, 0] })
    expect(palette.find((entry) => entry.name === 'floor.light')?.rgba).toEqual([216, 195, 154, 255])
    expect(palette.find((entry) => entry.name === 'status.paused')?.rgba).toEqual([122, 92, 196, 255])
    expect(palette.find((entry) => entry.name === 'status.offline')?.rgba).toEqual([74, 79, 88, 255])
    expect(palette.find((entry) => entry.name === 'grass.base')?.rgba).toEqual([116, 178, 62, 255])
    expect(palette.find((entry) => entry.name === 'roof.base')?.rgba).toEqual([182, 90, 59, 255])
    expect(palette.find((entry) => entry.name === 'roofAlt.base')?.rgba).toEqual([107, 135, 189, 255])
  })

  it('既有 38 个槽位的字符与索引不变，小镇瓦片的新槽位只追加在末尾', () => {
    const legacyNames = [
      'transparent', 'floor.light', 'floor.base', 'floor.dark', 'wall.light', 'wall.base', 'wall.dark',
      'door.light', 'door.base', 'door.dark', 'corridor.light', 'corridor.base', 'corridor.dark',
      'furniture.light', 'furniture.base', 'furniture.dark', 'outline.ink', 'hair.dark', 'hair.mid', 'hair.light',
      'status.idle', 'status.working', 'status.waiting', 'status.error', 'status.done', 'status.paused', 'status.offline',
      'skin', 'skinShade', 'main', 'mainShade', 'mainLight',
    ]
    // 0-9 加 a-v：10 + 22 = 32 个字符，逐项对应修订前的 32 个槽位。
    const legacyChars = '0123456789abcdefghijklmnopqrstuv'.split('')
    expect(legacyChars).toHaveLength(32)
    expect(palette.slice(0, 32).map((entry) => entry.name)).toEqual(legacyNames)
    expect(palette.slice(0, 32).map((entry) => entry.char)).toEqual(legacyChars)
    expect(palette.slice(0, 32).map((entry) => entry.index)).toEqual(Array.from({ length: 32 }, (_, index) => index))
    // 调色板现为 38 + 3 = 41 槽：mockup-review 的 6 槽在前（字符 w..B），pixel-town-tileset 的 roofAlt 三槽在后（C/D/E）。
    expect(palette.slice(0, 38).map((entry) => entry.index)).toEqual(Array.from({ length: 38 }, (_, index) => index))
    expect(palette.slice(32).map((entry) => entry.name)).toEqual([
      'grass.light', 'grass.base', 'grass.dark', 'roof.light', 'roof.base', 'roof.dark',
      'roofAlt.light', 'roofAlt.base', 'roofAlt.dark',
    ])
    expect(palette.slice(32).map((entry) => entry.char)).toEqual(['w', 'x', 'y', 'z', 'A', 'B', 'C', 'D', 'E'])
  })

  it('保留槽位带 reserved 标记并取 ramps 默认项', () => {
    const main = palette.find((entry) => entry.name === 'main')
    expect(main?.reserved).toBe('main.base')
    expect(main?.rgba).toEqual(parseHexColor(ramps.mainColorRamps[ramps.defaultMainColor].base))
    const skin = palette.find((entry) => entry.name === 'skin')
    expect(skin?.reserved).toBe('skin.base')
    expect(skin?.rgba).toEqual(parseHexColor(ramps.skinRamps.light.base))
  })

  it('产物调色板逐项等于 tokens.pixel 的槽位解析结果（不抽查）', async () => {
    const compiled = await compile(repoRoot)
    const manifestPalette = compiled.manifest.palette as { index: number; name: string; rgba: Rgba }[]
    expect(manifestPalette).toHaveLength(defs.slots.length)
    for (const slot of defs.slots) {
      const entry = manifestPalette.find((item) => item.name === slot.name)
      expect(entry, `槽位 ${slot.name} 未进产物调色板`).toBeDefined()
      if (slot.token !== undefined) {
        expect(entry?.rgba, `槽位 ${slot.name} 的色值与 ${slot.token} 不一致`).toEqual(parseHexColor(String(readTokenPath(tokens, slot.token))))
      }
    }
  })

  it('token 路径取不到色值时抛错', () => {
    const broken = defs.slots.map((slot) => (slot.name === 'floor.light' ? { ...slot, token: 'pixel.scene.floor.nope' } : slot))
    expect(() => resolvePalette(broken, tokens, ramps)).toThrow(/取不到色值/)
  })
})

describe('loadDefinitions', () => {
  it('仓库根定义满足数量与尺寸约定', () => {
    const defs = loadDefinitions(repoRoot)
    expect(defs.tiles).toHaveLength(EXPECTED_TILE_COUNT)
    // 环境生物（pixel-office-ambient-actors）：四个物种各两帧 16x16，帧图像都在图集里，且不使用 status 色与小人的保留槽位
    expect(defs.ambient.map((item) => item.id)).toEqual([...EXPECTED_AMBIENT_SPECIES])
    for (const species of defs.ambient) {
      expect(species.frames).toHaveLength(EXPECTED_AMBIENT_FRAMES_PER_SPECIES)
      expect(species).toMatchObject({ width: 16, height: 16 })
      for (const imageId of species.frames) {
        const image = defs.images.find((item) => item.id === imageId)!
        expect(image.kind).toBe('ambient')
        expect(image.rows.join('')).not.toMatch(/[k-q]/)
      }
    }
    expect(defs.tiles.some((tile) => tile.id === 'town-bench')).toBe(true)
    // 【适配理由】electron-office-pixel-town-bulletin-board：小镇瓦片 40→44 片（末尾追加公告栏空白板与贴纸张左右半 4 片）、总数 51→55；
    // 既有前 40 片顺序不动。此前是定稿 39 片加 electron-office-ambient-actors 的长椅 town-bench。
    // 【适配理由】pixel-town-calendar：小镇瓦片 44→45 片（末尾追加日历牌 town-calendar-board 1 片）、总数 55→56；此前 44 片顺序不动。
    // 【适配理由】pixel-town-farm-map：小镇瓦片 45→46 片（末尾追加农场路牌 town-farm-sign 1 片）、总数 56→97（另在末尾追加农场瓦片 40 片）；此前 45 片顺序不动。
    // 【适配理由】pixel-town-development：小镇瓦片 46→53 片（末尾追加小镇发展 7 片：喷泉 / 点亮路灯 / 花坛 / 金色招牌 / 拱门左右 / 社区告示牌）、总数 97→104；此前 46 片与 40 片农场顺序不动。
    expect(TOWN_TILE_IDS).toHaveLength(53)
    expect([...TOWN_TILE_IDS].every((id) => id.startsWith('town-'))).toBe(true)
    // 【适配理由】pixel-town-daily-news：末尾另有 2 片信箱瓦片 town-mailbox / town-mailbox-flag，id 以 town- 开头但登记在
    // MAILBOX_TILE_IDS（不是小镇地面 / 建筑瓦片），所以按前缀取清单时排除它们；原断言意图（TOWN_TILE_IDS 与库内小镇瓦片一一对应）不变。
    expect(defs.tiles.filter((tile) => tile.id.startsWith('town-') && !(MAILBOX_TILE_IDS as readonly string[]).includes(tile.id)).map((tile) => tile.id)).toEqual([...TOWN_TILE_IDS])
    // 前 19 片是 pixel-town-mockup-review 已评审通过、原样提升为定稿的草稿；接着 21 片是 pixel-town-tileset 按任务清单补齐的与环境生物的长椅；末尾 4 片是公告栏，再是小镇日历牌与农场路牌。
    expect(TOWN_TILE_IDS.slice(0, 19)).toEqual([
      'town-grass', 'town-path', 'town-plaza', 'town-tree', 'town-roof', 'town-wall', 'town-door',
      'town-window-dark', 'town-window-lit', 'town-sign', 'town-alert',
      'town-grass-spring', 'town-grass-summer', 'town-grass-autumn', 'town-grass-winter',
      'town-leaves-spring', 'town-leaves-summer', 'town-leaves-autumn', 'town-leaves-winter',
    ])
    expect(TOWN_TILE_IDS.slice(19)).toEqual([
      'town-grass-weeds-a', 'town-grass-weeds-b', 'town-path-bend', 'town-path-t', 'town-path-cross',
      'town-slab-straight', 'town-slab-bend', 'town-slab-t', 'town-slab-cross', 'town-fence', 'town-tree-b',
      'town-bush', 'town-water', 'town-shore', 'town-lamp', 'town-roof-alt',
      'town-tree-b-spring', 'town-tree-b-summer', 'town-tree-b-autumn', 'town-tree-b-winter',
      'town-bench',
      'town-bulletin-left', 'town-bulletin-right', 'town-bulletin-papers-left', 'town-bulletin-papers-right',
      'town-calendar-board',
      'town-farm-sign',
      'town-fountain', 'town-lamp-lit', 'town-flowerbed', 'town-sign-gold', 'town-arch-left', 'town-arch-right', 'town-project-board',
    ])
    for (const tile of defs.tiles.filter((item) => item.id.startsWith('town-'))) {
      const image = defs.images.find((item) => item.id === tile.image)
      expect(image, tile.id).toMatchObject({ width: 16, height: 16 })
    }
    // 小镇瓦片不得引用保留槽位（肤色与主色按外观替换，画在场景瓦片上会跟着小人变色）。
    for (const tile of defs.tiles.filter((item) => item.id.startsWith('town-'))) {
      const image = defs.images.find((item) => item.id === tile.image)!
      for (const row of image.rows) expect(row, tile.id).not.toMatch(/[rstuv]/)
    }
    // 公告栏 4 片（pixel-town-bulletin-board）与日历牌 1 片（pixel-town-calendar）既不得引用保留槽位 r–v，也不得引用状态槽位 k–q。
    // 只对新增 4 片断言 k–q：既有 town-window-lit / town-lamp / town-alert 早已使用状态色 m / n，属既有问题，另开 tech 措辞修订，本变更不改既有瓦片。
    const bulletinTileIds = ['town-bulletin-left', 'town-bulletin-right', 'town-bulletin-papers-left', 'town-bulletin-papers-right', 'town-calendar-board']
    const forbiddenSlotRefs = (rows: readonly string[]): string[] => [...new Set(rows.join('').match(/[rstuvk-q]/g) ?? [])]
    for (const tileId of bulletinTileIds) {
      const tile = defs.tiles.find((item) => item.id === tileId)!
      const image = defs.images.find((item) => item.id === tile.image)!
      expect(image.rows.every((row) => row.length === 16 && /^[0456dge]+$/.test(row)), tileId).toBe(true) // 透明底，只用墙浅色 / 墙基色 / 墙暗色 / 家具木色 / 轮廓
      expect(forbiddenSlotRefs(image.rows), tileId).toEqual([])
    }
    // 反例：同一检查必须抓到——把 town-bulletin-papers-left 的一行分别改成状态色 m 与保留槽位 r
    const papersLeft = defs.tiles.find((item) => item.id === 'town-bulletin-papers-left')!
    const papersImage = defs.images.find((item) => item.id === papersLeft.image)!
    const paperRow = papersImage.rows.findIndex((row) => row.includes('4'))
    expect(paperRow).toBeGreaterThanOrEqual(0)
    const withSlot = (slot: string): string[] => forbiddenSlotRefs(papersImage.rows.map((row, index) => (index === paperRow ? row.replace('4', slot) : row)))
    expect(withSlot('m')).toEqual(['m'])
    expect(withSlot('r')).toEqual(['r'])
    // 【适配理由】pixel-town-farm-map：农场瓦片 40 片与小镇农场路牌——清单、入库顺序、数量与槽位。
    expect(FARM_TILE_IDS).toHaveLength(40)
    expect([...FARM_TILE_IDS].every((id) => id.startsWith('farm-'))).toBe(true)
    expect(defs.tiles.filter((tile) => tile.id.startsWith('farm-')).map((tile) => tile.id)).toEqual([...FARM_TILE_IDS])
    // 【适配理由】pixel-town-daily-news：定稿共 109→111 片（末尾追加 2 片信箱）= 11 室内 + 53 小镇 + 40 农场 + 5 好感装饰 + 2 信箱；
    // 入库顺序与设计清单一致（室内 → 小镇 → 农场 → 小镇后续追加 → 好感装饰 → 信箱）。
    expect([...INTERIOR_TILE_IDS, ...TOWN_TILE_IDS, ...FARM_TILE_IDS, ...FRIENDSHIP_TILE_IDS, ...MAILBOX_TILE_IDS]).toHaveLength(111)
    expect([...REQUIRED_TILE_IDS]).toHaveLength(111)
    expect(EXPECTED_TILE_COUNT).toBe(111)
    // 入库顺序：既有 56 片（11 室内 + 45 小镇）不动，末尾依次是 40 片农场瓦片、小镇农场路牌、pixel-town-development 的 7 片小镇发展瓦片、
    // pixel-town-friendship 的 5 片好感装饰与 pixel-town-daily-news 的 2 片信箱。
    expect(defs.tiles.slice(0, 56).map((tile) => tile.id)).toEqual([...INTERIOR_TILE_IDS, ...TOWN_TILE_IDS.slice(0, 45)])
    expect(defs.tiles.slice(56, 104).map((tile) => tile.id)).toEqual([...FARM_TILE_IDS, ...TOWN_TILE_IDS.slice(45)])
    expect(defs.tiles.slice(104, 109).map((tile) => tile.id)).toEqual([...FRIENDSHIP_TILE_IDS])
    expect(defs.tiles.slice(109).map((tile) => tile.id)).toEqual([...MAILBOX_TILE_IDS])
    // 【适配理由】pixel-town-development：小镇发展 7 片（喷泉 / 点亮路灯 / 花坛 / 金色招牌 / 拱门左右 / 社区告示牌）——
    // 16×16、全部透明底（含 0 槽）、只用固定槽位：既不引用保留槽位 r–v，也不引用状态槽位 k–q；拱门右半是左半的逐行镜像。
    const developmentTileIds = ['town-fountain', 'town-lamp-lit', 'town-flowerbed', 'town-sign-gold', 'town-arch-left', 'town-arch-right', 'town-project-board']
    const developmentTiles = developmentTileIds.map((tileId) => defs.tiles.find((item) => item.id === tileId)!)
    expect(developmentTiles.every((tile) => tile !== undefined)).toBe(true)
    for (const tile of developmentTiles) {
      const image = defs.images.find((item) => item.id === tile.image)!
      expect(image, tile.id).toMatchObject({ width: 16, height: 16 })
      expect(image.rows.every((row) => row.length === 16), tile.id).toBe(true)
      expect(image.rows.join('').includes('0'), tile.id).toBe(true)
      expect(forbiddenSlotRefs(image.rows), tile.id).toEqual([])
    }
    const archLeft = defs.images.find((item) => item.id === 'tile.town-arch-left')!
    const archRight = defs.images.find((item) => item.id === 'tile.town-arch-right')!
    expect(archRight.rows).toEqual(archLeft.rows.map((row) => [...row].reverse().join('')))
    // 反例：同一检查必须抓到——把 town-fountain 的一行分别改成状态色 m 与保留槽位 r
    const fountain = defs.images.find((item) => item.id === 'tile.town-fountain')!
    const fountainRow = fountain.rows.findIndex((row) => row.includes('7'))
    expect(fountainRow).toBeGreaterThanOrEqual(0)
    const fountainWithSlot = (slot: string): string[] => forbiddenSlotRefs(fountain.rows.map((row, index) => (index === fountainRow ? row.replace('7', slot) : row)))
    expect(fountainWithSlot('m')).toEqual(['m'])
    expect(fountainWithSlot('r')).toEqual(['r'])
    // 【适配理由】pixel-town-friendship：好感装饰 5 片（盆栽 / 相框 / 台灯 / 奖杯 / 地毯）在末尾追加——
    // 16×16、全部透明底（含 0 槽）、只用固定槽位：既不引用保留槽位 r–v，也不引用状态槽位 k–q。
    expect(FRIENDSHIP_TILE_IDS).toEqual(['friend-plant', 'friend-frame', 'friend-lamp', 'friend-trophy', 'friend-rug'])
    for (const tileId of FRIENDSHIP_TILE_IDS) {
      const tile = defs.tiles.find((item) => item.id === tileId)!
      expect(tile, tileId).not.toBeUndefined()
      const image = defs.images.find((item) => item.id === tile.image)!
      expect(image, tileId).toMatchObject({ width: 16, height: 16 })
      expect(image.rows.every((row) => row.length === 16), tileId).toBe(true)
      expect(image.rows.join('').includes('0'), tileId).toBe(true)
      expect(forbiddenSlotRefs(image.rows), tileId).toEqual([])
    }
    // 【适配理由】pixel-town-daily-news：信箱 2 片（普通信箱 / 未读红旗）在末尾追加——16×16、全部透明底（含 0 槽）、
    // 只用固定槽位：既不引用保留槽位 r–v，也不引用状态槽位 k–q；红旗版与普通版只在右上角的旗杆与旗帜不同，箱体逐行相同。
    expect(MAILBOX_TILE_IDS).toEqual(['town-mailbox', 'town-mailbox-flag'])
    for (const tileId of MAILBOX_TILE_IDS) {
      const tile = defs.tiles.find((item) => item.id === tileId)!
      expect(tile, tileId).not.toBeUndefined()
      const image = defs.images.find((item) => item.id === tile.image)!
      expect(image, tileId).toMatchObject({ width: 16, height: 16 })
      expect(image.rows.every((row) => row.length === 16), tileId).toBe(true)
      expect(image.rows.join('').includes('0'), tileId).toBe(true)
      expect(forbiddenSlotRefs(image.rows), tileId).toEqual([])
    }
    const mailboxImage = defs.images.find((item) => item.id === 'tile.town-mailbox')!
    const mailboxFlagImage = defs.images.find((item) => item.id === 'tile.town-mailbox-flag')!
    expect(mailboxImage.rows.slice(5)).toEqual(mailboxFlagImage.rows.slice(5))
    expect(mailboxImage.rows.slice(0, 5)).not.toEqual(mailboxFlagImage.rows.slice(0, 5))
    expect(mailboxFlagImage.rows.join('')).toMatch(/[zA]/)
    expect(mailboxImage.rows.join('')).not.toMatch(/[zA]/)
    // 农场瓦片与农场路牌：16×16，只用固定色槽——既不引用保留槽位 r–v，也不引用状态槽位 k–q。
    const farmTiles = defs.tiles.filter((item) => item.id.startsWith('farm-') || item.id === 'town-farm-sign')
    expect(farmTiles).toHaveLength(41)
    for (const tile of farmTiles) {
      const image = defs.images.find((item) => item.id === tile.image)!
      expect(image, tile.id).toMatchObject({ width: 16, height: 16 })
      expect(image.rows.every((row) => row.length === 16), tile.id).toBe(true)
      expect(forbiddenSlotRefs(image.rows), tile.id).toEqual([])
    }
    // 透明底：除整格铺满的土垄外，农场瓦片与路牌都留有透明像素，不把整格画满。
    for (const tile of farmTiles.filter((item) => item.id !== 'farm-soil')) {
      const image = defs.images.find((item) => item.id === tile.image)!
      expect(image.rows.join('').includes('0'), tile.id).toBe(true)
    }
    // 反例：同一检查必须抓到——把 farm-crop-wheat-mature 的一行分别改成状态色 m 与保留槽位 r
    const wheatMature = defs.tiles.find((item) => item.id === 'farm-crop-wheat-mature')!
    const wheatImage = defs.images.find((item) => item.id === wheatMature.image)!
    const wheatRow = wheatImage.rows.findIndex((row) => row.includes('j'))
    expect(wheatRow).toBeGreaterThanOrEqual(0)
    const wheatWithSlot = (slot: string): string[] => forbiddenSlotRefs(wheatImage.rows.map((row, index) => (index === wheatRow ? row.replace('j', slot) : row)))
    expect(wheatWithSlot('m')).toEqual(['m'])
    expect(wheatWithSlot('r')).toEqual(['r'])
    // 土路弯/丁字/十字路面占满整格：四边都是路面，才能与整格的 town-path 无缝相接。
    for (const tile of defs.tiles.filter((item) => /^town-path-(bend|t|cross)$/.test(item.id))) {
      const image = defs.images.find((item) => item.id === tile.image)!
      expect(image.rows[0], tile.id).not.toMatch(/[xwyz]/)
      expect(image.rows[15], tile.id).not.toMatch(/[xwyz]/)
      for (const row of image.rows) expect(`${row[0]}${row[15]}`, tile.id).not.toMatch(/[xwyz]/)
    }
    expect(defs.statusIcons).toHaveLength(EXPECTED_STATUS_ICON_COUNT)
    expect(defs.character.frames).toHaveLength(EXPECTED_FRAME_COUNT)
    expect(defs.definitionVersion).toMatch(/^sha256:[0-9a-f]{64}$/)
    const tile = defs.images.find((image) => image.id === 'tile.floor')
    expect(tile).toMatchObject({ width: 16, height: 16 })
    const head = defs.images.find((image) => image.id === 'part.head.down')
    expect(head).toMatchObject({ width: 14, height: 14 })
  })

  it('点阵行长度与声明不符时报出具体条目', () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'tiles.json'), (value) => {
        value.tiles[0].rows[3] = '333333333333333'
      })
    })
    expect(() => loadDefinitions(root)).toThrow(/tile\.floor 第 3 行长度是 15/)
  })

  it('点阵出现调色板之外的索引字符时报出具体条目', () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'tiles.json'), (value) => {
        value.tiles[0].rows[0] = '111111111111111Z'
      })
    })
    expect(() => loadDefinitions(root)).toThrow(/调色板之外的索引字符 Z/)
  })

  // 实现评审 B2（electron-office-ambient-actors）：猫、鸟母版帧曾误用小人的保留槽位 r（skin.base），既有断言只查 status 色 k–q。
  it('ambient 图像引用保留槽位（palette 的 reserved）或 status 槽位时报违例：换成肤色 r 或 status 色 k 都被抓到，仓库根的帧不引用 r–v', () => {
    const withSkin = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'ambient.json'), (value) => {
        value.species[0].frames[0].rows[5] = value.species[0].frames[0].rows[5].replace('i', 'r')
      })
    })
    expect(() => loadDefinitions(withSkin)).toThrow(/ambient\.cat\.0 是环境生物母版帧，不得引用保留槽位或 status 槽位 r/)
    const withStatus = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'ambient.json'), (value) => {
        value.species[0].frames[0].rows[5] = value.species[0].frames[0].rows[5].replace('i', 'k')
      })
    })
    expect(() => loadDefinitions(withStatus)).toThrow(/ambient\.cat\.0 是环境生物母版帧，不得引用保留槽位或 status 槽位 k/)
    const defs = loadDefinitions(repoRoot)
    for (const image of defs.images.filter((item) => item.kind === 'ambient')) {
      for (const row of image.rows) expect(row, image.id).not.toMatch(/[k-v]/)
    }
  })
})

describe('packImages', () => {
  it('装箱结果完全确定且不越出画布宽度', () => {
    const defs = loadDefinitions(repoRoot)
    const first = packImages(defs.images, 128)
    const second = packImages(defs.images, 128)
    expect(second).toEqual(first)
    expect(first.placements).toHaveLength(defs.images.length)
    for (const placement of first.placements) {
      expect(placement.x + placement.width).toBeLessThanOrEqual(128)
      expect(placement.y + placement.height).toBeLessThanOrEqual(first.height)
    }
  })

  it('渲染出的索引位图与调色板解析出的 RGBA 逐像素对应', () => {
    const defs = loadDefinitions(repoRoot)
    const ramps = buildRamps(tokens)
    const palette = resolvePalette(defs.slots, tokens, ramps)
    const charToIndex = new Map(palette.map((entry) => [entry.char, entry.index]))
    const { placements, height } = packImages(defs.images, 128)
    const indexed = renderIndexed(defs.images, placements, 128, height, charToIndex)
    const rgba = renderRgba(indexed, palette)
    expect(indexed).toHaveLength(128 * height)
    expect(rgba).toHaveLength(128 * height * 4)
    expect([...indexed].every((index) => index < palette.length)).toBe(true)
  })
})

describe('姿态解析', () => {
  const appearance: Appearance = { dir: 'down', hair: 'b', body: 'wide', outfit: 'vest', prop: 'book' }

  it('resolveTemplate 替换全部占位', () => {
    expect(resolveTemplate('hair.{dir}.{hair}', appearance)).toBe('hair.down.b')
    expect(resolveTemplate('torso.{dir}.{body}', appearance)).toBe('torso.down.wide')
    expect(resolveTemplate('prop.{prop}', appearance)).toBe('prop.book')
    expect(resolveTemplate('prop.{prop}', { ...appearance, prop: null })).toBe('prop.')
  })

  it('slotActive 按 requires 决定槽位是否参与叠层', () => {
    const vest: LayoutSlot = { slot: 'vest', part: 'vest.{dir}', dx: 10, dy: 18, requires: { outfit: 'vest' } }
    const prop: LayoutSlot = { slot: 'prop', part: 'prop.{prop}', dx: 20, dy: 24, requires: { prop: true } }
    expect(slotActive(vest, appearance, false)).toBe(true)
    expect(slotActive(vest, { ...appearance, outfit: 'hat' }, false)).toBe(false)
    expect(slotActive(prop, appearance, true)).toBe(true)
    expect(slotActive(prop, appearance, false)).toBe(false)
    expect(slotActive(prop, { ...appearance, prop: null }, true)).toBe(false)
  })

  it('slotOrigin 在 flip 时镜像 dx 并把 delta.dx 取反', () => {
    const slot: LayoutSlot = { slot: 'legFront', part: 'leg.{dir}', dx: 12, dy: 30 }
    const plain: FrameSpec = { id: 'walk-left-0', anim: 'walk', dir: 'left', index: 0, layout: 'left', flip: false, showProp: false, bob: 0, deltas: { legFront: { dx: -2 } } }
    const flipped: FrameSpec = { ...plain, id: 'walk-right-0', dir: 'right', flip: true }
    expect(slotOrigin(slot, 5, plain)).toEqual({ x: 10, y: 30 })
    expect(slotOrigin(slot, 5, flipped)).toEqual({ x: 17, y: 30 })
    const bobbed: FrameSpec = { ...plain, bob: -1, deltas: { legFront: { dy: -2 } } }
    expect(slotOrigin(slot, 5, bobbed)).toEqual({ x: 12, y: 27 })
  })
})

describe('checkDerivation', () => {
  const variants = { hair: ['a', 'b', 'c'], skin: ['light', 'dark'], body: ['narrow', 'wide'], outfit: ['default', 'vest', 'hat', 'main'], prop: ['keyboard', 'clipboard', 'wrench', 'book'] }
  const anims = new Set(['walk', 'idle', 'work', 'raise', 'error', 'done'])
  const good = (): Record<string, unknown> =>
    JSON.parse(
      JSON.stringify({
        hash: { algorithm: 'fnv1a32', encoding: 'utf8', offsetUnit: 'bit', reduce: 'index = (hash >>> offset) & ((1 << bits) - 1); variant = variants[index % variants.length]' },
        dimensions: {
          hair: { offset: 0, bits: 8, reduce: 'modulo', variants: ['a', 'b', 'c'] },
          skin: { offset: 8, bits: 4, reduce: 'modulo', variants: ['light', 'dark'] },
          body: { offset: 12, bits: 4, reduce: 'modulo', variants: ['narrow', 'wide'] },
        },
        outfit: { from: 'role', match: 'keyword-contains', rules: [{ keywords: ['财务'], variant: 'vest' }], fallback: 'default' },
        prop: { from: 'capabilities', match: 'keyword-contains', rules: [{ keywords: ['code'], variant: 'keyboard' }], fallback: null },
        stateAnims: { idle: 'idle', working: 'work', waiting: 'raise', paused: 'idle', error: 'error', offline: 'idle', done: 'done' },
        mainBot: { from: 'state.mainBotIds', match: 'id-equals', outfit: 'main', prop: 'book' },
        avatar: { seedFrom: 'local.avatarSeed', outfit: 'main', prop: null },
      }),
    )

  it('完整清单无违例', () => {
    expect(checkDerivation(good(), variants, anims)).toEqual([])
  })

  it('缺位段归约规则时报违例（三端只能各自猜）', () => {
    const value = good()
    delete (value.dimensions as Record<string, Record<string, unknown>>).hair.reduce
    expect(checkDerivation(value, variants, anims)).toEqual([expect.stringContaining('hair.reduce 必须是 modulo')])
  })

  it('位段重叠或超出 32 位时报违例', () => {
    const overlap = good()
    ;(overlap.dimensions as Record<string, Record<string, unknown>>).skin.offset = 4
    expect(checkDerivation(overlap, variants, anims)).toEqual([expect.stringContaining('位段重叠')])
    const overflow = good()
    ;(overflow.dimensions as Record<string, unknown>).body = { offset: 30, bits: 8, reduce: 'modulo', variants: ['narrow', 'wide'] }
    expect(checkDerivation(overflow, variants, anims)).toEqual([expect.stringContaining('超出 32 位哈希')])
  })

  it('状态到动作映射缺状态或指向不存在的动作时报违例', () => {
    const missing = good()
    delete (missing.stateAnims as Record<string, unknown>).paused
    expect(checkDerivation(missing, variants, anims)).toEqual([expect.stringContaining('缺状态 paused')])
    const dangling = good()
    ;(dangling.stateAnims as Record<string, unknown>).offline = 'nope'
    expect(checkDerivation(dangling, variants, anims)).toEqual([expect.stringContaining('指向不存在的动作 nope')])
  })

  it('主 Bot 专属造型缺失或取未知服装时报违例', () => {
    const missing = good()
    delete missing.mainBot
    expect(checkDerivation(missing, variants, anims)).toEqual([expect.stringContaining('derivation.mainBot 缺失')])
    const unknown = good()
    ;(unknown.mainBot as Record<string, unknown>).outfit = 'cape'
    expect(checkDerivation(unknown, variants, anims)).toEqual([expect.stringContaining('mainBot.outfit 必须是 variants.outfit 里的取值')])
  })

  // 玩家化身的固定专属造型（pixel-office-player-avatar）：字段随清单入库，校验有牙。
  it('avatar 专属造型缺失、种子来源不是本机种子或服装未登记时报违例；仓库根清单登记 local.avatarSeed + main + null 且无违例', () => {
    const missing = good()
    delete missing.avatar
    expect(checkDerivation(missing, variants, anims)).toEqual([expect.stringContaining('derivation.avatar 缺失')])
    const foreignSeed = good()
    ;(foreignSeed.avatar as Record<string, unknown>).seedFrom = 'state.mainBotIds'
    expect(checkDerivation(foreignSeed, variants, anims)).toEqual([expect.stringContaining('avatar.seedFrom 必须是 local.avatarSeed')])
    const unknownOutfit = good()
    ;(unknownOutfit.avatar as Record<string, unknown>).outfit = 'cape'
    expect(checkDerivation(unknownOutfit, variants, anims)).toEqual([expect.stringContaining('avatar.outfit 必须是 variants.outfit 里的取值')])
    const unknownProp = good()
    ;(unknownProp.avatar as Record<string, unknown>).prop = 'sword'
    expect(checkDerivation(unknownProp, variants, anims)).toEqual([expect.stringContaining('avatar.prop 必须是 variants.prop 里的取值或 null')])
    const defs = loadDefinitions(repoRoot)
    expect(defs.character.derivation.avatar).toEqual({ seedFrom: 'local.avatarSeed', outfit: 'main', prop: null })
    expect(checkDerivation(defs.character.derivation as unknown as Record<string, unknown>, variants, anims)).toEqual([])
  })

  it('角色规则指向未知变体时报违例', () => {
    const value = good()
    ;((value.outfit as { rules: Record<string, unknown>[] }).rules)[0].variant = 'cape'
    expect(checkDerivation(value, variants, anims)).toEqual([expect.stringContaining('variant cape 不在 variants.outfit 内')])
  })
})

describe('frameSignature', () => {
  const base: FrameSpec = { id: 'walk-down-0', anim: 'walk', dir: 'down', index: 0, layout: 'down', flip: false, showProp: false, bob: 0, deltas: { legFront: { dy: -2 } } }

  it('布局、镜像、道具、起伏与位移任一变化都会改变签名', () => {
    const signature = frameSignature(base)
    expect(frameSignature({ ...base, id: 'other' })).toBe(signature)
    expect(frameSignature({ ...base, layout: 'up' })).not.toBe(signature)
    expect(frameSignature({ ...base, flip: true })).not.toBe(signature)
    expect(frameSignature({ ...base, showProp: true })).not.toBe(signature)
    expect(frameSignature({ ...base, bob: -1 })).not.toBe(signature)
    expect(frameSignature({ ...base, deltas: {} })).not.toBe(signature)
  })

  it('仓库根 26 帧签名两两不同', () => {
    // 【适配理由：electron-office-actor-interaction 新增 raise-up/left/right 各 2 帧共 6 帧（姿态帧 26 → 32）；
    //   标题里的「26 帧」是历史文案，本条锁定「全部姿态帧的签名两两不同且数量等于登记值」的意图不变】
    const defs = loadDefinitions(repoRoot)
    const signatures = new Set(defs.character.frames.map((frame) => frameSignature(frame)))
    expect(signatures.size).toBe(EXPECTED_FRAME_COUNT)
  })
})

describe('compareAtlasPixels', () => {
  const palette: { index: number; rgba: Rgba }[] = [
    { index: 0, rgba: [0, 0, 0, 0] },
    { index: 1, rgba: [216, 195, 154, 255] },
  ]

  function decoded(pixels: number[][]): Buffer {
    return Buffer.from(pixels.flat())
  }

  it('索引与调色板一致时无违例', () => {
    const indexed = Uint8Array.from([0, 1])
    const buffer = decoded([
      [0, 0, 0, 0],
      [216, 195, 154, 255],
    ])
    expect(compareAtlasPixels(indexed, buffer, palette)).toEqual([])
  })

  it('alpha 非二值报违例', () => {
    const indexed = Uint8Array.from([1])
    const buffer = decoded([[216, 195, 154, 128]])
    expect(compareAtlasPixels(indexed, buffer, palette)[0]).toMatch(/alpha 是 128/)
  })

  it('索引越出调色板报违例', () => {
    const indexed = Uint8Array.from([9])
    const buffer = decoded([[0, 0, 0, 0]])
    expect(compareAtlasPixels(indexed, buffer, palette)[0]).toMatch(/索引 9 越出调色板/)
  })

  it('PNG 像素与索引解析出的调色板色不一致报违例', () => {
    const indexed = Uint8Array.from([1])
    const buffer = decoded([[1, 2, 3, 255]])
    const violations = compareAtlasPixels(indexed, buffer, palette)
    expect(violations.some((item) => item.includes('不一致'))).toBe(true)
    expect(violations.some((item) => item.includes('不属于调色板'))).toBe(true)
  })
})

describe('validate', () => {
  it('仓库根入库产物通过全部断言', async () => {
    expect(await validate(repoRoot)).toEqual([])
  })

  it('缺入库产物时报违例', async () => {
    const root = fixtureRepo()
    const violations = await validate(root)
    expect(violations).toHaveLength(3)
    expect(violations.every((item) => item.includes('缺少入库产物'))).toBe(true)
  })

  it('定义出现色值字面量时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'palette.json'), (value) => {
        value.notes = `${value.notes} 反例：#ff0000`
      })
    })
    await regenerate(root)
    expect(await validate(root)).toEqual([expect.stringContaining('出现色值字面量')])
  })

  it('入库产物无法由定义复现时报违例', async () => {
    const root = fixtureRepo()
    await regenerate(root)
    const path = join(root, 'assets', 'pixel', 'generated', 'atlas.bin')
    const bin = readFileSync(path)
    bin[0] = bin[0] === 0 ? 1 : 0
    writeFileSync(path, bin)
    expect(await validate(root)).toEqual([expect.stringContaining('atlas.bin 与由定义重新编译的结果不一致')])
  })

  it('PNG 像素与定义不符时报违例（门禁比解码后的像素，不比文件字节）', async () => {
    const root = fixtureRepo()
    await regenerate(root)
    const pngPath = join(root, 'assets', 'pixel', 'generated', 'atlas.png')
    const { data, info } = await sharp(pngPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    data[200 * 4] = data[200 * 4] === 0 ? 255 : 0
    await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toFile(pngPath)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('atlas.png 解码后的像素与由定义重新编译的结果不一致'))).toBe(true)
    expect(violations.some((item) => item.includes('校验和'))).toBe(true)
  })

  it('帧清单登记的校验和与实际文件不符时报违例', async () => {
    const root = fixtureRepo()
    await regenerate(root)
    const path = join(root, 'assets', 'pixel', 'generated', 'frames.json')
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    manifest.checksums['atlas.bin'] = `sha256:${'0'.repeat(64)}`
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('frames.json 与由定义重新编译的结果不一致') || item.includes('校验和'))).toBe(true)
  })

  it('姿态帧数缺失时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'character.json'), (value) => {
        // 删一个行走帧：动作集不变，只触发帧数违例。
        value.frames = (value.frames as FrameSpec[]).filter((frame) => frame.id !== 'walk-right-3')
      })
    })
    await regenerate(root)
    expect(await validate(root)).toEqual([expect.stringContaining(`姿态帧数是 ${EXPECTED_FRAME_COUNT - 1}`)])
  })

  it('同一动作的两帧渲染完全相同时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'character.json'), (value) => {
        const frames = value.frames as FrameSpec[]
        const first = frames.find((frame) => frame.id === 'walk-down-0')!
        const target = frames.find((frame) => frame.id === 'walk-down-1')!
        target.bob = first.bob
        target.deltas = JSON.parse(JSON.stringify(first.deltas))
      })
    })
    await regenerate(root)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('姿态帧渲染完全相同') && item.includes('walk-down-0') && item.includes('walk-down-1'))).toBe(true)
  })

  it('两个状态图标共用颜色槽位时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'icons.json'), (value) => {
        value.statusIcons[1].colorSlot = value.statusIcons[0].colorSlot
      })
    })
    await regenerate(root)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('共用颜色槽位'))).toBe(true)
  })

  it('两个状态图标点阵完全相同时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'icons.json'), (value) => {
        value.statusIcons[1].rows = [...value.statusIcons[0].rows]
      })
    })
    await regenerate(root)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('点阵完全相同'))).toBe(true)
  })

  it('状态图标缺可读名称时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'icons.json'), (value) => {
        value.statusIcons[0].name = value.statusIcons[0].id
      })
    })
    await regenerate(root)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('缺少可读名称'))).toBe(true)
  })

  it('缺设计要求的瓦片或出现未要求的瓦片时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'tiles.json'), (value) => {
        value.tiles = value.tiles.filter((tile: { id: string }) => tile.id !== 'plant')
        value.tiles.push({ ...value.tiles[0], id: 'rug', name: '地毯' })
      })
    })
    await regenerate(root)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('缺少设计要求的瓦片 plant'))).toBe(true)
    expect(violations.some((item) => item.includes('出现设计未要求的瓦片 rug'))).toBe(true)
  })

  it('图像缺锚点或清单丢弃锚点时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'character.json'), (value) => {
        delete value.parts[0].anchor
      })
    })
    await regenerate(root)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('缺少 anchor'))).toBe(true)
  })

  it('ramps 无法由 tokens.pixel 重算时报违例', async () => {
    const root = fixtureRepo()
    await regenerate(root)
    const path = join(root, 'assets', 'pixel', 'generated', 'frames.json')
    const manifest = JSON.parse(readFileSync(path, 'utf8'))
    manifest.ramps.mainColorRamps.red.shade = '#000000'
    writeFileSync(path, `${JSON.stringify(manifest, null, 2)}\n`)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('mainColorRamps 与由 tokens.pixel 按公式重算的结果不一致') || item.includes('frames.json 与由定义重新编译的结果不一致'))).toBe(true)
  })

  it('槽位解析到不存在的部件时报违例', async () => {
    const root = fixtureRepo((dir) => {
      editJson(join(dir, 'assets', 'pixel', 'character.json'), (value) => {
        value.parts = value.parts.filter((part: { id: string }) => part.id !== 'hair.down.b')
      })
    })
    await regenerate(root)
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('part.hair.down.b'))).toBe(true)
  })
})

describe('清单部件 id 自洽性', () => {
  const manifestPath = join(repoRoot, 'assets', 'pixel', 'generated', 'frames.json')

  it('入库清单的槽位 part 全部命中 images', () => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    expect(checkManifestPartIds(manifest)).toEqual([])
  })

  it('槽位 part 退回相对写法时报违例', () => {
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    for (const slots of Object.values(manifest.character.layouts) as { part: string }[][]) {
      for (const slot of slots) slot.part = slot.part.replace(/^part\./, '')
    }
    const violations = checkManifestPartIds(manifest)
    expect(violations.length).toBeGreaterThan(0)
    expect(violations.some((item) => item.includes('部件 id leg.down'))).toBe(true)
  })

  it('清单缺少 character 或 images 时报违例', () => {
    expect(checkManifestPartIds({})).toEqual(['frames.json 缺少 character 或 images'])
    expect(checkManifestPartIds({ character: {}, images: {} })).toEqual(['frames.json 缺少 character.layouts 或 character.variants'])
  })
})

describe('main', () => {
  it('仓库根校验返回 0', async () => {
    expect(await main(repoRoot, false)).toBe(0)
  })

  it('--write 写出的产物随后通过校验', async () => {
    const root = fixtureRepo()
    expect(await main(root, true)).toBe(0)
    expect(await validate(root)).toEqual([])
  })

  it('产物与定义不一致时以非零退出', async () => {
    const root = fixtureRepo()
    await regenerate(root)
    writeFileSync(join(root, 'assets', 'pixel', 'generated', 'frames.json'), '{}\n')
    expect(await main(root, false)).toBe(1)
  })
})
