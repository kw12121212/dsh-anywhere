// 像素图集流水线：把 assets/pixel/ 下的中立像素定义编译为三种入库产物，并校验入库产物与定义一致。
//
// 产物（assets/pixel/generated/）：
//   atlas.png   仅供预览与评审的部件图集
//   atlas.bin   调色板索引的原始位图，每像素 1 字节，三端 core 只读它
//   frames.json 帧清单：图像偏移、瓦片与图标、角色布局与姿态帧、外观派生、保留槽位 ramps 与校验和
//
// 用法：
//   node scripts/pixel-atlas.mts           校验（回归门禁）：重新编译并与入库产物逐字节比对
//   node scripts/pixel-atlas.mts --write   重新生成并写入产物
//
// 约定：定义只写槽位名与索引字符，不写任何色值；色值一律从 testdata/design/tokens.json 的 pixel 段解析。

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const ATLAS_WIDTH = 128
export const FRAME_WIDTH = 32
export const FRAME_HEIGHT = 48
export const TILE_SIZE = 16
export const ICON_SIZE = 16
export const BADGE_SIZE = 8
export const BUBBLE_HEIGHT = 16
export const EXPECTED_FRAME_COUNT = 32
/** 环境生物母版帧的边长（像素）。 */
export const AMBIENT_SIZE = 16
/**
 * 定稿瓦片共 50 片：11 个室内瓦片 + 39 个小镇瓦片（pixel-town-mockup-review 的 19 片草稿瓦片保持 id 与像素不变
 * 提升为定稿，pixel-town-tileset 补齐 20 片）；小镇瓦片只供原型效果图与后续 pixel-town-map 渲染，当前渲染层不引用。
 */
/**
 * 11 片室内 + 53 片小镇（含 pixel-town-bulletin-board 的公告栏 4 片与 pixel-town-development 的小镇发展 7 片）+ 40 片农场
 * + 5 片好感装饰（pixel-town-friendship）+ 2 片信箱（pixel-town-daily-news）。
 */
export const EXPECTED_TILE_COUNT = 111
/** 环境生物母版（pixel-office-ambient-actors）：四个物种、各两帧 16x16。 */
export const EXPECTED_AMBIENT_SPECIES = ['cat', 'dog', 'bird', 'butterfly'] as const
export const EXPECTED_AMBIENT_FRAMES_PER_SPECIES = 2
export const EXPECTED_STATUS_ICON_COUNT = 7
/** 设计要求的 7 个状态：状态图标与状态到动作的映射都必须覆盖全部。 */
export const STATUS_STATES = ['idle', 'working', 'waiting', 'paused', 'error', 'offline', 'done'] as const
/** 设计要求的 11 个正式瓦片标识：数量对不代表集合对。 */
export const INTERIOR_TILE_IDS = ['floor', 'wall', 'door', 'corridor', 'desk', 'monitor', 'whiteboard', 'sticky-wall', 'goal-bar', 'sofa', 'plant'] as const
/**
 * 定稿小镇瓦片 53 片：末尾 7 片是 pixel-town-development 的小镇发展瓦片（46→53，全部透明底、只用固定槽位）：
 * town-fountain 喷泉、town-lamp-lit 点亮路灯、town-flowerbed 花坛、town-sign-gold 金色招牌、town-arch-left / town-arch-right 镇口拱门、
 * town-project-board 社区告示牌；此前 46 片：pixel-town-farm-map 的小镇农场路牌 town-farm-sign（45→46）。
 * 再此前 39 片：pixel-town-mockup-review 的 19 片草稿（户外 11 片 + 四季草地与树冠 8 片）保持 id 与像素不变，
 * 加 pixel-town-tileset 新增的 20 片（杂草草地 2、土路弯/丁字/十字、石板路直/弯/丁字/十字、围栏、松树、灌木、
 * 水面、岸边、路灯、蓝灰屋顶、松树四季 4 片）。
 */
export const TOWN_TILE_IDS = [
  'town-grass',
  'town-path',
  'town-plaza',
  'town-tree',
  'town-roof',
  'town-wall',
  'town-door',
  'town-window-dark',
  'town-window-lit',
  'town-sign',
  'town-alert',
  'town-grass-spring',
  'town-grass-summer',
  'town-grass-autumn',
  'town-grass-winter',
  'town-leaves-spring',
  'town-leaves-summer',
  'town-leaves-autumn',
  'town-leaves-winter',
  'town-grass-weeds-a',
  'town-grass-weeds-b',
  'town-path-bend',
  'town-path-t',
  'town-path-cross',
  'town-slab-straight',
  'town-slab-bend',
  'town-slab-t',
  'town-slab-cross',
  'town-fence',
  'town-tree-b',
  'town-bush',
  'town-water',
  'town-shore',
  'town-lamp',
  'town-roof-alt',
  'town-tree-b-spring',
  'town-tree-b-summer',
  'town-tree-b-autumn',
  'town-tree-b-winter',
  'town-bench',
  'town-bulletin-left',
  'town-bulletin-right',
  'town-bulletin-papers-left',
  'town-bulletin-papers-right',
  'town-calendar-board',
  'town-farm-sign',
  'town-fountain',
  'town-lamp-lit',
  'town-flowerbed',
  'town-sign-gold',
  'town-arch-left',
  'town-arch-right',
  'town-project-board',
] as const
/**
 * 农场瓦片 40 片（pixel-town-farm-map）：6 种作物 wheat/carrot/tomato/corn/pumpkin/radish × 5 形态
 * seedling/sprout/large/heading/mature 共 30 片，通用发黄与枯萎 2 片，果树四档 4 片，土垄、垄头木牌、农舍、出货箱 4 片。
 * 顺序即 assets/pixel/tiles.json 的追加顺序。
 */
export const FARM_TILE_IDS = [
  'farm-crop-wheat-seedling', 'farm-crop-wheat-sprout', 'farm-crop-wheat-large', 'farm-crop-wheat-heading', 'farm-crop-wheat-mature',
  'farm-crop-carrot-seedling', 'farm-crop-carrot-sprout', 'farm-crop-carrot-large', 'farm-crop-carrot-heading', 'farm-crop-carrot-mature',
  'farm-crop-tomato-seedling', 'farm-crop-tomato-sprout', 'farm-crop-tomato-large', 'farm-crop-tomato-heading', 'farm-crop-tomato-mature',
  'farm-crop-corn-seedling', 'farm-crop-corn-sprout', 'farm-crop-corn-large', 'farm-crop-corn-heading', 'farm-crop-corn-mature',
  'farm-crop-pumpkin-seedling', 'farm-crop-pumpkin-sprout', 'farm-crop-pumpkin-large', 'farm-crop-pumpkin-heading', 'farm-crop-pumpkin-mature',
  'farm-crop-radish-seedling', 'farm-crop-radish-sprout', 'farm-crop-radish-large', 'farm-crop-radish-heading', 'farm-crop-radish-mature',
  'farm-crop-yellowing', 'farm-crop-withered',
  'farm-tree-sapling', 'farm-tree-leafy', 'farm-tree-blossom', 'farm-tree-fruiting',
  'farm-soil', 'farm-sign', 'farm-house', 'farm-bin',
] as const
/** 设计要求的全部瓦片标识：数量对不代表集合对。 */
/**
 * 好感装饰瓦片（pixel-town-friendship）：村民工位旁按心数解锁的纯装饰 5 片，透明底、只用既有固定槽位。
 * 2 心 friend-plant 盆栽、4 心 friend-frame 相框、6 心 friend-lamp 台灯、8 心 friend-trophy 奖杯、10 心 friend-rug 地毯。
 */
export const FRIENDSHIP_TILE_IDS = [
  'friend-plant',
  'friend-frame',
  'friend-lamp',
  'friend-trophy',
  'friend-rug'
] as const
/**
 * 信箱瓦片（pixel-town-daily-news）：广场开放区顶行倒数第二格的小镇日报信箱 2 片，透明底、只用既有固定槽位。
 * town-mailbox 普通信箱、town-mailbox-flag 未读红旗（同箱体右上加红旗帜）。
 */
export const MAILBOX_TILE_IDS = ['town-mailbox', 'town-mailbox-flag'] as const
export const REQUIRED_TILE_IDS = [...INTERIOR_TILE_IDS, ...TOWN_TILE_IDS, ...FARM_TILE_IDS, ...FRIENDSHIP_TILE_IDS, ...MAILBOX_TILE_IDS] as const
/** 违规列表的展示上限：超出时补一条「另有 N 处同类违例未列出」，不静默截断。 */
const VIOLATION_DISPLAY_LIMIT = 20

export const DEFINITION_FILES = ['palette.json', 'tiles.json', 'character.json', 'icons.json', 'ambient.json'] as const
export const GENERATED_FILES = ['atlas.png', 'atlas.bin', 'frames.json'] as const
export const GENERATED_DIR = join('assets', 'pixel', 'generated')

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/

export type Rgba = [number, number, number, number]

export interface PaletteSlot {
  char: string
  name: string
  token?: string
  reserved?: string
}

export interface PaletteEntry {
  index: number
  char: string
  name: string
  rgba: Rgba
  reserved?: string
}

export interface ImageSpec {
  id: string
  kind: 'tile' | 'part' | 'icon' | 'badge' | 'bubble' | 'ambient'
  width: number
  height: number
  rows: string[]
  meta: Record<string, unknown>
}

export interface Placement {
  id: string
  kind: ImageSpec['kind']
  x: number
  y: number
  width: number
  height: number
  offset: number
  meta: Record<string, unknown>
}

export interface LayoutSlot {
  slot: string
  part: string
  dx: number
  dy: number
  requires?: { outfit?: string; prop?: boolean }
}

export interface FrameSpec {
  id: string
  anim: string
  dir: string
  index: number
  layout: string
  flip: boolean
  showProp: boolean
  bob: number
  deltas: Record<string, { dx?: number; dy?: number }>
}

export interface Appearance {
  dir: string
  hair: string
  body: string
  outfit: string
  prop: string | null
}

function fail(message: string): never {
  throw new Error(message)
}

function readJson(repoRoot: string, relative: string): unknown {
  const path = join(repoRoot, relative)
  if (!existsSync(path)) fail(`缺少文件：${relative}`)
  const raw = readFileSync(path, 'utf8')
  try {
    return JSON.parse(raw)
  } catch (error) {
    fail(`${relative} 不是合法 JSON：${(error as Error).message}`)
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 按点路径取 tokens.json 的值，例如 pixel.scene.floor.light。 */
export function readTokenPath(tokens: unknown, path: string): unknown {
  let node: unknown = tokens
  for (const segment of path.split('.')) {
    if (!isRecord(node)) return undefined
    node = node[segment]
  }
  return node
}

export function parseHexColor(value: string): Rgba {
  if (!HEX_COLOR.test(value)) fail(`色值必须是小写或大写 #rrggbb：${value}`)
  return [
    Number.parseInt(value.slice(1, 3), 16),
    Number.parseInt(value.slice(3, 5), 16),
    Number.parseInt(value.slice(5, 7), 16),
    255,
  ]
}

function toHex(rgb: [number, number, number]): string {
  return `#${rgb.map((channel) => channel.toString(16).padStart(2, '0')).join('')}`
}

/** 暗阶：各通道乘 0.72 向下取整。 */
export function shadeOf(hex: string): string {
  const [r, g, b] = parseHexColor(hex)
  return toHex([Math.floor(r * 0.72), Math.floor(g * 0.72), Math.floor(b * 0.72)])
}

/** 亮阶：各通道加 (255 减通道) 乘 0.28 向下取整。 */
export function lightenOf(hex: string): string {
  const [r, g, b] = parseHexColor(hex)
  const lift = (channel: number): number => Math.floor(channel + (255 - channel) * 0.28)
  return toHex([lift(r), lift(g), lift(b)])
}

export interface Ramps {
  mainColorRamps: Record<string, { base: string; shade: string; light: string }>
  skinRamps: Record<string, { base: string; shade: string }>
  defaultMainColor: string
}

/** 保留槽位的查表数据：全部由 tokens.pixel 派生，三端只查表不做颜色运算。 */
export function buildRamps(tokens: unknown): Ramps {
  const botMain = readTokenPath(tokens, 'pixel.botMainColors')
  if (!isRecord(botMain)) fail('tokens.json 缺少 pixel.botMainColors')
  const mainColorRamps: Ramps['mainColorRamps'] = {}
  const keys = Object.keys(botMain)
  if (keys.length === 0) fail('pixel.botMainColors 不能为空')
  for (const key of keys) {
    const base = botMain[key]
    if (typeof base !== 'string') fail(`pixel.botMainColors.${key} 不是字符串`)
    mainColorRamps[key] = { base, shade: shadeOf(base), light: lightenOf(base) }
  }
  const skinLight = readTokenPath(tokens, 'pixel.character.skin.light')
  const skinDark = readTokenPath(tokens, 'pixel.character.skin.dark')
  const ink = readTokenPath(tokens, 'pixel.scene.outline.ink')
  for (const [label, value] of [
    ['pixel.character.skin.light', skinLight],
    ['pixel.character.skin.dark', skinDark],
    ['pixel.scene.outline.ink', ink],
  ] as const) {
    if (typeof value !== 'string') fail(`tokens.json 缺少 ${label}`)
  }
  return {
    mainColorRamps,
    skinRamps: {
      light: { base: skinLight as string, shade: skinDark as string },
      dark: { base: skinDark as string, shade: ink as string },
    },
    defaultMainColor: keys[0],
  }
}

/** 解析调色板：token 槽位取 tokens.pixel 的色值，保留槽位取 ramps 的默认项，0 号固定透明。 */
export function resolvePalette(slots: PaletteSlot[], tokens: unknown, ramps: Ramps): PaletteEntry[] {
  const entries: PaletteEntry[] = []
  const seen = new Set<string>()
  slots.forEach((slot, index) => {
    if (typeof slot.char !== 'string' || slot.char.length !== 1) fail(`调色板槽位 ${index} 的 char 必须是一个字符`)
    if (seen.has(slot.char)) fail(`调色板槽位字符重复：${slot.char}`)
    seen.add(slot.char)
    if (typeof slot.name !== 'string' || slot.name.length === 0) fail(`调色板槽位 ${slot.char} 缺少 name`)
    if (index === 0) {
      if (slot.name !== 'transparent') fail('0 号槽位必须固定为 transparent')
      entries.push({ index, char: slot.char, name: slot.name, rgba: [0, 0, 0, 0] })
      return
    }
    if (slot.token !== undefined) {
      const value = readTokenPath(tokens, slot.token)
      if (typeof value !== 'string') fail(`调色板槽位 ${slot.name} 的 token 路径取不到色值：${slot.token}`)
      entries.push({ index, char: slot.char, name: slot.name, rgba: parseHexColor(value) })
      return
    }
    if (slot.reserved !== undefined) {
      entries.push({ index, char: slot.char, name: slot.name, reserved: slot.reserved, rgba: reservedDefault(slot.reserved, ramps) })
      return
    }
    fail(`调色板槽位 ${slot.name} 既没有 token 也没有 reserved`)
  })
  return entries
}

function reservedDefault(reserved: string, ramps: Ramps): Rgba {
  if (reserved === 'skin.base') return parseHexColor(ramps.skinRamps.light.base)
  if (reserved === 'skin.shade') return parseHexColor(ramps.skinRamps.light.shade)
  const main = ramps.mainColorRamps[ramps.defaultMainColor]
  if (reserved === 'main.base') return parseHexColor(main.base)
  if (reserved === 'main.shade') return parseHexColor(main.shade)
  if (reserved === 'main.light') return parseHexColor(main.light)
  fail(`未知的保留槽位：${reserved}`)
}

function imageFrom(
  id: string,
  kind: ImageSpec['kind'],
  source: Record<string, unknown>,
  charset: Set<string>,
  errors: string[],
): ImageSpec {
  const width = source.width
  const height = source.height
  const rows = source.rows
  if (typeof width !== 'number' || typeof height !== 'number') fail(`${id} 缺少 width 或 height`)
  if (!Array.isArray(rows)) fail(`${id} 的 rows 不是数组`)
  if (rows.length !== height) errors.push(`${id} 的行数是 ${rows.length}，应为 ${height}`)
  rows.forEach((row, y) => {
    if (typeof row !== 'string') {
      errors.push(`${id} 第 ${y} 行不是字符串`)
      return
    }
    if (row.length !== width) errors.push(`${id} 第 ${y} 行长度是 ${row.length}，应为 ${width}`)
    for (const char of row) {
      if (!charset.has(char)) errors.push(`${id} 第 ${y} 行出现调色板之外的索引字符 ${char}`)
    }
  })
  const meta: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) {
    if (key !== 'rows' && key !== 'width' && key !== 'height') meta[key] = value
  }
  return { id, kind, width, height, rows: rows as string[], meta }
}

export interface Definitions {
  charset: Set<string>
  slots: PaletteSlot[]
  images: ImageSpec[]
  character: {
    variants: Record<string, string[]>
    layouts: Record<string, LayoutSlot[]>
    frames: FrameSpec[]
    derivation: Record<string, unknown>
    frameAnchor?: { x: number; y: number }
  }
  tiles: { id: string; name: string; image: string }[]
  /** 环境生物帧表：每个物种的母版尺寸、站立基点与两帧图像的 id（按帧序）。 */
  ambient: { id: string; name: string; width: number; height: number; anchor: { x: number; y: number }; frames: string[] }[]
  statusIcons: { id: string; name: string; state: string; colorSlot: string; image: string }[]
  badges: { id: string; name: string; colorSlot: string; image: string }[]
  bubble: { name: string; height: number; segments: { id: string; image: string }[] }
  definitionVersion: string
}

export function loadDefinitions(repoRoot: string): Definitions {
  const errors: string[] = []
  const raw: Record<string, string> = {}
  for (const file of DEFINITION_FILES) {
    const path = join(repoRoot, 'assets', 'pixel', file)
    if (!existsSync(path)) fail(`缺少像素定义：assets/pixel/${file}`)
    raw[file] = readFileSync(path, 'utf8')
  }
  // 解析失败要带上文件名，否则损坏的定义只会报「不是合法 JSON」而定位不到是哪个文件。
  const parseDef = (file: string): unknown => {
    try {
      return JSON.parse(raw[file])
    } catch (error) {
      fail(`assets/pixel/${file} 不是合法 JSON：${(error as Error).message}`)
    }
  }
  const paletteDef = parseDef('palette.json')
  const tilesDef = parseDef('tiles.json')
  const characterDef = parseDef('character.json')
  const iconsDef = parseDef('icons.json')
  const ambientDef = parseDef('ambient.json')

  if (!isRecord(paletteDef) || !Array.isArray(paletteDef.slots)) fail('palette.json 缺少 slots 数组')
  const slots = paletteDef.slots as PaletteSlot[]
  const charsetDef = paletteDef.indexCharset
  if (typeof charsetDef !== 'string' || charsetDef.length === 0) fail('palette.json 缺少 indexCharset')
  const charset = new Set([...charsetDef])
  // 槽位数不能超过索引字符集：原始位图每像素 1 字节，槽位数超出字符集就永远有槽位拿不到字符。
  if (slots.length > charset.size) errors.push(`调色板槽位数 ${slots.length} 超过 indexCharset 的字符数 ${charset.size}`)
  for (const slot of slots) {
    if (typeof slot.char === 'string' && !charset.has(slot.char)) errors.push(`调色板槽位字符不在 indexCharset 内：${slot.char}`)
  }
  // 点阵里的索引字符必须是调色板里真实存在的槽位：在 indexCharset 内但没有槽位的字符同样越出调色板。
  const definedChars = new Set(slots.map((slot) => slot.char))

  const images: ImageSpec[] = []
  const tiles: Definitions['tiles'] = []
  if (!isRecord(tilesDef) || !Array.isArray(tilesDef.tiles)) fail('tiles.json 缺少 tiles 数组')
  for (const tile of tilesDef.tiles as Record<string, unknown>[]) {
    const image = imageFrom(`tile.${tile.id}`, 'tile', { ...tile, width: tile.width ?? TILE_SIZE, height: tile.height ?? TILE_SIZE }, definedChars, errors)
    if (image.width !== TILE_SIZE || image.height !== TILE_SIZE) errors.push(`${image.id} 必须是 ${TILE_SIZE}x${TILE_SIZE}`)
    images.push(image)
    tiles.push({ id: String(tile.id), name: String(tile.name ?? tile.id), image: image.id })
  }

  if (!isRecord(characterDef) || !Array.isArray(characterDef.parts)) fail('character.json 缺少 parts 数组')
  for (const part of characterDef.parts as Record<string, unknown>[]) {
    images.push(imageFrom(`part.${part.id}`, 'part', part, definedChars, errors))
  }

  const ambient: Definitions['ambient'] = []
  if (!isRecord(ambientDef) || !isRecord(ambientDef.frame) || !Array.isArray(ambientDef.species)) fail('ambient.json 缺少 frame 或 species 数组')
  const ambientFrame = ambientDef.frame as { width?: unknown; height?: unknown; anchor?: unknown }
  const ambientAnchor = isRecord(ambientFrame.anchor) ? { x: Number(ambientFrame.anchor.x), y: Number(ambientFrame.anchor.y) } : { x: 0, y: 0 }
  for (const species of ambientDef.species as Record<string, unknown>[]) {
    const frames: string[] = []
    for (const [index, frame] of (species.frames as Record<string, unknown>[]).entries()) {
      const image = imageFrom(`ambient.${String(species.id)}.${index}`, 'ambient', { ...frame, width: frame.width ?? ambientFrame.width, height: frame.height ?? ambientFrame.height, anchor: ambientAnchor }, definedChars, errors)
      if (image.width !== AMBIENT_SIZE || image.height !== AMBIENT_SIZE) errors.push(`${image.id} 必须是 ${AMBIENT_SIZE}x${AMBIENT_SIZE}`)
      images.push(image)
      frames.push(image.id)
    }
    ambient.push({ id: String(species.id), name: String(species.name ?? species.id), width: AMBIENT_SIZE, height: AMBIENT_SIZE, anchor: ambientAnchor, frames })
  }
  // 环境生物母版帧（kind=ambient）不得引用小人的保留槽位（palette 的 reserved：肤色与主色按外观替换）或 status.* 状态色：
  // 生物是纯装饰，不随小人外观变色，也不借状态色表意（pixel-office-design §7.1 与 electron-office-ambient-actors 的红线）。
  const forbiddenForAmbient = new Set(slots.filter((slot) => slot.reserved !== undefined || String(slot.name).startsWith('status.')).map((slot) => slot.char))
  for (const image of images) {
    if (image.kind !== 'ambient') continue
    for (const row of image.rows) {
      const hit = [...row].find((ch) => forbiddenForAmbient.has(ch))
      if (hit !== undefined) errors.push(`${image.id} 是环境生物母版帧，不得引用保留槽位或 status 槽位 ${hit}`)
    }
  }

  const statusIcons: Definitions['statusIcons'] = []
  const badges: Definitions['badges'] = []
  let bubble: Definitions['bubble'] = { name: '气泡底板', height: BUBBLE_HEIGHT, segments: [] }
  if (!isRecord(iconsDef)) fail('icons.json 不是对象')
  for (const icon of (iconsDef.statusIcons ?? []) as Record<string, unknown>[]) {
    const image = imageFrom(`icon.${icon.id}`, 'icon', icon, definedChars, errors)
    if (image.width !== ICON_SIZE || image.height !== ICON_SIZE) errors.push(`${image.id} 必须是 ${ICON_SIZE}x${ICON_SIZE}`)
    images.push(image)
    statusIcons.push({
      id: String(icon.id),
      name: String(icon.name ?? icon.id),
      state: String(icon.state ?? icon.id),
      colorSlot: String(icon.colorSlot ?? ''),
      image: image.id,
    })
  }
  for (const badge of (iconsDef.badges ?? []) as Record<string, unknown>[]) {
    const image = imageFrom(`badge.${badge.id}`, 'badge', badge, definedChars, errors)
    if (image.width !== BADGE_SIZE || image.height !== BADGE_SIZE) errors.push(`${image.id} 必须是 ${BADGE_SIZE}x${BADGE_SIZE}`)
    images.push(image)
    badges.push({ id: String(badge.id), name: String(badge.name ?? badge.id), colorSlot: String(badge.colorSlot ?? ''), image: image.id })
  }
  const plate = iconsDef.bubblePlate
  if (isRecord(plate) && Array.isArray(plate.segments)) {
    const segments: Definitions['bubble']['segments'] = []
    for (const segment of plate.segments as Record<string, unknown>[]) {
      const image = imageFrom(`bubble.${segment.id}`, 'bubble', segment, definedChars, errors)
      if (image.height !== BUBBLE_HEIGHT) errors.push(`${image.id} 的高度必须是 ${BUBBLE_HEIGHT}`)
      images.push(image)
      segments.push({ id: String(segment.id), image: image.id })
    }
    bubble = { name: String(plate.name ?? '气泡底板'), height: BUBBLE_HEIGHT, segments }
  }

  if (errors.length > 0) fail(`像素定义有 ${errors.length} 处违例：\n${errors.join('\n')}`)

  const version = createHash('sha256')
  for (const file of DEFINITION_FILES) version.update(raw[file])
  const frameSpec = isRecord(characterDef.frame) ? characterDef.frame : {}
  const frameAnchor = isRecord(frameSpec.anchor) && typeof frameSpec.anchor.x === 'number' && typeof frameSpec.anchor.y === 'number'
    ? { x: frameSpec.anchor.x, y: frameSpec.anchor.y }
    : undefined
  return {
    charset,
    slots,
    images,
    character: {
      variants: (characterDef.variants ?? {}) as Record<string, string[]>,
      layouts: Object.fromEntries(
        Object.entries((characterDef.layouts ?? {}) as Record<string, { slots: LayoutSlot[] }>).map(([key, value]) => [key, value.slots]),
      ),
      frames: (characterDef.frames ?? []) as FrameSpec[],
      derivation: (characterDef.derivation ?? {}) as Record<string, unknown>,
      frameAnchor,
    },
    tiles,
    ambient,
    statusIcons,
    badges,
    bubble,
    definitionVersion: `sha256:${version.digest('hex')}`,
  }
}

/** 货架式装箱：按高度降序、id 升序排列后逐行摆放，结果完全确定。 */
export function packImages(images: ImageSpec[], atlasWidth: number): { placements: Placement[]; height: number } {
  const ordered = [...images].sort((a, b) => (b.height - a.height) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  const placements: Placement[] = []
  let x = 0
  let y = 0
  let rowHeight = 0
  for (const image of ordered) {
    if (x + image.width > atlasWidth) {
      x = 0
      y += rowHeight
      rowHeight = 0
    }
    placements.push({
      id: image.id,
      kind: image.kind,
      x,
      y,
      width: image.width,
      height: image.height,
      offset: y * atlasWidth + x,
      meta: image.meta,
    })
    x += image.width
    rowHeight = Math.max(rowHeight, image.height)
  }
  return { placements, height: y + rowHeight }
}

export function renderIndexed(images: ImageSpec[], placements: Placement[], width: number, height: number, charToIndex: Map<string, number>): Uint8Array {
  const buffer = new Uint8Array(width * height)
  const byId = new Map(images.map((image) => [image.id, image]))
  for (const placement of placements) {
    const image = byId.get(placement.id)
    if (image === undefined) fail(`装箱结果引用了不存在的图像：${placement.id}`)
    for (let row = 0; row < image.height; row += 1) {
      const line = image.rows[row]
      for (let column = 0; column < image.width; column += 1) {
        const index = charToIndex.get(line[column])
        if (index === undefined) fail(`${image.id} 出现调色板之外的索引字符 ${line[column]}`)
        buffer[(placement.y + row) * width + placement.x + column] = index
      }
    }
  }
  return buffer
}

export function renderRgba(indexed: Uint8Array, palette: PaletteEntry[]): Buffer {
  const rgba = Buffer.alloc(indexed.length * 4)
  for (let i = 0; i < indexed.length; i += 1) {
    const entry = palette[indexed[i]]
    if (entry === undefined) fail(`原始位图出现调色板之外的索引 ${indexed[i]}`)
    rgba[i * 4] = entry.rgba[0]
    rgba[i * 4 + 1] = entry.rgba[1]
    rgba[i * 4 + 2] = entry.rgba[2]
    rgba[i * 4 + 3] = entry.rgba[3]
  }
  return rgba
}

export function resolveTemplate(template: string, appearance: Appearance): string {
  return template
    .replace('{dir}', appearance.dir)
    .replace('{hair}', appearance.hair)
    .replace('{body}', appearance.body)
    .replace('{outfit}', appearance.outfit)
    .replace('{prop}', appearance.prop ?? '')
}

/** 槽位是否参与叠层：requires.outfit 要求外观命中，requires.prop 要求本帧显示道具且外观有道具。 */
export function slotActive(slot: LayoutSlot, appearance: Appearance, showProp: boolean): boolean {
  if (slot.requires?.outfit !== undefined && slot.requires.outfit !== appearance.outfit) return false
  if (slot.requires?.prop === true && (!showProp || appearance.prop === null)) return false
  return true
}

/** 槽位在 32x48 画布上的最终左上角：flip 时 dx 镜像（画布宽 - dx - 宽）并把 delta.dx 取反。 */
export function slotOrigin(slot: LayoutSlot, width: number, frame: FrameSpec): { x: number; y: number } {
  const delta = frame.deltas[slot.slot] ?? {}
  const dx = delta.dx ?? 0
  const dy = delta.dy ?? 0
  const x = frame.flip ? FRAME_WIDTH - slot.dx - width - dx : slot.dx + dx
  return { x, y: slot.dy + dy + frame.bob }
}

export interface Compiled {
  bin: Buffer
  png: Buffer
  rgba: Buffer
  manifest: Record<string, unknown>
}

export async function compile(repoRoot: string): Promise<Compiled> {
  const tokens = readJson(repoRoot, join('testdata', 'design', 'tokens.json'))
  const defs = loadDefinitions(repoRoot)
  const ramps = buildRamps(tokens)
  const palette = resolvePalette(defs.slots, tokens, ramps)
  const charToIndex = new Map(palette.map((entry) => [entry.char, entry.index]))
  const { placements, height } = packImages(defs.images, ATLAS_WIDTH)
  const indexed = renderIndexed(defs.images, placements, ATLAS_WIDTH, height, charToIndex)
  const rgba = renderRgba(indexed, palette)

  const sharp = (await import('sharp')).default
  const png = await sharp(rgba, { raw: { width: ATLAS_WIDTH, height, channels: 4 } })
    .png({ compressionLevel: 9, adaptiveFiltering: false })
    .toBuffer()
  const bin = Buffer.from(indexed)

  const manifest: Record<string, unknown> = {
    schema: 'dsh-pixel-atlas/v1',
    definitionVersion: defs.definitionVersion,
    canvas: { width: ATLAS_WIDTH, height },
    palette: palette.map((entry) => ({
      index: entry.index,
      char: entry.char,
      name: entry.name,
      rgba: entry.rgba,
      ...(entry.reserved === undefined ? {} : { reserved: entry.reserved }),
    })),
    // 定义登记的元数据原样进清单：锚点等字段不能只保留固定子集，否则三端拿不到定义里写过的信息。
    images: Object.fromEntries(
      placements.map((placement) => [
        placement.id,
        {
          kind: placement.kind,
          x: placement.x,
          y: placement.y,
          width: placement.width,
          height: placement.height,
          offset: placement.offset,
          ...(placement.meta.anchor === undefined ? {} : { anchor: placement.meta.anchor }),
        },
      ]),
    ),
    tiles: defs.tiles,
    ambient: defs.ambient,
    statusIcons: defs.statusIcons,
    badges: defs.badges,
    bubblePlate: defs.bubble,
    character: {
      frame: { width: FRAME_WIDTH, height: FRAME_HEIGHT, ...(defs.character.frameAnchor === undefined ? {} : { anchor: defs.character.frameAnchor }) },
      // 清单里的 layouts 是「方向 → 槽位数组」，定义里的 { 方向: { slots: [...] } } 在编译时拍平；
      // 三端按数组读，不再解析 slots 包装。槽位的 part 在这里展开为 images 的完整 id（含 part. 前缀），
      // 客户端解析模板后直接查 images，不得再补任何前缀或后缀。
      layoutShape: '方向 → 槽位数组（定义里的 slots 包装已在编译时拍平；part 已展开为 images 的完整 id，含 part. 前缀）',
      variants: defs.character.variants,
      layouts: Object.fromEntries(
        Object.entries(defs.character.layouts).map(([dir, slots]) => [
          dir,
          // 定义里已经写全 part. 前缀的槽位不再重复补前缀，避免生成 part.part. 这样的坏 id。
          slots.map((slot) => ({ ...slot, part: slot.part.startsWith('part.') ? slot.part : `part.${slot.part}` })),
        ]),
      ),
      // resolvedDir 是 {dir} 模板变量的唯一取值来源（等于 layout）；dir 是朝向，right 由 left 加 flipX 得到。
      frames: defs.character.frames.map((frame) => ({ ...frame, resolvedDir: frame.layout })),
      derivation: defs.character.derivation,
    },
    ramps: {
      mainColorRamps: ramps.mainColorRamps,
      skinRamps: ramps.skinRamps,
      defaultMainColor: ramps.defaultMainColor,
      reservedSlots: Object.fromEntries(palette.filter((entry) => entry.reserved !== undefined).map((entry) => [entry.reserved as string, entry.index])),
      // 派生公式随清单入库：校验脚本据此断言 ramps 可由 tokens.pixel 重算一致，三端只查表不做颜色运算。
      formulas: {
        shade: 'floor(channel * 0.72)',
        light: 'floor(channel + (255 - channel) * 0.28)',
        skinShade: 'light 取 pixel.character.skin.dark；dark 取 pixel.scene.outline.ink',
      },
    },
    checksums: {
      'atlas.bin': `sha256:${createHash('sha256').update(bin).digest('hex')}`,
      // PNG 的校验和取解码后的 RGBA 像素而不是文件字节：PNG 编码结果依赖 sharp 捆绑的 libvips/zlib 版本，
      // 跨平台逐字节比对会误报，像素一致才是三端真正依赖的性质。
      'atlas.png': `sha256:${createHash('sha256').update(rgba).digest('hex')}`,
    },
    checksumBasis: { 'atlas.bin': 'file-bytes', 'atlas.png': 'decoded-rgba' },
  }
  return { bin, png, rgba, manifest }
}

function manifestText(manifest: Record<string, unknown>): string {
  return `${JSON.stringify(manifest, null, 2)}\n`
}

/** 逐像素比对：索引越界、alpha 非二值、PNG 像素与调色板色不一致、颜色越出调色板。 */
export function compareAtlasPixels(indexed: Uint8Array, decoded: Buffer, palette: { index: number; rgba: Rgba }[]): string[] {
  const violations: string[] = []
  const allowed = new Set(palette.map((entry) => entry.rgba.join(',')))
  for (let i = 0; i < indexed.length; i += 1) {
    const index = indexed[i]
    const entry = palette[index]
    if (entry === undefined) {
      violations.push(`atlas.bin 第 ${i} 字节的索引 ${index} 越出调色板`)
      continue
    }
    const alpha = decoded[i * 4 + 3]
    if (alpha !== 0 && alpha !== 255) violations.push(`atlas.png 第 ${i} 像素的 alpha 是 ${alpha}，只允许 0 或 255`)
    const pixel = [decoded[i * 4], decoded[i * 4 + 1], decoded[i * 4 + 2], alpha].join(',')
    if (pixel !== entry.rgba.join(',')) {
      violations.push(`atlas.png 第 ${i} 像素 ${pixel} 与 atlas.bin 索引 ${index} 的调色板色 ${entry.rgba.join(',')} 不一致`)
    }
    if (!allowed.has(pixel)) violations.push(`atlas.png 第 ${i} 像素 ${pixel} 不属于调色板`)
  }
  return violations
}

/** 姿态帧的渲染签名：布局、镜像、是否显示道具、整体起伏与各槽位位移的组合。 */
export function frameSignature(frame: FrameSpec): string {
  return JSON.stringify([frame.layout, frame.flip, frame.showProp, frame.bob, frame.deltas])
}

/**
 * 清单自洽性：每个布局槽位的 part 模板按全部外观变体解析后必须直接命中 images 的键。
 * 清单若要求客户端补前缀或后缀，三端只能各自猜，这条断言就是用来拦住这种清单的。
 */
export function checkManifestPartIds(manifest: Record<string, unknown>): string[] {
  const violations: string[] = []
  const character = manifest.character
  const images = manifest.images
  if (!isRecord(character) || !isRecord(images)) return ['frames.json 缺少 character 或 images']
  const layouts = character.layouts
  const variants = character.variants
  if (!isRecord(layouts) || !isRecord(variants)) return ['frames.json 缺少 character.layouts 或 character.variants']
  const hair = Array.isArray(variants.hair) ? (variants.hair as string[]) : []
  const body = Array.isArray(variants.body) ? (variants.body as string[]) : []
  const outfit = Array.isArray(variants.outfit) ? (variants.outfit as string[]) : []
  const prop = Array.isArray(variants.prop) ? (variants.prop as string[]) : []
  const seen = new Set<string>()
  for (const [dir, slots] of Object.entries(layouts)) {
    if (!Array.isArray(slots)) continue
    for (const slot of slots as LayoutSlot[]) {
      for (const hairVariant of hair) {
        for (const bodyVariant of body) {
          for (const outfitVariant of outfit) {
            for (const propVariant of [null, ...prop]) {
              const appearance: Appearance = {
                dir,
                hair: hairVariant,
                body: bodyVariant,
                outfit: outfitVariant,
                prop: propVariant,
              }
              // 与合成同口径：不满足 requires 的槽位不参与叠层，解析不出部件 id 也不违例。
              if (!slotActive(slot, appearance, true)) continue
              const id = resolveTemplate(slot.part, appearance)
              if (id in images) continue
              const key = `${dir}/${slot.slot}/${id}`
              if (seen.has(key)) continue
              seen.add(key)
              violations.push(`清单布局 ${dir} 的槽位 ${slot.slot} 解析出 images 里没有的部件 id ${id}`)
            }
          }
        }
      }
    }
  }
  return violations
}

/** 清单必须自带三端合成所需的全部算法参数；缺任何一项三端都只能各自猜。 */
export function checkDerivation(derivation: Record<string, unknown>, variants: Record<string, string[]>, anims: Set<string>): string[] {
  const violations: string[] = []
  const hash = derivation.hash
  if (!isRecord(hash) || hash.algorithm !== 'fnv1a32' || hash.encoding !== 'utf8') {
    violations.push('derivation.hash 必须写明 algorithm=fnv1a32 与 encoding=utf8')
  } else {
    if (hash.offsetUnit !== 'bit') violations.push('derivation.hash.offsetUnit 必须写明 bit（位偏移，不是字节偏移）')
    if (typeof hash.reduce !== 'string' || hash.reduce.length === 0) violations.push('derivation.hash.reduce 必须写明位段取值到变体下标的归约规则')
  }

  const dimensions = derivation.dimensions
  if (!isRecord(dimensions)) {
    violations.push('derivation.dimensions 缺失')
  } else {
    const segments: { name: string; offset: number; bits: number }[] = []
    for (const [name, raw] of Object.entries(dimensions)) {
      if (!isRecord(raw)) {
        violations.push(`derivation.dimensions.${name} 不是对象`)
        continue
      }
      const { offset, bits, reduce } = raw
      if (typeof offset !== 'number' || !Number.isInteger(offset) || offset < 0) violations.push(`derivation.dimensions.${name}.offset 必须是非负整数位偏移`)
      if (typeof bits !== 'number' || !Number.isInteger(bits) || bits <= 0) violations.push(`derivation.dimensions.${name}.bits 必须是正整数`)
      if (reduce !== 'modulo') violations.push(`derivation.dimensions.${name}.reduce 必须是 modulo（位段整数对变体数取模）`)
      const list = raw.variants
      if (!Array.isArray(list) || list.length === 0) {
        violations.push(`derivation.dimensions.${name}.variants 不能为空`)
      } else {
        const declared = variants[name]
        if (declared === undefined) {
          violations.push(`derivation.dimensions.${name} 在 variants 里没有对应维度`)
        } else if (JSON.stringify(declared) !== JSON.stringify(list)) {
          violations.push(`derivation.dimensions.${name}.variants 与 variants.${name} 不一致`)
        }
      }
      if (typeof offset === 'number' && typeof bits === 'number') segments.push({ name, offset, bits })
    }
    segments.sort((a, b) => a.offset - b.offset)
    for (let i = 1; i < segments.length; i += 1) {
      const previous = segments[i - 1]
      const current = segments[i]
      if (current.offset < previous.offset + previous.bits) {
        violations.push(`derivation 位段重叠：${previous.name}[${previous.offset},${previous.offset + previous.bits}) 与 ${current.name}[${current.offset},${current.offset + current.bits})`)
      }
    }
    for (const segment of segments) {
      if (segment.offset + segment.bits > 32) violations.push(`derivation 位段 ${segment.name} 超出 32 位哈希：${segment.offset}+${segment.bits}`)
    }
  }

  const stateAnims = derivation.stateAnims
  if (!isRecord(stateAnims)) {
    violations.push('derivation.stateAnims 缺失：状态到动作的映射必须随清单入库')
  } else {
    for (const state of STATUS_STATES) {
      const anim = stateAnims[state]
      if (typeof anim !== 'string' || anim.length === 0) {
        violations.push(`derivation.stateAnims 缺状态 ${state}`)
      } else if (!anims.has(anim)) {
        violations.push(`derivation.stateAnims.${state} 指向不存在的动作 ${anim}`)
      }
    }
    for (const state of Object.keys(stateAnims)) {
      if (!(STATUS_STATES as readonly string[]).includes(state)) violations.push(`derivation.stateAnims 出现未知状态 ${state}`)
    }
  }

  const mainBot = derivation.mainBot
  if (!isRecord(mainBot)) {
    violations.push('derivation.mainBot 缺失：主 Bot 专属造型必须随清单入库')
  } else {
    if (mainBot.from !== 'state.mainBotIds') violations.push('derivation.mainBot.from 必须是 state.mainBotIds')
    if (mainBot.match !== 'id-equals') violations.push('derivation.mainBot.match 必须是 id-equals')
    const outfit = mainBot.outfit
    if (typeof outfit !== 'string' || !(variants.outfit ?? []).includes(outfit)) {
      violations.push(`derivation.mainBot.outfit 必须是 variants.outfit 里的取值：${String(outfit)}`)
    }
    const prop = mainBot.prop
    if (prop !== null && (typeof prop !== 'string' || !(variants.prop ?? []).includes(prop))) {
      violations.push(`derivation.mainBot.prop 必须是 variants.prop 里的取值或 null：${String(prop)}`)
    }
  }

  // 玩家化身的固定专属造型（pixel-office-player-avatar）：种子来源固定，服装与道具只取登记过的变体。
  const avatar = derivation.avatar
  if (!isRecord(avatar)) {
    violations.push('derivation.avatar 缺失：玩家化身的专属造型必须随清单入库')
  } else {
    if (avatar.seedFrom !== 'local.avatarSeed') violations.push(`derivation.avatar.seedFrom 必须是 local.avatarSeed：${String(avatar.seedFrom)}`)
    const outfit = avatar.outfit
    if (typeof outfit !== 'string' || !(variants.outfit ?? []).includes(outfit)) {
      violations.push(`derivation.avatar.outfit 必须是 variants.outfit 里的取值：${String(outfit)}`)
    }
    const prop = avatar.prop
    if (prop !== null && (typeof prop !== 'string' || !(variants.prop ?? []).includes(prop))) {
      violations.push(`derivation.avatar.prop 必须是 variants.prop 里的取值或 null：${String(prop)}`)
    }
  }

  for (const key of ['outfit', 'prop'] as const) {
    const rule = derivation[key]
    if (!isRecord(rule)) {
      violations.push(`derivation.${key} 缺失`)
      continue
    }
    if (typeof rule.from !== 'string' || rule.from.length === 0) violations.push(`derivation.${key}.from 必须写明来源字段`)
    if (rule.match !== 'keyword-contains') violations.push(`derivation.${key}.match 必须是 keyword-contains`)
    const rules = rule.rules
    if (!Array.isArray(rules) || rules.length === 0) {
      violations.push(`derivation.${key}.rules 不能为空`)
      continue
    }
    const allowed = key === 'outfit' ? (variants.outfit ?? []) : (variants.prop ?? [])
    for (const entry of rules as Record<string, unknown>[]) {
      const variant = entry.variant
      if (typeof variant !== 'string' || !allowed.includes(variant)) {
        violations.push(`derivation.${key}.rules 的 variant ${String(variant)} 不在 variants.${key} 内`)
      }
      const keywords = entry.keywords
      if (!Array.isArray(keywords) || keywords.length === 0) violations.push(`derivation.${key}.rules 的 keywords 不能为空`)
    }
  }
  return violations
}

export function writeGenerated(repoRoot: string, compiled: Compiled): void {
  const dir = join(repoRoot, GENERATED_DIR)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'atlas.bin'), compiled.bin)
  writeFileSync(join(dir, 'atlas.png'), compiled.png)
  writeFileSync(join(dir, 'frames.json'), manifestText(compiled.manifest))
}

/** 违规超过展示上限时保留前 N 条并补一条汇总，不静默截断。 */
function capViolations(violations: string[]): string[] {
  if (violations.length <= VIOLATION_DISPLAY_LIMIT) return violations
  const hidden = violations.length - VIOLATION_DISPLAY_LIMIT
  return [...violations.slice(0, VIOLATION_DISPLAY_LIMIT), `另有 ${hidden} 处同类违例未列出`]
}

/** 结构与内容校验：尺寸、帧数、颜色属于调色板、alpha 二值、产物可复现、定义无色值字面量。 */
export async function validate(repoRoot: string): Promise<string[]> {
  const violations: string[] = []
  const generated = join(repoRoot, GENERATED_DIR)
  for (const file of GENERATED_FILES) {
    if (!existsSync(join(generated, file))) violations.push(`缺少入库产物：${GENERATED_DIR}/${file}`)
  }
  if (violations.length > 0) return violations

  for (const file of DEFINITION_FILES) {
    const raw = readFileSync(join(repoRoot, 'assets', 'pixel', file), 'utf8')
    if (/#[0-9a-fA-F]{6}\b/.test(raw)) violations.push(`assets/pixel/${file} 出现色值字面量，像素定义只写槽位名`)
  }
  if (violations.length > 0) return violations

  const expected = await compile(repoRoot)
  const actualBin = readFileSync(join(generated, 'atlas.bin'))
  const actualPng = readFileSync(join(generated, 'atlas.png'))
  const actualManifest = readFileSync(join(generated, 'frames.json'), 'utf8')

  if (!actualBin.equals(expected.bin)) violations.push('atlas.bin 与由定义重新编译的结果不一致')
  if (actualManifest !== manifestText(expected.manifest)) violations.push('frames.json 与由定义重新编译的结果不一致')
  if (violations.length > 0) return violations

  const manifest = expected.manifest
  violations.push(...checkManifestPartIds(manifest))
  const canvas = manifest.canvas as { width: number; height: number }
  const palette = manifest.palette as { index: number; rgba: Rgba }[]
  const checksums = manifest.checksums as Record<string, string>
  const sharp = (await import('sharp')).default
  const decoded = await sharp(actualPng).ensureAlpha().raw().toBuffer()
  if (decoded.length !== canvas.width * canvas.height * 4) {
    violations.push(`atlas.png 解码后是 ${decoded.length} 字节，应为 ${canvas.width * canvas.height * 4}`)
    return violations
  }
  // PNG 门禁比解码后的像素而不是文件字节：编码结果依赖 sharp 捆绑的 libvips/zlib 版本，跨平台逐字节比对会误报。
  if (!decoded.equals(expected.rgba)) violations.push('atlas.png 解码后的像素与由定义重新编译的结果不一致')
  violations.push(...compareAtlasPixels(actualBin, decoded, palette))
  // 帧清单登记的校验和必须与实际文件一致：产物可复现之外，再独立断言一次清单没有记错。
  for (const file of ['atlas.bin', 'atlas.png'] as const) {
    const basis = file === 'atlas.bin' ? actualBin : decoded
    const actual = `sha256:${createHash('sha256').update(basis).digest('hex')}`
    if (checksums[file] !== actual) violations.push(`frames.json 登记的 ${file} 校验和 ${String(checksums[file])} 与实际文件 ${actual} 不一致`)
  }

  const defs = loadDefinitions(repoRoot)
  if (defs.tiles.length !== EXPECTED_TILE_COUNT) violations.push(`瓦片数是 ${defs.tiles.length}，应为 ${EXPECTED_TILE_COUNT}`)
  const tileIds = new Set(defs.tiles.map((tile) => tile.id))
  for (const id of REQUIRED_TILE_IDS) {
    if (!tileIds.has(id)) violations.push(`缺少设计要求的瓦片 ${id}`)
  }
  for (const id of tileIds) {
    if (!REQUIRED_TILE_IDS.includes(id as (typeof REQUIRED_TILE_IDS)[number])) violations.push(`出现设计未要求的瓦片 ${id}`)
  }
  if (defs.ambient.map((item) => item.id).join(',') !== EXPECTED_AMBIENT_SPECIES.join(',')) violations.push(`环境生物物种是 ${defs.ambient.map((item) => item.id).join(',')}，应为 ${EXPECTED_AMBIENT_SPECIES.join(',')}`)
  for (const species of defs.ambient) {
    if (species.frames.length !== EXPECTED_AMBIENT_FRAMES_PER_SPECIES) violations.push(`环境生物 ${species.id} 的帧数是 ${species.frames.length}，应为 ${EXPECTED_AMBIENT_FRAMES_PER_SPECIES}`)
  }
  if (defs.statusIcons.length !== EXPECTED_STATUS_ICON_COUNT) violations.push(`状态图标数是 ${defs.statusIcons.length}，应为 ${EXPECTED_STATUS_ICON_COUNT}`)
  if (defs.character.frames.length !== EXPECTED_FRAME_COUNT) violations.push(`姿态帧数是 ${defs.character.frames.length}，应为 ${EXPECTED_FRAME_COUNT}`)
  const sizeById = new Map(defs.images.map((image) => [image.id, image]))
  const variants = defs.character.variants

  // 状态图标：形状加颜色双重区分，并带可读名称。
  const iconStates = new Set<string>()
  const iconColorSlots = new Map<string, string>()
  const iconShapes = new Map<string, string>()
  for (const icon of defs.statusIcons) {
    const image = sizeById.get(icon.image)
    if (image === undefined) {
      violations.push(`状态图标 ${icon.id} 引用了不存在的图像 ${icon.image}`)
      continue
    }
    if (icon.name.length === 0 || icon.name === icon.id) violations.push(`状态图标 ${icon.id} 缺少可读名称（name 不能为空或等于 id）`)
    if (icon.colorSlot.length === 0) violations.push(`状态图标 ${icon.id} 缺少 colorSlot`)
    if (iconStates.has(icon.state)) violations.push(`状态图标状态重复：${icon.state}`)
    iconStates.add(icon.state)
    const previousColor = iconColorSlots.get(icon.colorSlot)
    if (previousColor !== undefined) violations.push(`状态图标 ${icon.id} 与 ${previousColor} 共用颜色槽位 ${icon.colorSlot}，颜色不再独立区分`)
    iconColorSlots.set(icon.colorSlot, icon.id)
    const shape = image.rows.join('\n')
    const previousShape = iconShapes.get(shape)
    if (previousShape !== undefined) violations.push(`状态图标 ${icon.id} 与 ${previousShape} 点阵完全相同，形状不再独立区分`)
    iconShapes.set(shape, icon.id)
  }
  for (const state of STATUS_STATES) {
    if (!iconStates.has(state)) violations.push(`缺少状态 ${state} 的图标`)
  }

  // 姿态帧：同一动作的各帧在清单层面必须互不相同，否则动画退化为更少的拍数。
  const signatures = new Map<string, string[]>()
  for (const frame of defs.character.frames) {
    const signature = frameSignature(frame)
    const bucket = signatures.get(signature)
    if (bucket === undefined) signatures.set(signature, [frame.id])
    else bucket.push(frame.id)
  }
  for (const ids of signatures.values()) {
    if (ids.length > 1) violations.push(`姿态帧渲染完全相同：${ids.join('、')}`)
  }

  const anims = new Set(defs.character.frames.map((frame) => frame.anim))
  violations.push(...checkDerivation(defs.character.derivation, variants, anims))

  // 清单必须保留定义登记的元数据：锚点等字段不能只保留固定子集。
  const manifestImages = manifest.images as Record<string, Record<string, unknown>>
  for (const image of defs.images) {
    if (image.meta.anchor === undefined) {
      violations.push(`${image.id} 缺少 anchor（每个图像都要登记轴心）`)
      continue
    }
    const entry = manifestImages[image.id]
    if (entry === undefined) {
      violations.push(`frames.json 缺少图像条目 ${image.id}`)
      continue
    }
    if (JSON.stringify(entry.anchor) !== JSON.stringify(image.meta.anchor)) {
      violations.push(`frames.json 的 ${image.id} 锚点 ${JSON.stringify(entry.anchor)} 与定义 ${JSON.stringify(image.meta.anchor)} 不一致`)
    }
  }
  if (defs.character.frameAnchor === undefined) violations.push('character.json 的 frame 缺少 anchor（小人站立基点）')

  // ramps 必须可由 tokens.pixel 按清单登记的公式重算一致。
  const tokens = readJson(repoRoot, join('testdata', 'design', 'tokens.json'))
  const recomputed = buildRamps(tokens)
  const manifestRamps = manifest.ramps as Record<string, unknown>
  if (JSON.stringify(manifestRamps.mainColorRamps) !== JSON.stringify(recomputed.mainColorRamps)) {
    violations.push('frames.json 的 mainColorRamps 与由 tokens.pixel 按公式重算的结果不一致')
  }
  if (JSON.stringify(manifestRamps.skinRamps) !== JSON.stringify(recomputed.skinRamps)) {
    violations.push('frames.json 的 skinRamps 与由 tokens.pixel 重算的结果不一致')
  }
  const formulas = manifestRamps.formulas
  if (!isRecord(formulas) || typeof formulas.shade !== 'string' || typeof formulas.light !== 'string') {
    violations.push('frames.json 的 ramps.formulas 缺失：派生公式必须随清单入库')
  }

  // 帧清单的 resolvedDir 是 {dir} 模板变量的唯一取值来源。
  const manifestFrames = (manifest.character as { frames: Record<string, unknown>[] }).frames
  for (const frame of manifestFrames) {
    if (frame.resolvedDir !== frame.layout) violations.push(`frames.json 的姿态帧 ${String(frame.id)} resolvedDir 与 layout 不一致`)
  }

  for (const frame of defs.character.frames) {
    const layout = defs.character.layouts[frame.layout]
    if (layout === undefined) {
      violations.push(`姿态帧 ${frame.id} 引用了不存在的布局 ${frame.layout}`)
      continue
    }
    const dir = frame.layout
    for (const hair of variants.hair ?? []) {
      for (const body of variants.body ?? []) {
        for (const outfit of variants.outfit ?? []) {
          for (const prop of [null, ...(variants.prop ?? [])]) {
            const appearance: Appearance = { dir, hair, body, outfit, prop }
            for (const slot of layout) {
              if (!slotActive(slot, appearance, frame.showProp)) continue
              const id = `part.${resolveTemplate(slot.part, appearance)}`
              const image = sizeById.get(id)
              if (image === undefined) {
                violations.push(`姿态帧 ${frame.id} 的槽位 ${slot.slot} 解析出不存在的部件 ${id}`)
                continue
              }
              const origin = slotOrigin(slot, image.width, frame)
              if (origin.x < 0 || origin.y < 0 || origin.x + image.width > FRAME_WIDTH || origin.y + image.height > FRAME_HEIGHT) {
                violations.push(`姿态帧 ${frame.id} 的槽位 ${slot.slot} 超出 ${FRAME_WIDTH}x${FRAME_HEIGHT} 画布：(${origin.x},${origin.y}) ${image.width}x${image.height}`)
              }
            }
          }
        }
      }
    }
  }
  return capViolations(violations)
}

export async function main(repoRoot: string, write: boolean): Promise<number> {
  if (write) {
    const compiled = await compile(repoRoot)
    writeGenerated(repoRoot, compiled)
    process.stdout.write(`已写入 ${GENERATED_DIR}/atlas.png、atlas.bin、frames.json\n`)
    return 0
  }
  const violations = await validate(repoRoot)
  if (violations.length > 0) {
    process.stderr.write(`像素图集校验失败（${violations.length} 处）：\n${violations.map((item) => `  - ${item}`).join('\n')}\n`)
    return 1
  }
  process.stdout.write('像素图集校验通过\n')
  return 0
}

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const selfPath = fileURLToPath(import.meta.url)
const entryPath = process.argv[1]
// 作为回归门禁不能静默放行：入口判定在 Windows 上按大小写不敏感比较。
const isEntry =
  entryPath !== undefined &&
  (process.platform === 'win32'
    ? resolve(entryPath).toLowerCase() === selfPath.toLowerCase()
    : resolve(entryPath) === selfPath)
if (isEntry) {
  main(repoRoot, process.argv.includes('--write')).then(
    (code) => process.exit(code),
    (error: unknown) => {
      process.stderr.write(`像素图集流水线出错：${(error as Error).message}\n`)
      process.exit(1)
    },
  )
}
