import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import {
  BITMAP_FILE,
  FRAMES_FILE,
  PROTOTYPE_DIR,
  SAMPLE_FILES,
  SAMPLE_SCHEMA,
  TOKENS_FILE,
  VIOLATION_DISPLAY_LIMIT,
  allowedColorKeys,
  blit,
  characterColors,
  checkDerivation,
  checkManifestImages,
  checkSample,
  composeSample,
  fnv1a32,
  loadBitmap,
  loadManifest,
  loadTokens,
  main,
  outputFileName,
  readSampleFile,
  renderSample,
  resolveAppearance,
  resolveDimensions,
  upscaleRgba,
  validate,
  type Manifest,
  type ManifestImage,
  type PrototypeSample,
} from './pixel-prototype.mts'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const tempDirs: string[] = []

// pixel-town-mockup-review 起样例有 10 份、输出图 20 张：一次 validate 要重新合成并解码全部图，
// 整套并行或机器负载高时会贴近默认 5s 上限；与 pixel-atlas.test.mts 同口径统一放宽到 60s。
vi.setConfig({ testTimeout: 60_000 })

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function fixtureRepo(mutate?: (root: string) => void): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-anywhere-pixel-prototype-'))
  tempDirs.push(root)
  mkdirSync(join(root, 'testdata', 'pixel-office'), { recursive: true })
  cpSync(join(repoRoot, PROTOTYPE_DIR), join(root, PROTOTYPE_DIR), { recursive: true })
  mkdirSync(join(root, 'assets', 'pixel', 'generated'), { recursive: true })
  cpSync(join(repoRoot, FRAMES_FILE), join(root, FRAMES_FILE))
  cpSync(join(repoRoot, BITMAP_FILE), join(root, BITMAP_FILE))
  mkdirSync(join(root, 'testdata', 'design'), { recursive: true })
  cpSync(join(repoRoot, TOKENS_FILE), join(root, TOKENS_FILE))
  mutate?.(root)
  return root
}

function editSample(root: string, file: string, mutate: (value: PrototypeSample) => void): void {
  const path = join(root, PROTOTYPE_DIR, file)
  const value = JSON.parse(readFileSync(path, 'utf8')) as PrototypeSample
  mutate(value)
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

function loadSample(file: string): PrototypeSample {
  return JSON.parse(readFileSync(join(repoRoot, PROTOTYPE_DIR, file), 'utf8')) as PrototypeSample
}

async function repaintFirstPixel(root: string, file: string, rgba: [number, number, number, number]): Promise<void> {
  const path = join(root, PROTOTYPE_DIR, file)
  const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  data[0] = rgba[0]
  data[1] = rgba[1]
  data[2] = rgba[2]
  data[3] = rgba[3]
  await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } }).png().toFile(path)
}

describe('仓库根', () => {
  it('入库样例与原型图通过校验', async () => {
    expect(await validate(repoRoot)).toEqual([])
  })

  it('main 校验返回 0', async () => {
    expect(await main(repoRoot, false)).toBe(0)
  })

  it('脚本不读场景规格的布局规则', () => {
    const source = readFileSync(join(repoRoot, 'scripts', 'pixel-prototype.mts'), 'utf8')
    expect(source.includes('scene-spec')).toBe(false)
  })

  it('全部样例的 schema 与输出文件名约定成立', () => {
    for (const file of SAMPLE_FILES) {
      const sample = loadSample(file)
      expect(sample.schema).toBe(SAMPLE_SCHEMA)
      for (const variant of sample.theme.variants) {
        expect(outputFileName(sample, variant)).toBe(`${sample.id}-${variant}.png`)
        expect(existsSync(join(repoRoot, PROTOTYPE_DIR, outputFileName(sample, variant)))).toBe(true)
      }
    }
  })
})

/** pixel-town-mockup-review 的小镇效果图样例：8 份 × dark/light = 16 张，只供需求方评审。 */
const TOWN_SAMPLE_FILES = [
  'town-day-sample.json',
  'town-dusk-sample.json',
  'town-night-sample.json',
  'town-seasons-sample.json',
  'building-dialog-open-sample.json',
  'building-dialog-closed-sample.json',
  'building-narrow-1024-sample.json',
  'concept-later-sample.json',
] as const

function cell(col: number, row: number): { x: number; y: number; width: number; height: number } {
  return { x: col * 16, y: row * 16, width: 16, height: 16 }
}

function covers(sample: PrototypeSample, rect: { x: number; y: number; width: number; height: number }): boolean {
  return sample.blocks.some((block) => {
    const width = Math.min(block.x + block.width, rect.x + rect.width) - Math.max(block.x, rect.x)
    const height = Math.min(block.y + block.height, rect.y + rect.height) - Math.max(block.y, rect.y)
    return width > 0 && height > 0
  })
}

type TileDefinition = { id: string; rows: string[] }

type SeasonEdge = { grassMain: string; grassReference: boolean; leavesDefinition: string; leavesAtlas: string }

/** 字符地图里出现最多的字符（并列时取码点序在前的），即瓦片的底色/主色。 */
function dominantChar(map: string): string {
  const counts = new Map<string, number>()
  for (const ch of map) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]![0]
}

function cornerChars(rows: string[]): string[] {
  const first = rows[0]!
  const last = rows[rows.length - 1]!
  return [first[0]!, first[first.length - 1]!, last[0]!, last[last.length - 1]!]
}

function tileImage(manifest: Manifest, id: string): ManifestImage {
  const tile = manifest.tiles.find((entry) => entry.id === id)
  const image = tile === undefined ? undefined : manifest.images[tile.image]
  if (image === undefined) throw new Error(`帧清单里没有瓦片 ${id}`)
  return image
}

/** 图集里一张瓦片图像的四角与底色，以调色板索引表示。 */
function atlasEdgeIndices(bitmap: Uint8Array, canvasWidth: number, image: ManifestImage): { corners: number[]; ground: number } {
  const at = (x: number, y: number): number => bitmap[(image.y + y) * canvasWidth + (image.x + x)]!
  const right = image.width - 1
  const bottom = image.height - 1
  const corners = [[0, 0], [right, 0], [0, bottom], [right, bottom]].map(([x, y]) => at(x!, y!))
  const counts = new Map<number, number>()
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) counts.set(at(x, y), (counts.get(at(x, y)) ?? 0) + 1)
  }
  const ground = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]![0]
  return { corners, ground }
}

/**
 * seasonLeavesEdgeMatchesGrass：某一季树冠瓦片的底色与四角必须等于同季草地瓦片的主色与四角，
 * 否则树周围会露出一圈与草地不同色的方框。分两层核对，任何一层不符都红：
 * - 定义层：assets/pixel/tiles.json 的字符地图，底色取出现最多的字符；
 * - 图集层：生成产物 frames.json + atlas.bin 里的调色板索引，改了定义却没重新 --write 同样会红。
 * 草地自身的主色、四角在定义与图集里必须一致，否则参照不成立（grassReference）。
 */
function seasonLeavesEdgeMatchesGrass(season: string, manifest: Manifest, bitmap: Uint8Array): SeasonEdge {
  const definitions = JSON.parse(readFileSync(join(repoRoot, 'assets', 'pixel', 'tiles.json'), 'utf8')) as { tiles: TileDefinition[] }
  const grass = definitions.tiles.find((tile) => tile.id === `town-grass-${season}`)?.rows
  const leaves = definitions.tiles.find((tile) => tile.id === `town-leaves-${season}`)?.rows
  if (grass === undefined || leaves === undefined) throw new Error(`tiles.json 缺少 ${season} 的草地或树冠瓦片`)
  const paletteChar = (index: number): string => manifest.palette.find((entry) => entry.index === index)?.char ?? `?${index}`
  const grassAtlas = atlasEdgeIndices(bitmap, manifest.canvas.width, tileImage(manifest, `town-grass-${season}`))
  const leavesAtlas = atlasEdgeIndices(bitmap, manifest.canvas.width, tileImage(manifest, `town-leaves-${season}`))
  const grassMain = dominantChar(grass.join(''))
  // 四角不全等于底色时返回一段描述，保证不会碰巧等于草地主色。
  const edge = (main: string, corners: string[]): string => (corners.every((ch) => ch === main) ? main : `底色 ${main} 四角 ${corners.join('')}`)
  return {
    grassMain,
    grassReference:
      cornerChars(grass).every((ch) => ch === grassMain) && grassAtlas.corners.every((index) => paletteChar(index) === grassMain) && paletteChar(grassAtlas.ground) === grassMain,
    leavesDefinition: edge(dominantChar(leaves.join('')), cornerChars(leaves)),
    leavesAtlas: edge(paletteChar(leavesAtlas.ground), leavesAtlas.corners.map(paletteChar)),
  }
}

describe('小镇效果图样例（pixel-town-mockup-review）', () => {
  const manifest = loadManifest(repoRoot)
  const bitmap = loadBitmap(repoRoot)
  const tokens = loadTokens(repoRoot)

  it('SAMPLE_FILES 登记了 8 份新样例，每份 dark/light 两个变体、非空 unoccludableTiles、两张输出图都已入库', () => {
    for (const file of TOWN_SAMPLE_FILES) expect(SAMPLE_FILES).toContain(file)
    expect(SAMPLE_FILES).toHaveLength(10)
    for (const file of TOWN_SAMPLE_FILES) {
      const sample = loadSample(file)
      expect(sample.theme.variants, file).toEqual(['dark', 'light'])
      expect(sample.unoccludableTiles.length, file).toBeGreaterThan(0)
      for (const variant of sample.theme.variants) {
        expect(existsSync(join(repoRoot, PROTOTYPE_DIR, `${sample.id}-${variant}.png`)), `${sample.id}-${variant}.png`).toBe(true)
      }
      expect(checkSample(sample, manifest, tokens, file), file).toEqual([])
    }
  })

  it('三档昼夜共用同一套瓦片坐标，只靠底色、亮窗与村民状态示意', () => {
    const day = loadSample('town-day-sample.json')
    const dusk = loadSample('town-dusk-sample.json')
    const night = loadSample('town-night-sample.json')
    // 亮窗用 L、暗窗用 X：坐标相同，只有窗户的亮暗字符不同。
    const normalize = (sample: PrototypeSample): string[] => sample.rows.map((row) => row.replaceAll('L', 'X'))
    expect(normalize(dusk)).toEqual(day.rows)
    expect(normalize(night)).toEqual(day.rows)
    expect(dusk.canvas).toEqual(day.canvas)
    expect(night.canvas).toEqual(day.canvas)
    expect([day.background, dusk.background, night.background]).toEqual(['wall.light', 'wall.dark', 'outline.ink'])
    // 三张图里至少各有一格亮窗（黄昏与夜晚更多），夜里在外的村民最少。
    const litWindows = (sample: PrototypeSample): number => sample.rows.join('').split('L').length - 1
    expect(litWindows(day)).toBe(0)
    expect(litWindows(dusk)).toBe(2)
    expect(litWindows(night)).toBe(3)
    expect(night.characters.length).toBeLessThan(dusk.characters.length)
    expect(dusk.characters.length).toBeLessThan(day.characters.length)
    // 「!」标记只出现一次，且在分组 B 北侧建筑的屋顶上一格。
    const alertRows = day.rows.map((row, index) => (row.includes('!') ? index : -1)).filter((index) => index >= 0)
    expect(alertRows).toHaveLength(1)
    expect(day.rows[alertRows[0]! + 1]!.includes('RRRR')).toBe(true)
  })

  it('四季样例四格坐标相同，每格用自己的草地与树冠季节变体，建筑格始终映射到建筑瓦片', () => {
    const sample = loadSample('town-seasons-sample.json')
    const tileOf = (col: number, row: number): string => sample.legend[sample.rows[row]![col]!] ?? ''
    const legendTiles = Object.values(sample.legend)
    // 四季草地与树冠 8 片变体齐全。
    for (const season of ['spring', 'summer', 'autumn', 'winter']) {
      expect(legendTiles, season).toContain(`town-grass-${season}`)
      expect(legendTiles, season).toContain(`town-leaves-${season}`)
    }
    for (const season of ['spring', 'summer', 'autumn', 'winter']) {
      const grassChar = Object.entries(sample.legend).find(([, tile]) => tile === `town-grass-${season}`)?.[0]
      const leavesChar = Object.entries(sample.legend).find(([, tile]) => tile === `town-leaves-${season}`)?.[0]
      expect(grassChar, season).toBeDefined()
      expect(leavesChar, season).toBeDefined()
      expect(sample.rows.join('').includes(grassChar!), `${season} 草地`).toBe(true)
      expect(sample.rows.join('').includes(leavesChar!), `${season} 树冠`).toBe(true)
    }
    // 四格各 23 列 × 12 行，格间留 2 列 / 2 行空隙。
    expect(sample.canvas).toEqual({ width: 48 * 16, height: 28 * 16 })
    expect(sample.rows[12]).toBe(' '.repeat(48))
    expect(sample.rows[13]).toBe(' '.repeat(48))
    // 建筑瓦片不随季节变：四格里的屋顶、外墙、招牌、暗窗、门都映射到同一个建筑瓦片。
    const seasonalTiles = new Set(legendTiles.filter((tile) => tile.startsWith('town-grass-') || tile.startsWith('town-leaves-')))
    const building = [
      ['town-roof', [[3, 2], [4, 2], [5, 2], [6, 2]]],
      ['town-wall', [[3, 3], [6, 3], [3, 4], [5, 4], [6, 4]]],
      ['town-sign', [[4, 3]]],
      ['town-window-dark', [[5, 3]]],
      ['town-door', [[4, 4]]],
    ] as const
    for (const [c0, r0] of [[0, 0], [25, 0], [0, 14], [25, 14]]) {
      for (const [tile, cells] of building) {
        for (const [dx, dy] of cells) {
          expect(tileOf(c0 + dx, r0 + dy), `${tile} @(${c0 + dx},${r0 + dy})`).toBe(tile)
        }
      }
      // 建筑格用到的字符不得同时是某个季节草地/树冠的键：树冠键与建筑键冲突时房子会被画成树。
       for (const [dx, dy] of [[3, 2], [4, 2], [5, 2], [6, 2], [3, 3], [4, 3], [5, 3], [6, 3], [3, 4], [4, 4], [5, 4], [6, 4]]) {
         expect(seasonalTiles.has(tileOf(c0 + dx, r0 + dy)), `建筑格 (${c0 + dx},${r0 + dy}) 不得是季节草地/树冠`).toBe(false)
       }
     }
   })
 
  it('seasonLeavesEdgeMatchesGrass：四季树冠瓦片的底色与四角等于同季草地瓦片的主色与四角（定义与生成图集两层核对）', () => {
    for (const season of ['spring', 'summer', 'autumn', 'winter']) {
      const edge = seasonLeavesEdgeMatchesGrass(season, manifest, bitmap)
      expect(edge.grassReference, `${season} 草地主色与四角在定义与图集里一致`).toBe(true)
      expect(edge.leavesDefinition, `${season} 树冠定义：底色/四角应为草地主色 ${edge.grassMain}`).toBe(edge.grassMain)
      expect(edge.leavesAtlas, `${season} 树冠图集：底色/四角应为草地主色 ${edge.grassMain}`).toBe(edge.grassMain)
    }
  })
  
  it('对话框展开与收起是同一间建筑：展开盖住第三排工位、门与立式白板，收起后全部露出', () => {
    const open = loadSample('building-dialog-open-sample.json')
    const closed = loadSample('building-dialog-closed-sample.json')
    expect(open.rows).toEqual(closed.rows)
    expect(open.characters).toEqual(closed.characters)
    expect(open.blocks.length).toBeGreaterThan(closed.blocks.length)
    const thirdRowDesk = cell(5, 21)
    const door = cell(23, 25)
    const standingBoard = cell(40, 21)
    for (const rect of [thirdRowDesk, door, standingBoard]) {
      expect(covers(open, rect)).toBe(true)
      expect(covers(closed, rect)).toBe(false)
    }
    // 展开态有村民头像位（头像方块在对话框左上角）与右侧任务卡列。
    expect(open.blocks.some((block) => block.themeColor === 'accent' && block.width === 32 && block.height === 32 && block.x < 32 && block.y > 300)).toBe(true)
    expect(open.blocks.filter((block) => block.x >= 592 && block.width === 160 && block.height === 72)).toHaveLength(2)
  })

  it('1024 窄窗样例的画布宽乘放大倍数恰为 1024', () => {
    const sample = loadSample('building-narrow-1024-sample.json')
    expect(sample.canvas.width * sample.scale).toBe(1024)
    const narrow = renderSample(manifest, bitmap, tokens, sample, 'light')
    expect(narrow.width).toBe(1024)
    // 右侧任务卡列在窄窗里只能叠进房间（x 从 360 起，已压到第 22.5 列之后）。
    expect(sample.blocks.some((block) => block.x === 360 && block.y === 64 && block.width === 144)).toBe(true)
  })

  it('概念草图：主 Bot 化身以走路姿态站在道路瓦片上，日历牌 / 作物阶段 / 日报浮层都是主题色示意块', () => {
    const sample = loadSample('concept-later-sample.json')
    const avatar = sample.characters.find((character) => character.mainBot)
    expect(avatar).toBeDefined()
    expect(avatar!.frame).toMatch(/^walk-/)
    const col = Math.floor(avatar!.x / 16)
    const row = Math.floor(avatar!.y / 16)
    expect(sample.legend[sample.rows[row]![col]!]).toBe('town-path')
    // 作物四个生长阶段：四根 8 宽、由矮到高的强调色方块。
    const stages = sample.blocks.filter((block) => block.themeColor === 'accent' && block.width === 8).map((block) => block.height)
    expect(stages).toEqual([4, 12, 20, 28])
    // 日报浮层：右上一张 240x96 卡片。
    expect(sample.blocks.some((block) => block.themeColor === 'card' && block.width === 240 && block.height === 96)).toBe(true)
  })
})

describe('哈希与外观派生', () => {
  it('fnv1a32 与已知值一致', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5)
    expect(fnv1a32('a')).toBe(0xe40c292c)
  })

  it('同一 botId 的外观维度稳定且取值落在登记的变体里', () => {
    const manifest = loadManifest(repoRoot)
    const first = resolveDimensions(manifest, 'bot-a1')
    const second = resolveDimensions(manifest, 'bot-a1')
    expect(first).toEqual(second)
    expect(manifest.character.variants.hair).toContain(first.hair)
    expect(manifest.character.variants.skin).toContain(first.skin)
    expect(manifest.character.variants.body).toContain(first.body)
  })

  it('role 与 capabilities 决定服装与道具，主 Bot 走专属造型', () => {
    const manifest = loadManifest(repoRoot)
    const finance = resolveAppearance(manifest, { botId: 'x', color: 'red', role: '财务', capabilities: ['doc'], frame: 'idle-0', x: 0, y: 0 })
    expect(finance.outfit).toBe('vest')
    expect(finance.prop).toBe('book')
    const ops = resolveAppearance(manifest, { botId: 'x', color: 'red', role: '运维工程师', capabilities: ['deploy'], frame: 'idle-0', x: 0, y: 0 })
    expect(ops.outfit).toBe('hat')
    expect(ops.prop).toBe('wrench')
    const plain = resolveAppearance(manifest, { botId: 'x', color: 'red', role: '设计师', capabilities: [], frame: 'idle-0', x: 0, y: 0 })
    expect(plain.outfit).toBe('default')
    expect(plain.prop).toBeNull()
    const main = resolveAppearance(manifest, { botId: 'x', color: 'red', role: '财务', capabilities: ['code'], mainBot: true, frame: 'idle-0', x: 0, y: 0 })
    expect(main.outfit).toBe('main')
    expect(main.prop).toBe('book')
  })

  it('保留槽位按外观替换为 ramps 的肤色与服装主色', () => {
    const manifest = loadManifest(repoRoot)
    const colors = characterColors(manifest, 'dark', 'blue')
    const reserved = manifest.ramps.reservedSlots
    expect(colors[reserved['main.base']!]).toEqual([0x1e, 0x88, 0xe5, 255])
    expect(colors[reserved['skin.base']!]).toEqual([0xb8, 0x82, 0x5a, 255])
  })
})

describe('合成', () => {
  it('合成结果尺寸是画布乘以放大倍数', () => {
    const manifest = loadManifest(repoRoot)
    const bitmap = loadBitmap(repoRoot)
    const tokens = loadTokens(repoRoot)
    const sample = loadSample('floor-sample.json')
    const rendered = renderSample(manifest, bitmap, tokens, sample, 'light')
    expect(rendered.width).toBe(sample.canvas.width * sample.scale)
    expect(rendered.height).toBe(sample.canvas.height * sample.scale)
    expect(rendered.rgba.length).toBe(rendered.width * rendered.height * 4)
  })

  it('删除样例里的元素后合成结果随之变化', () => {
    const manifest = loadManifest(repoRoot)
    const bitmap = loadBitmap(repoRoot)
    const tokens = loadTokens(repoRoot)
    const sample = loadSample('room-sample.json')
    const full = composeSample(manifest, bitmap, tokens, sample, 'light')
    const withoutCharacter = composeSample(manifest, bitmap, tokens, { ...sample, characters: sample.characters.slice(1) }, 'light')
    expect(withoutCharacter.equals(full)).toBe(false)
    const withoutBlocks = composeSample(manifest, bitmap, tokens, { ...sample, blocks: [] }, 'light')
    expect(withoutBlocks.equals(full)).toBe(false)
  })

  it('light 与 dark 变体只在主题示意块上不同', () => {
    const manifest = loadManifest(repoRoot)
    const bitmap = loadBitmap(repoRoot)
    const tokens = loadTokens(repoRoot)
    const sample = loadSample('room-sample.json')
    const light = composeSample(manifest, bitmap, tokens, sample, 'light')
    const dark = composeSample(manifest, bitmap, tokens, sample, 'dark')
    expect(light.equals(dark)).toBe(false)
  })

  it('整数倍放大是最近邻：每个源像素被放大成 scale 乘 scale 的同色块', () => {
    const source = Buffer.from([1, 2, 3, 255, 4, 5, 6, 255])
    const out = upscaleRgba(source, 2, 1, 2)
    expect([...out.slice(0, 4)]).toEqual([1, 2, 3, 255])
    expect([...out.slice(4, 8)]).toEqual([1, 2, 3, 255])
    expect([...out.slice(8, 12)]).toEqual([4, 5, 6, 255])
  })

  it('blit 跳过透明像素并支持水平镜像', () => {
    const target = Buffer.alloc(2 * 1 * 4)
    const source = new Uint8Array([1, 0])
    blit(target, 2, 1, 0, 0, source, 2, { offset: 0, width: 2, height: 1 }, [[0, 0, 0, 0], [9, 8, 7, 255]], true)
    expect([...target.slice(0, 4)]).toEqual([0, 0, 0, 0])
    expect([...target.slice(4, 8)]).toEqual([9, 8, 7, 255])
  })

  it('整图每个像素都在允许色集合内', () => {
    const manifest = loadManifest(repoRoot)
    const bitmap = loadBitmap(repoRoot)
    const tokens = loadTokens(repoRoot)
    const sample = loadSample('floor-sample.json')
    const allowed = allowedColorKeys(manifest, tokens, sample, 'light')
    const rendered = renderSample(manifest, bitmap, tokens, sample, 'light')
    const disallowed: string[] = []
    for (let index = 0; index < rendered.width * rendered.height; index += 1) {
      const at = index * 4
      const key = `${rendered.rgba[at]},${rendered.rgba[at + 1]},${rendered.rgba[at + 2]},${rendered.rgba[at + 3]}`
      if (!allowed.has(key)) disallowed.push(key)
    }
    expect(disallowed).toEqual([])
  })
})

describe('样例结构与引用', () => {
  const manifest = loadManifest(repoRoot)
  const tokens = loadTokens(repoRoot)

  it('入库样例结构校验零违例', () => {
    for (const file of SAMPLE_FILES) {
      expect(checkSample(loadSample(file), manifest, tokens, file)).toEqual([])
    }
  })

  it('legend 引用不存在的瓦片时报违例', () => {
    const sample = loadSample('floor-sample.json')
    sample.legend['#'] = 'nope'
    expect(checkSample(sample, manifest, tokens, 'floor').some((item) => item.includes('没有的瓦片 nope'))).toBe(true)
  })

  it('rows 出现 legend 与 voidChar 之外的字符时报违例', () => {
    const sample = loadSample('floor-sample.json')
    sample.rows[0] = 'Z'.repeat(sample.canvas.width / 16)
    expect(checkSample(sample, manifest, tokens, 'floor').some((item) => item.includes('之外的字符 Z'))).toBe(true)
  })

  it('rows 行数或列数与画布不一致时报违例', () => {
    const sample = loadSample('floor-sample.json')
    sample.rows = sample.rows.slice(1)
    expect(checkSample(sample, manifest, tokens, 'floor').some((item) => item.includes('rows 行数必须是'))).toBe(true)
    const shorter = loadSample('floor-sample.json')
    shorter.rows[0] = '  '
    expect(checkSample(shorter, manifest, tokens, 'floor').some((item) => item.includes('长度必须是'))).toBe(true)
  })

  it('画布不是 16 的整数倍或 scale 不是正整数时报违例', () => {
    const sample = loadSample('floor-sample.json')
    sample.canvas = { width: 417, height: 304 }
    expect(checkSample(sample, manifest, tokens, 'floor').some((item) => item.includes('必须是 16 的整数倍'))).toBe(true)
    const scaled = loadSample('floor-sample.json')
    scaled.scale = 2.5
    expect(checkSample(scaled, manifest, tokens, 'floor').some((item) => item.includes('scale 必须是正整数'))).toBe(true)
  })

  it('background 引用调色板之外的槽位名时报违例', () => {
    const sample = loadSample('floor-sample.json')
    sample.background = 'nope'
    expect(checkSample(sample, manifest, tokens, 'floor').some((item) => item.includes('没有的槽位名 nope'))).toBe(true)
  })

  it('小人引用不存在的姿态帧、主色或重复 botId 时报违例', () => {
    const frame = loadSample('floor-sample.json')
    frame.characters[0]!.frame = 'nope'
    expect(checkSample(frame, manifest, tokens, 'floor').some((item) => item.includes('没有的姿态帧 nope'))).toBe(true)
    const color = loadSample('floor-sample.json')
    color.characters[0]!.color = 'nope'
    expect(checkSample(color, manifest, tokens, 'floor').some((item) => item.includes('没有的主色 nope'))).toBe(true)
    const duplicated = loadSample('floor-sample.json')
    duplicated.characters[1]!.botId = duplicated.characters[0]!.botId
    expect(checkSample(duplicated, manifest, tokens, 'floor').some((item) => item.includes('botId 重复'))).toBe(true)
  })

  it('小人锚点超出画布或坐标不是整数时报违例', () => {
    const outside = loadSample('floor-sample.json')
    outside.characters[0]!.x = 9999
    expect(checkSample(outside, manifest, tokens, 'floor').some((item) => item.includes('锚点超出画布'))).toBe(true)
    const fractional = loadSample('floor-sample.json')
    fractional.characters[0]!.y = 1.5
    expect(checkSample(fractional, manifest, tokens, 'floor').some((item) => item.includes('x 与 y 必须是整数'))).toBe(true)
  })

  it('小人缺 botId 或字段类型不对时报违例', () => {
    const missing = loadSample('floor-sample.json')
    delete (missing.characters[0] as { botId?: string }).botId
    expect(checkSample(missing, manifest, tokens, 'floor').some((item) => item.includes('缺少 botId'))).toBe(true)
    const wrong = loadSample('floor-sample.json')
    wrong.characters[0]!.mainBot = 'yes' as unknown as boolean
    expect(checkSample(wrong, manifest, tokens, 'floor').some((item) => item.includes('mainBot 必须是布尔值'))).toBe(true)
  })

  it('状态图标引用不存在的状态或图例未覆盖全部状态时报违例', () => {
    const icon = loadSample('floor-sample.json')
    icon.icons[0]!.state = 'nope'
    expect(checkSample(icon, manifest, tokens, 'floor').some((item) => item.includes('没有的状态 nope'))).toBe(true)
    const legend = loadSample('floor-sample.json')
    legend.legendIcons = legend.legendIcons.slice(1)
    expect(checkSample(legend, manifest, tokens, 'floor').some((item) => item.includes('legendIcons 缺少状态'))).toBe(true)
  })

  it('气泡 middleRepeat 不是非负整数或引用不存在的 botId 时报违例', () => {
    const bubble = loadSample('room-sample.json')
    bubble.bubbles[0]!.middleRepeat = -1
    expect(checkSample(bubble, manifest, tokens, 'room').some((item) => item.includes('middleRepeat 必须是非负整数'))).toBe(true)
    const orphan = loadSample('room-sample.json')
    orphan.bubbles[0]!.botId = 'nope'
    expect(checkSample(orphan, manifest, tokens, 'room').some((item) => item.includes('不存在的 botId nope'))).toBe(true)
  })

  it('示意块引用未登记的主题色角色时报违例', () => {
    const sample = loadSample('room-sample.json')
    sample.blocks[0]!.themeColor = 'nope'
    expect(checkSample(sample, manifest, tokens, 'room').some((item) => item.includes('未登记的主题色角色 nope'))).toBe(true)
    const size = loadSample('room-sample.json')
    size.blocks[0]!.width = 0
    expect(checkSample(size, manifest, tokens, 'room').some((item) => item.includes('宽高必须是正整数'))).toBe(true)
  })

  it('主题变体或允许色角色在设计令牌里取不到时报违例', () => {
    const variant = loadSample('floor-sample.json')
    variant.theme.variants = ['nope']
    expect(checkSample(variant, manifest, tokens, 'floor').some((item) => item.includes('在设计令牌里取不到'))).toBe(true)
    const role = loadSample('floor-sample.json')
    role.allowedThemeColors = ['nope']
    expect(checkSample(role, manifest, tokens, 'floor').some((item) => item.includes('取不到色值'))).toBe(true)
  })

  it('schema、id、title 或 origin 缺失时报违例', () => {
    const sample = loadSample('floor-sample.json')
    sample.schema = 'nope'
    sample.id = ''
    sample.title = ''
    sample.origin = ''
    const violations = checkSample(sample, manifest, tokens, 'floor')
    expect(violations.some((item) => item.includes('schema 应为'))).toBe(true)
    expect(violations.some((item) => item.includes('缺少 id'))).toBe(true)
    expect(violations.some((item) => item.includes('缺少 title'))).toBe(true)
    expect(violations.some((item) => item.includes('缺少 origin'))).toBe(true)
  })

  it('画布不是正整数宽高时直接返回违例', () => {
    const sample = loadSample('floor-sample.json')
    sample.canvas = { width: 0, height: 0 }
    expect(checkSample(sample, manifest, tokens, 'floor').some((item) => item.includes('canvas 必须是正整数宽高'))).toBe(true)
  })

  it('id 或主题变体不是 kebab-case 时报违例，因为它们会拼进输出文件名', () => {
    const id = loadSample('floor-sample.json')
    id.id = 'Floor'
    expect(checkSample(id, manifest, tokens, 'floor').some((item) => item.includes('id 必须是 kebab-case'))).toBe(true)
    const variant = loadSample('floor-sample.json')
    variant.theme.variants = ['light/../dark']
    expect(checkSample(variant, manifest, tokens, 'floor').some((item) => item.includes('变体 light/../dark 必须是 kebab-case'))).toBe(true)
  })

  it('unoccludableTiles 缺失或引用不存在的瓦片时报违例', () => {
    const missing = loadSample('floor-sample.json')
    delete (missing as { unoccludableTiles?: string[] }).unoccludableTiles
    expect(checkSample(missing, manifest, tokens, 'floor').some((item) => item.includes('unoccludableTiles 必须是非空数组'))).toBe(true)
    const unknown = loadSample('floor-sample.json')
    unknown.unoccludableTiles = ['nope']
    expect(checkSample(unknown, manifest, tokens, 'floor').some((item) => item.includes('unoccludableTiles 引用了帧清单里没有的瓦片 nope'))).toBe(true)
  })

  it('状态图标压住不可遮挡瓦片时报违例', () => {
    const sample = loadSample('floor-sample.json')
    // 楼层样例第 5 行第 3 列是工位桌：把图标挪到那一格。
    sample.icons[0] = { state: 'working', x: 48, y: 80 }
    expect(checkSample(sample, manifest, tokens, 'floor').some((item) => item.includes('状态图标压住不可遮挡瓦片'))).toBe(true)
  })

  it('说话气泡压住不可遮挡瓦片时报违例', () => {
    const sample = loadSample('room-sample.json')
    // 房间样例第 6 行第 6 列是工位桌：把气泡挪到那一格。
    sample.bubbles[0] = { botId: 'bot-r1', x: 96, y: 96, middleRepeat: 2 }
    expect(checkSample(sample, manifest, tokens, 'room').some((item) => item.includes('说话气泡压住不可遮挡瓦片'))).toBe(true)
  })

  it('小人互相遮挡或小人压住不可遮挡瓦片时报违例', () => {
    const stacked = loadSample('floor-sample.json')
    stacked.characters[1]!.x = stacked.characters[0]!.x
    stacked.characters[1]!.y = stacked.characters[0]!.y
    expect(checkSample(stacked, manifest, tokens, 'floor').some((item) => item.includes('小人互相遮挡'))).toBe(true)
    const onDesk = loadSample('floor-sample.json')
    onDesk.characters[0]!.x = 64
    onDesk.characters[0]!.y = 127
    expect(checkSample(onDesk, manifest, tokens, 'floor').some((item) => item.includes('小人压住不可遮挡瓦片'))).toBe(true)
  })
})

describe('清单自洽性', () => {
  it('入库清单的派生规则与图像引用零违例', () => {
    const manifest = loadManifest(repoRoot)
    expect(checkDerivation(manifest)).toEqual([])
    expect(checkManifestImages(manifest)).toEqual([])
  })

  it('派生规则写了脚本未实现的取值时报违例', () => {
    const manifest = loadManifest(repoRoot)
    const clone = (): ReturnType<typeof loadManifest> => JSON.parse(JSON.stringify(manifest)) as ReturnType<typeof loadManifest>

    const hash = clone()
    hash.character.derivation.hash.algorithm = 'md5'
    expect(checkDerivation(hash).some((item) => item.includes('哈希算法 md5 未实现'))).toBe(true)

    const outfit = clone()
    outfit.character.derivation.outfit.from = 'name'
    expect(checkDerivation(outfit).some((item) => item.includes('outfit.from name 未实现'))).toBe(true)

    const prop = clone()
    prop.character.derivation.prop.match = 'regex'
    expect(checkDerivation(prop).some((item) => item.includes('prop.match regex 未实现'))).toBe(true)

    const reduce = clone()
    reduce.character.derivation.dimensions.hair!.reduce = 'clamp'
    expect(checkDerivation(reduce).some((item) => item.includes('归约 clamp 未实现'))).toBe(true)

    const bits = clone()
    bits.character.derivation.dimensions.hair!.bits = 40
    expect(checkDerivation(bits).some((item) => item.includes('bits 必须是 1 到 32 的整数'))).toBe(true)

    const range = clone()
    range.character.derivation.dimensions.body!.offset = 30
    expect(checkDerivation(range).some((item) => item.includes('超过 32 位'))).toBe(true)
  })

  it('清单引用 images 里没有的条目或缺失布局时报违例', () => {
    const manifest = loadManifest(repoRoot)
    const clone = (): ReturnType<typeof loadManifest> => JSON.parse(JSON.stringify(manifest)) as ReturnType<typeof loadManifest>

    const tile = clone()
    tile.tiles[0]!.image = 'tile.nope'
    expect(checkManifestImages(tile).some((item) => item.includes('引用了 images 里没有的 tile.nope'))).toBe(true)

    const icon = clone()
    icon.statusIcons[0]!.image = 'icon.nope'
    expect(checkManifestImages(icon).some((item) => item.includes('引用了 images 里没有的 icon.nope'))).toBe(true)

    const segment = clone()
    segment.bubblePlate.segments[0]!.image = 'bubble.nope'
    expect(checkManifestImages(segment).some((item) => item.includes('引用了 images 里没有的 bubble.nope'))).toBe(true)

    const layout = clone()
    layout.character.frames[0]!.layout = 'nope'
    expect(checkManifestImages(layout).some((item) => item.includes('没有的布局 nope'))).toBe(true)
  })
})

describe('样例文件读取', () => {
  it('缺失、带 BOM 或不是合法 JSON 时报违例', () => {
    const root = fixtureRepo((dir) => {
      rmSync(join(dir, PROTOTYPE_DIR, 'room-sample.json'))
      writeFileSync(join(dir, PROTOTYPE_DIR, 'floor-sample.json'), `\uFEFF${JSON.stringify(loadSample('floor-sample.json'))}`)
    })
    expect(readSampleFile(root, 'room-sample.json').violations.some((item) => item.includes('缺失'))).toBe(true)
    expect(readSampleFile(root, 'floor-sample.json').violations.some((item) => item.includes('BOM'))).toBe(true)
    const broken = fixtureRepo((dir) => {
      writeFileSync(join(dir, PROTOTYPE_DIR, 'floor-sample.json'), '{')
    })
    expect(readSampleFile(broken, 'floor-sample.json').violations.some((item) => item.includes('不是合法 JSON'))).toBe(true)
  })

  it('缺少帧清单、原始位图或设计令牌时报违例', async () => {
    const root = fixtureRepo((dir) => {
      rmSync(join(dir, FRAMES_FILE))
    })
    expect((await validate(root)).some((item) => item.includes('缺少帧清单'))).toBe(true)
    const noBitmap = fixtureRepo((dir) => {
      rmSync(join(dir, BITMAP_FILE))
    })
    expect((await validate(noBitmap)).some((item) => item.includes('缺少调色板索引原始位图'))).toBe(true)
    const noTokens = fixtureRepo((dir) => {
      rmSync(join(dir, TOKENS_FILE))
    })
    expect((await validate(noTokens)).some((item) => item.includes('缺少设计令牌'))).toBe(true)
  })
})

describe('入库原型图校验', () => {
  it('入库图被改动一个像素时报不一致', async () => {
    const root = fixtureRepo()
    await repaintFirstPixel(root, 'floor-light.png', [1, 2, 3, 255])
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('像素不一致'))).toBe(true)
  })

  it('入库图出现允许色集合外的颜色时报违例', async () => {
    const root = fixtureRepo()
    await repaintFirstPixel(root, 'room-light.png', [1, 2, 3, 255])
    const violations = await validate(root)
    expect(violations.some((item) => item.includes('不在允许色集合内'))).toBe(true)
  })

  it('入库图缺失时报违例并提示先 --write', async () => {
    const root = fixtureRepo((dir) => {
      rmSync(join(dir, PROTOTYPE_DIR, 'floor-dark.png'))
    })
    expect((await validate(root)).some((item) => item.includes('先用 --write 生成'))).toBe(true)
  })

  it('入库图尺寸与画布乘放大倍数不符时报违例', async () => {
    const root = fixtureRepo()
    const path = join(root, PROTOTYPE_DIR, 'room-dark.png')
    const { data, info } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    await sharp(data, { raw: { width: info.width, height: info.height, channels: 4 } })
      .resize(info.width - 4, info.height, { kernel: 'nearest' })
      .png()
      .toFile(path)
    expect((await validate(root)).some((item) => item.includes('尺寸是'))).toBe(true)
  })

  it('main 在违例时以非零退出', async () => {
    const root = fixtureRepo((dir) => {
      editSample(dir, 'floor-sample.json', (sample) => {
        sample.characters[0]!.frame = 'nope'
      })
    })
    expect(await main(root, false)).toBe(1)
  })

  it('--write 重新生成全部原型图并随后通过校验', async () => {
    const root = fixtureRepo((dir) => {
      for (const file of ['floor-light.png', 'floor-dark.png', 'room-light.png', 'room-dark.png']) {
        rmSync(join(dir, PROTOTYPE_DIR, file))
      }
    })
    expect(await main(root, true)).toBe(0)
    expect(await validate(root)).toEqual([])
  })

  it('--write 遇到缺失样例时以非零退出', async () => {
    const root = fixtureRepo((dir) => {
      rmSync(join(dir, PROTOTYPE_DIR, 'room-sample.json'))
    })
    expect(await main(root, true)).toBe(1)
  })

  it('--write 在样例不合规时一张图都不写盘', async () => {
    // 全部 10 份样例 × 各自变体的输出图都先删掉：任一违例时一张都不能回来。
    const files = SAMPLE_FILES.flatMap((file) => {
      const sample = loadSample(file)
      return sample.theme.variants.map((variant) => outputFileName(sample, variant))
    })
    expect(files).toHaveLength(20)
    const root = fixtureRepo((dir) => {
      for (const file of files) rmSync(join(dir, PROTOTYPE_DIR, file))
      editSample(dir, 'floor-sample.json', (sample) => {
        sample.icons[0] = { state: 'working', x: 48, y: 80 }
      })
    })
    expect(await main(root, true)).toBe(1)
    for (const file of files) expect(existsSync(join(root, PROTOTYPE_DIR, file))).toBe(false)
  })

  it('原型目录里有多余 PNG 时报违例', async () => {
    const root = fixtureRepo((dir) => {
      writeFileSync(join(dir, PROTOTYPE_DIR, 'stale-light.png'), 'x')
    })
    expect((await validate(root)).some((item) => item.includes('不在任何样例的输出集合里'))).toBe(true)
  })

  it('违例超过展示上限时补一条汇总而不静默截断', async () => {
    const root = fixtureRepo((dir) => {
      editSample(dir, 'floor-sample.json', (sample) => {
        sample.rows = sample.rows.map((row) => 'Z'.repeat(row.length))
        sample.characters.forEach((character, index) => {
          character.frame = `nope-${index}`
        })
      })
    })
    const violations = await validate(root)
    expect(violations.length).toBe(VIOLATION_DISPLAY_LIMIT + 1)
    expect(violations[violations.length - 1]).toMatch(/^另有 \d+ 处同类违例未列出$/)
  })
})
