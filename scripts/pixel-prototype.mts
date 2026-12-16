// 原型图合成与校验：按手工摆放的场景样例，把入库的调色板索引原始位图与帧清单合成为静态原型图。
//
// 样例（testdata/pixel-office/prototype/*-sample.json）是唯一的场景来源：瓦片地图、房间、家具、
// 小人位置与外观输入、状态图标、气泡、面板与 HUD 示意块、放大倍数、主题与允许的主题色全部写在样例里。
// 本脚本只做贴图合成，不实现装箱布局与寻路，也不读场景规格的布局规则，因此不是场景逻辑的参考实现。
//
// 产物（testdata/pixel-office/prototype/）：<样例 id>-<主题变体>.png
//
// 用法：
//   node scripts/pixel-prototype.mts           校验（回归门禁）：重新合成并与入库 PNG 逐像素比较
//   node scripts/pixel-prototype.mts --write   重新生成并写入全部原型图
//
// 约定：颜色只有三个来源——帧清单的调色板、帧清单登记的 ramps、样例声明的主题令牌色；
// 整图每个像素都必须落在该允许色集合内，因此无抗锯齿与无渐变是可机检断言。

import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  FRAME_HEIGHT,
  FRAME_WIDTH,
  TILE_SIZE,
  checkManifestPartIds,
  parseHexColor,
  readTokenPath,
  resolveTemplate,
  slotActive,
  slotOrigin,
} from './pixel-atlas.mts'
import type { Appearance, FrameSpec, LayoutSlot, Rgba } from './pixel-atlas.mts'

export const PROTOTYPE_DIR = join('testdata', 'pixel-office', 'prototype')
export const SAMPLE_FILES = [
  'floor-sample.json',
  'room-sample.json',
  // pixel-town-mockup-review 的小镇效果图样例：只供需求方评审，不读场景规格的布局规则。
  'town-day-sample.json',
  'town-dusk-sample.json',
  'town-night-sample.json',
  'town-seasons-sample.json',
  'building-dialog-open-sample.json',
  'building-dialog-closed-sample.json',
  'building-narrow-1024-sample.json',
  'concept-later-sample.json',
] as const
export const FRAMES_FILE = join('assets', 'pixel', 'generated', 'frames.json')
export const BITMAP_FILE = join('assets', 'pixel', 'generated', 'atlas.bin')
export const TOKENS_FILE = join('testdata', 'design', 'tokens.json')
export const SAMPLE_SCHEMA = 'dsh-anywhere/pixel-prototype-sample/v1'
/** 违规列表的展示上限：超出时补一条「另有 N 处同类违例未列出」，不静默截断。 */
export const VIOLATION_DISPLAY_LIMIT = 20

export interface ManifestImage {
  kind: string
  x: number
  y: number
  width: number
  height: number
  offset: number
  anchor?: { x: number; y: number }
}

export interface ManifestPaletteEntry {
  index: number
  char: string
  name: string
  rgba: Rgba
  reserved?: string
}

export interface ManifestFrame extends FrameSpec {
  resolvedDir: string
}

export interface ManifestDerivation {
  hash: { algorithm: string; encoding: string; offsetUnit: string; reduce: string }
  dimensions: Record<string, { offset: number; bits: number; reduce: string; variants: string[] }>
  outfit: { from: string; match: string; rules: { keywords: string[]; variant: string }[]; fallback: string }
  prop: { from: string; match: string; rules: { keywords: string[]; variant: string }[]; fallback: string | null }
  mainBot: { from: string; match: string; outfit: string; prop: string }
  stateAnims: Record<string, string>
}

export interface Manifest {
  canvas: { width: number; height: number }
  palette: ManifestPaletteEntry[]
  images: Record<string, ManifestImage>
  tiles: { id: string; name: string; image: string }[]
  statusIcons: { id: string; name: string; state: string; colorSlot: string; image: string }[]
  bubblePlate: { name: string; height: number; segments: { id: string; image: string }[] }
  character: {
    frame: { width: number; height: number; anchor?: { x: number; y: number } }
    variants: Record<string, string[]>
    layouts: Record<string, LayoutSlot[]>
    frames: ManifestFrame[]
    derivation: ManifestDerivation
  }
  ramps: {
    mainColorRamps: Record<string, { base: string; shade: string; light: string }>
    skinRamps: Record<string, { base: string; shade: string }>
    defaultMainColor: string
    reservedSlots: Record<string, number>
    formulas: Record<string, string>
  }
}

export interface SampleCharacter {
  botId: string
  color: string
  role?: string
  capabilities?: string[]
  mainBot?: boolean
  frame: string
  x: number
  y: number
}

export interface SampleIcon {
  state: string
  x: number
  y: number
}

export interface SampleBubble {
  botId?: string
  x: number
  y: number
  middleRepeat: number
}

export interface SampleBlock {
  x: number
  y: number
  width: number
  height: number
  themeColor: string
}

export interface PrototypeSample {
  schema: string
  id: string
  title: string
  canvas: { width: number; height: number }
  scale: number
  theme: { id: string; variants: string[] }
  background: string
  voidChar: string
  legend: Record<string, string>
  rows: string[]
  characters: SampleCharacter[]
  icons: SampleIcon[]
  bubbles: SampleBubble[]
  legendIcons: SampleIcon[]
  blocks: SampleBlock[]
  allowedThemeColors: string[]
  /** 不得被状态图标、说话气泡或小人帧遮挡的瓦片 id；样例自己声明，脚本不内置家具语义。 */
  unoccludableTiles: string[]
  origin: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 样例 id 与主题变体直接拼进输出文件名与令牌路径，只允许小写字母、数字与连字符。 */
const KEBAB_CASE = /^[a-z0-9-]+$/

interface Rect {
  x: number
  y: number
  width: number
  height: number
}

function overlapArea(a: Rect, b: Rect): { width: number; height: number } | undefined {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return width > 0 && height > 0 ? { width, height } : undefined
}

function isInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
}

function toPosix(path: string): string {
  return path.replace(/\\/g, '/')
}

function capViolations(violations: string[]): string[] {
  const unique = [...new Set(violations)]
  if (unique.length <= VIOLATION_DISPLAY_LIMIT) return unique
  const rest = unique.length - VIOLATION_DISPLAY_LIMIT
  return [...unique.slice(0, VIOLATION_DISPLAY_LIMIT), `另有 ${rest} 处同类违例未列出`]
}

export function loadManifest(repoRoot: string): Manifest {
  const path = join(repoRoot, FRAMES_FILE)
  if (!existsSync(path)) throw new Error(`缺少帧清单：${toPosix(FRAMES_FILE)}`)
  return JSON.parse(readFileSync(path, 'utf8')) as Manifest
}

export function loadBitmap(repoRoot: string): Uint8Array {
  const path = join(repoRoot, BITMAP_FILE)
  if (!existsSync(path)) throw new Error(`缺少调色板索引原始位图：${toPosix(BITMAP_FILE)}`)
  return new Uint8Array(readFileSync(path))
}

export function loadTokens(repoRoot: string): unknown {
  const path = join(repoRoot, TOKENS_FILE)
  if (!existsSync(path)) throw new Error(`缺少设计令牌：${toPosix(TOKENS_FILE)}`)
  return JSON.parse(readFileSync(path, 'utf8')) as unknown
}

export function readSampleFile(repoRoot: string, file: string): { sample?: PrototypeSample; violations: string[] } {
  const relative = join(PROTOTYPE_DIR, file)
  const path = join(repoRoot, relative)
  const label = toPosix(relative)
  if (!existsSync(path)) return { violations: [`${label} 缺失`] }
  const raw = readFileSync(path)
  if (raw.length >= 3 && raw[0] === 0xef && raw[1] === 0xbb && raw[2] === 0xbf) {
    return { violations: [`${label} 带有 UTF-8 BOM`] }
  }
  try {
    return { sample: JSON.parse(raw.toString('utf8')) as PrototypeSample, violations: [] }
  } catch (error) {
    return { violations: [`${label} 不是合法 JSON：${(error as Error).message}`] }
  }
}

/**
 * 清单派生规则自洽性：脚本只实现清单登记的算法与取值，清单写了脚本不认识的值就报违例，
 * 不在脚本里补等价实现，否则清单改规则时原型图会静默不跟随。
 */
export function checkDerivation(manifest: Manifest): string[] {
  const violations: string[] = []
  const derivation: unknown = manifest.character?.derivation
  if (!isRecord(derivation)) return ['帧清单缺 character.derivation']

  const hash: unknown = derivation.hash
  if (!isRecord(hash)) {
    violations.push('帧清单缺 character.derivation.hash')
  } else {
    if (hash.algorithm !== 'fnv1a32') violations.push(`帧清单登记的哈希算法 ${String(hash.algorithm)} 未实现：脚本只实现 fnv1a32`)
    if (hash.encoding !== 'utf8') violations.push(`帧清单登记的哈希编码 ${String(hash.encoding)} 未实现：脚本只实现 utf8`)
    if (hash.offsetUnit !== 'bit') violations.push(`帧清单登记的偏移单位 ${String(hash.offsetUnit)} 未实现：脚本只实现 bit`)
  }

  const dimensions: unknown = derivation.dimensions
  if (!isRecord(dimensions) || Object.keys(dimensions).length === 0) {
    violations.push('帧清单缺 character.derivation.dimensions')
  } else {
    for (const [name, spec] of Object.entries(dimensions)) {
      if (!isRecord(spec)) {
        violations.push(`帧清单的派生维度 ${name} 不是对象`)
        continue
      }
      if (spec.reduce !== 'modulo') violations.push(`帧清单的派生维度 ${name} 登记的归约 ${String(spec.reduce)} 未实现：脚本只实现 modulo`)
      if (!isInteger(spec.bits) || spec.bits < 1 || spec.bits > 32) {
        violations.push(`帧清单的派生维度 ${name} 的 bits 必须是 1 到 32 的整数`)
      }
      if (!isInteger(spec.offset) || spec.offset < 0 || spec.offset > 31) {
        violations.push(`帧清单的派生维度 ${name} 的 offset 必须是 0 到 31 的整数`)
      }
      if (isInteger(spec.bits) && isInteger(spec.offset) && spec.offset + spec.bits > 32) {
        violations.push(`帧清单的派生维度 ${name} 的位段 offset 加 bits 超过 32 位`)
      }
      if (!Array.isArray(spec.variants) || spec.variants.length === 0) {
        violations.push(`帧清单的派生维度 ${name} 的 variants 必须是非空数组`)
      }
    }
  }

  const expect = (field: string, value: unknown, supported: string): void => {
    if (value !== supported) violations.push(`帧清单登记的 ${field} ${String(value)} 未实现：脚本只实现 ${supported}`)
  }
  const outfit: unknown = derivation.outfit
  if (!isRecord(outfit)) violations.push('帧清单缺 character.derivation.outfit')
  else {
    expect('服装来源 outfit.from', outfit.from, 'role')
    expect('服装匹配方式 outfit.match', outfit.match, 'keyword-contains')
  }
  const prop: unknown = derivation.prop
  if (!isRecord(prop)) violations.push('帧清单缺 character.derivation.prop')
  else {
    expect('道具来源 prop.from', prop.from, 'capabilities')
    expect('道具匹配方式 prop.match', prop.match, 'keyword-contains')
  }
  const mainBot: unknown = derivation.mainBot
  if (!isRecord(mainBot)) violations.push('帧清单缺 character.derivation.mainBot')
  else {
    expect('主 Bot 判定来源 mainBot.from', mainBot.from, 'state.mainBotIds')
    expect('主 Bot 匹配方式 mainBot.match', mainBot.match, 'id-equals')
  }
  return violations
}

/** 清单引用自洽性：贴图只按清单取图，清单引用了 images 里没有的条目就报违例，不静默跳过。 */
export function checkManifestImages(manifest: Manifest): string[] {
  const violations: string[] = []
  const images: unknown = manifest.images
  if (!isRecord(images)) return ['帧清单缺 images']
  const has = (id: unknown): boolean => typeof id === 'string' && isRecord(images[id])

  for (const tile of manifest.tiles ?? []) {
    if (!has(tile.image)) violations.push(`帧清单的瓦片 ${tile.id} 引用了 images 里没有的 ${String(tile.image)}`)
  }
  for (const icon of manifest.statusIcons ?? []) {
    if (!has(icon.image)) violations.push(`帧清单的状态图标 ${icon.id} 引用了 images 里没有的 ${String(icon.image)}`)
  }
  for (const segment of manifest.bubblePlate?.segments ?? []) {
    if (!has(segment.image)) violations.push(`帧清单的气泡段 ${segment.id} 引用了 images 里没有的 ${String(segment.image)}`)
  }

  const layouts: unknown = manifest.character?.layouts
  if (!isRecord(layouts)) {
    violations.push('帧清单缺 character.layouts')
  } else {
    for (const frame of manifest.character?.frames ?? []) {
      if (!Array.isArray(layouts[frame.layout])) {
        violations.push(`帧清单的姿态帧 ${frame.id} 引用了 character.layouts 里没有的布局 ${String(frame.layout)}`)
      }
    }
  }

  violations.push(...checkManifestPartIds(manifest as unknown as Record<string, unknown>))
  return violations
}


/** FNV-1a 32 位哈希：帧清单登记的哈希算法标识即 fnv1a32、编码 utf8、偏移单位 bit。 */
export function fnv1a32(text: string): number {
  let hash = 0x811c9dc5
  for (const byte of Buffer.from(text, 'utf8')) {
    hash ^= byte
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash >>> 0
}

/** 按清单登记的位段与归约规则把 botId 映射到各外观维度变体。 */
export function resolveDimensions(manifest: Manifest, botId: string): Record<string, string> {
  const hash = fnv1a32(botId)
  const out: Record<string, string> = {}
  for (const [name, spec] of Object.entries(manifest.character.derivation.dimensions)) {
    // 位段掩码按 32 位无符号取值，避免 bits 为 32 时按位与把索引变成负数。
    const mask = spec.bits >= 32 ? 0xffffffff : (1 << spec.bits) - 1
    const index = ((hash >>> spec.offset) & mask) >>> 0
    out[name] = spec.variants[index % spec.variants.length] ?? ''
  }
  return out
}

function matchesKeywords(keywords: string[], values: string[]): boolean {
  return values.some((value) => keywords.some((keyword) => value.includes(keyword)))
}

/** 外观：发型、肤色、体型来自 botId 哈希；服装来自 role；道具来自 capabilities；主 Bot 走专属造型。 */
export function resolveAppearance(manifest: Manifest, character: SampleCharacter): Appearance {
  const derivation = manifest.character.derivation
  const dimensions = resolveDimensions(manifest, character.botId)
  const frame = manifest.character.frames.find((item) => item.id === character.frame)
  const role = character.role ?? ''
  const outfitRule = derivation.outfit.rules.find((rule) => matchesKeywords(rule.keywords, [role]))
  let outfit = outfitRule?.variant ?? derivation.outfit.fallback
  let prop: string | null = derivation.prop.fallback
  const capabilities = character.capabilities ?? []
  const propRule = derivation.prop.rules.find((rule) => matchesKeywords(rule.keywords, capabilities))
  if (propRule !== undefined) prop = propRule.variant
  if (character.mainBot === true) {
    outfit = derivation.mainBot.outfit
    prop = derivation.mainBot.prop
  }
  return {
    dir: frame?.resolvedDir ?? '',
    hair: dimensions.hair ?? '',
    body: dimensions.body ?? '',
    outfit,
    prop,
  }
}

/** 调色板索引 → RGBA；保留槽位按外观替换为 ramps 里的肤色与服装主色。 */
export function characterColors(manifest: Manifest, skin: string, colorName: string): Rgba[] {
  const colors: Rgba[] = []
  for (const entry of manifest.palette) colors[entry.index] = entry.rgba
  const reserved = manifest.ramps.reservedSlots
  const skinRamp = manifest.ramps.skinRamps[skin]
  const mainRamp = manifest.ramps.mainColorRamps[colorName]
  const apply = (slot: string, hex: string | undefined): void => {
    const index = reserved[slot]
    if (index === undefined || hex === undefined) return
    colors[index] = parseHexColor(hex)
  }
  apply('skin.base', skinRamp?.base)
  apply('skin.shade', skinRamp?.shade)
  apply('main.base', mainRamp?.base)
  apply('main.shade', mainRamp?.shade)
  apply('main.light', mainRamp?.light)
  return colors
}

interface BlitSource {
  offset: number
  width: number
  height: number
}

/** 把索引位图的一块区域贴到 RGBA 画布：跳过透明像素、支持水平镜像与越界裁剪。 */
export function blit(
  target: Buffer,
  targetWidth: number,
  targetHeight: number,
  tx: number,
  ty: number,
  source: Uint8Array,
  sourceWidth: number,
  region: BlitSource,
  colors: Rgba[],
  mirror: boolean,
): void {
  for (let row = 0; row < region.height; row += 1) {
    const dy = ty + row
    if (dy < 0 || dy >= targetHeight) continue
    for (let col = 0; col < region.width; col += 1) {
      const dx = tx + col
      if (dx < 0 || dx >= targetWidth) continue
      const srcCol = mirror ? region.width - 1 - col : col
      const index = source[region.offset + row * sourceWidth + srcCol] ?? 0
      if (index === 0) continue
      const rgba = colors[index]
      if (rgba === undefined) continue
      const at = (dy * targetWidth + dx) * 4
      target[at] = rgba[0]
      target[at + 1] = rgba[1]
      target[at + 2] = rgba[2]
      target[at + 3] = rgba[3]
    }
  }
}

/** 按帧清单的布局槽位、姿态帧与外观把小人叠成 32x48 的索引位图。 */
export function composeCharacterIndices(manifest: Manifest, bitmap: Uint8Array, character: SampleCharacter): Uint8Array {
  const frame = manifest.character.frames.find((item) => item.id === character.frame)
  const layout = frame === undefined ? undefined : manifest.character.layouts[frame.layout]
  const indices = new Uint8Array(FRAME_WIDTH * FRAME_HEIGHT)
  if (frame === undefined || layout === undefined) return indices
  const appearance = resolveAppearance(manifest, character)
  for (const slot of layout) {
    if (!slotActive(slot, appearance, frame.showProp)) continue
    const image = manifest.images[resolveTemplate(slot.part, appearance)]
    if (image === undefined) continue
    const origin = slotOrigin(slot, image.width, frame)
    for (let row = 0; row < image.height; row += 1) {
      const dy = origin.y + row
      if (dy < 0 || dy >= FRAME_HEIGHT) continue
      for (let col = 0; col < image.width; col += 1) {
        const dx = origin.x + col
        if (dx < 0 || dx >= FRAME_WIDTH) continue
        const srcCol = frame.flip ? image.width - 1 - col : col
        const index = bitmap[image.offset + row * manifest.canvas.width + srcCol] ?? 0
        if (index === 0) continue
        indices[dy * FRAME_WIDTH + dx] = index
      }
    }
  }
  return indices
}

function paletteColors(manifest: Manifest): Rgba[] {
  const colors: Rgba[] = []
  for (const entry of manifest.palette) colors[entry.index] = entry.rgba
  return colors
}

function fillRect(target: Buffer, width: number, height: number, x: number, y: number, w: number, h: number, rgba: Rgba): void {
  for (let row = 0; row < h; row += 1) {
    const dy = y + row
    if (dy < 0 || dy >= height) continue
    for (let col = 0; col < w; col += 1) {
      const dx = x + col
      if (dx < 0 || dx >= width) continue
      const at = (dy * width + dx) * 4
      target[at] = rgba[0]
      target[at + 1] = rgba[1]
      target[at + 2] = rgba[2]
      target[at + 3] = rgba[3]
    }
  }
}

export function themeColorPath(sample: PrototypeSample, variant: string, role: string): string {
  return `themes.${sample.theme.id}.${variant}.${role}`
}

export function resolveThemeColor(tokens: unknown, sample: PrototypeSample, variant: string, role: string): Rgba | undefined {
  const value = readTokenPath(tokens, themeColorPath(sample, variant, role))
  if (typeof value !== 'string') return undefined
  try {
    return parseHexColor(value)
  } catch {
    return undefined
  }
}

/** 1x 画布的 RGBA 合成结果；绘制顺序为背景、瓦片、小人、状态图标、气泡、图例、面板与 HUD 示意块。 */
export function composeSample(manifest: Manifest, bitmap: Uint8Array, tokens: unknown, sample: PrototypeSample, variant: string): Buffer {
  const { width, height } = sample.canvas
  const target = Buffer.alloc(width * height * 4)
  const colors = paletteColors(manifest)
  const background = manifest.palette.find((entry) => entry.name === sample.background)
  if (background !== undefined) fillRect(target, width, height, 0, 0, width, height, background.rgba)

  const tileImage = (tileId: string): ManifestImage | undefined => {
    const tile = manifest.tiles.find((item) => item.id === tileId)
    return tile === undefined ? undefined : manifest.images[tile.image]
  }
  sample.rows.forEach((row, rowIndex) => {
    for (let col = 0; col < row.length; col += 1) {
      const char = row[col] ?? sample.voidChar
      if (char === sample.voidChar) continue
      const image = tileImage(sample.legend[char] ?? '')
      if (image === undefined) continue
      blit(target, width, height, col * TILE_SIZE, rowIndex * TILE_SIZE, bitmap, manifest.canvas.width, image, colors, false)
    }
  })

  const anchor = manifest.character.frame.anchor ?? { x: 0, y: 0 }
  for (const character of sample.characters) {
    const frame = manifest.character.frames.find((item) => item.id === character.frame)
    if (frame === undefined) continue
    const indices = composeCharacterIndices(manifest, bitmap, character)
    const dimensions = resolveDimensions(manifest, character.botId)
    const characterPalette = characterColors(manifest, dimensions.skin ?? '', character.color)
    blit(
      target,
      width,
      height,
      character.x - anchor.x,
      character.y - anchor.y,
      indices,
      FRAME_WIDTH,
      { offset: 0, width: FRAME_WIDTH, height: FRAME_HEIGHT },
      characterPalette,
      false,
    )
  }

  const iconImage = (state: string): ManifestImage | undefined => {
    const icon = manifest.statusIcons.find((item) => item.state === state)
    return icon === undefined ? undefined : manifest.images[icon.image]
  }
  for (const icon of [...sample.icons, ...sample.legendIcons]) {
    const image = iconImage(icon.state)
    if (image === undefined) continue
    blit(target, width, height, icon.x, icon.y, bitmap, manifest.canvas.width, image, colors, false)
  }

  const segment = (id: string): ManifestImage | undefined => {
    const found = manifest.bubblePlate.segments.find((item) => item.id === id)
    return found === undefined ? undefined : manifest.images[found.image]
  }
  for (const bubble of sample.bubbles) {
    const left = segment('left')
    const middle = segment('middle')
    const right = segment('right')
    if (left === undefined || middle === undefined || right === undefined) continue
    let x = bubble.x
    for (const part of [left, ...Array.from({ length: bubble.middleRepeat }, () => middle), right]) {
      blit(target, width, height, x, bubble.y, bitmap, manifest.canvas.width, part, colors, false)
      x += part.width
    }
  }

  for (const block of sample.blocks) {
    const rgba = resolveThemeColor(tokens, sample, variant, block.themeColor)
    if (rgba === undefined) continue
    fillRect(target, width, height, block.x, block.y, block.width, block.height, rgba)
  }

  return target
}

/** 整数倍最近邻放大：不插值，因此不会产生抗锯齿或渐变的中间色。 */
export function upscaleRgba(rgba: Buffer, width: number, height: number, scale: number): Buffer {
  const out = Buffer.alloc(width * scale * height * scale * 4)
  for (let y = 0; y < height * scale; y += 1) {
    const sourceRow = Math.floor(y / scale)
    for (let x = 0; x < width * scale; x += 1) {
      const sourceCol = Math.floor(x / scale)
      const from = (sourceRow * width + sourceCol) * 4
      const to = (y * width * scale + x) * 4
      out[to] = rgba[from] ?? 0
      out[to + 1] = rgba[from + 1] ?? 0
      out[to + 2] = rgba[from + 2] ?? 0
      out[to + 3] = rgba[from + 3] ?? 0
    }
  }
  return out
}

function colorKey(rgba: Rgba): string {
  return rgba.join(',')
}

/** 允许色集合：帧清单调色板、帧清单 ramps、样例声明的主题令牌色。 */
export function allowedColorKeys(manifest: Manifest, tokens: unknown, sample: PrototypeSample, variant: string): Set<string> {
  const keys = new Set<string>()
  for (const entry of manifest.palette) keys.add(colorKey(entry.rgba))
  for (const ramp of Object.values(manifest.ramps.mainColorRamps)) {
    for (const hex of [ramp.base, ramp.shade, ramp.light]) keys.add(colorKey(parseHexColor(hex)))
  }
  for (const ramp of Object.values(manifest.ramps.skinRamps)) {
    for (const hex of [ramp.base, ramp.shade]) keys.add(colorKey(parseHexColor(hex)))
  }
  for (const role of sample.allowedThemeColors) {
    const rgba = resolveThemeColor(tokens, sample, variant, role)
    if (rgba !== undefined) keys.add(colorKey(rgba))
  }
  return keys
}

export function outputFileName(sample: PrototypeSample, variant: string): string {
  return `${sample.id}-${variant}.png`
}

/** 输出路径必须落在原型目录内：样例 id 与主题变体已由 checkSample 限成 kebab-case，这里再挡一层。 */
function outputPath(repoRoot: string, file: string): string {
  const dir = resolve(repoRoot, PROTOTYPE_DIR)
  const path = resolve(dir, file)
  if (!path.startsWith(dir + sep)) throw new Error(`原型图输出路径越界：${file}`)
  return path
}

/** 原型目录里的 PNG 必须恰好是样例声明的输出集合，防止残留的旧图被当成入库产物。 */
export function checkOutputSet(repoRoot: string, expected: Set<string>): string[] {
  const dir = join(repoRoot, PROTOTYPE_DIR)
  if (!existsSync(dir)) return [`${toPosix(PROTOTYPE_DIR)} 缺失`]
  const violations: string[] = []
  for (const name of readdirSync(dir)) {
    if (!name.endsWith('.png')) continue
    if (!expected.has(name)) violations.push(`${toPosix(join(PROTOTYPE_DIR, name))} 不在任何样例的输出集合里`)
  }
  return violations
}

/**
 * 遮挡断言：状态图标与说话气泡不得压住样例声明的不可遮挡瓦片，也不得压住小人帧；
 * 小人帧之间不得互相压住，小人帧也不得压住不可遮挡瓦片。
 */
export function checkOcclusion(sample: PrototypeSample, manifest: Manifest, label: string): string[] {
  const violations: string[] = []
  const guarded = new Set(Array.isArray(sample.unoccludableTiles) ? sample.unoccludableTiles : [])

  const tiles: { id: string; rect: Rect }[] = []
  if (Array.isArray(sample.rows) && isRecord(sample.legend) && typeof sample.voidChar === 'string') {
    sample.rows.forEach((row, rowIndex) => {
      if (typeof row !== 'string') return
      for (let col = 0; col < row.length; col += 1) {
        const char = row[col]
        if (char === undefined || char === sample.voidChar) continue
        const tileId = sample.legend[char]
        if (tileId === undefined || !guarded.has(tileId)) continue
        tiles.push({ id: tileId, rect: { x: col * TILE_SIZE, y: rowIndex * TILE_SIZE, width: TILE_SIZE, height: TILE_SIZE } })
      }
    })
  }

  const anchor = manifest.character?.frame?.anchor ?? { x: 0, y: 0 }
  const characters = (Array.isArray(sample.characters) ? sample.characters : [])
    .filter((character) => isRecord(character) && isInteger(character.x) && isInteger(character.y))
    .map((character) => ({
      id: String(character.botId),
      rect: { x: character.x - anchor.x, y: character.y - anchor.y, width: FRAME_WIDTH, height: FRAME_HEIGHT },
    }))

  const images: unknown = manifest.images
  const imageOf = (id: unknown): ManifestImage | undefined =>
    isRecord(images) && typeof id === 'string' && isRecord(images[id]) ? (images[id] as unknown as ManifestImage) : undefined

  const overlays: { kind: string; id: string; rect: Rect }[] = []
  for (const icon of [...(Array.isArray(sample.icons) ? sample.icons : []), ...(Array.isArray(sample.legendIcons) ? sample.legendIcons : [])]) {
    if (!isRecord(icon) || !isInteger(icon.x) || !isInteger(icon.y)) continue
    const entry = manifest.statusIcons?.find((item) => item.state === icon.state)
    const image = entry === undefined ? undefined : imageOf(entry.image)
    if (image === undefined) continue
    overlays.push({ kind: '状态图标', id: String(icon.state), rect: { x: icon.x, y: icon.y, width: image.width, height: image.height } })
  }
  const segments = manifest.bubblePlate?.segments ?? []
  for (const bubble of Array.isArray(sample.bubbles) ? sample.bubbles : []) {
    if (!isRecord(bubble) || !isInteger(bubble.x) || !isInteger(bubble.y) || !isInteger(bubble.middleRepeat)) continue
    const parts = ['left', ...Array.from({ length: bubble.middleRepeat }, () => 'middle'), 'right']
    let width = 0
    let height = 0
    let missing = false
    for (const id of parts) {
      const found = segments.find((item) => item.id === id)
      const image = found === undefined ? undefined : imageOf(found.image)
      if (image === undefined) {
        missing = true
        break
      }
      width += image.width
      height = image.height
    }
    if (missing) continue
    overlays.push({ kind: '说话气泡', id: String(bubble.botId ?? ''), rect: { x: bubble.x, y: bubble.y, width, height } })
  }

  const report = (what: string, a: string, b: string, area: { width: number; height: number }): void => {
    violations.push(`${label} 的${what}：${a} 与 ${b} 重叠 ${area.width}x${area.height}`)
  }
  for (const overlay of overlays) {
    for (const tile of tiles) {
      const area = overlapArea(overlay.rect, tile.rect)
      if (area !== undefined) report(`${overlay.kind}压住不可遮挡瓦片`, `${overlay.kind} ${overlay.id}`, `瓦片 ${tile.id}`, area)
    }
    for (const character of characters) {
      const area = overlapArea(overlay.rect, character.rect)
      if (area !== undefined) report(`${overlay.kind}压住小人`, `${overlay.kind} ${overlay.id}`, `小人 ${character.id}`, area)
    }
  }
  for (let index = 0; index < characters.length; index += 1) {
    const current = characters[index]
    if (current === undefined) continue
    for (let other = index + 1; other < characters.length; other += 1) {
      const next = characters[other]
      if (next === undefined) continue
      const area = overlapArea(current.rect, next.rect)
      if (area !== undefined) report('小人互相遮挡', `小人 ${current.id}`, `小人 ${next.id}`, area)
    }
    for (const tile of tiles) {
      const area = overlapArea(current.rect, tile.rect)
      if (area !== undefined) report('小人压住不可遮挡瓦片', `小人 ${current.id}`, `瓦片 ${tile.id}`, area)
    }
  }
  return violations
}

/** 样例结构与引用校验：位置一律来自样例，这里只断言引用到的瓦片、图标、姿态帧、变体与令牌真实存在。 */
export function checkSample(sample: PrototypeSample, manifest: Manifest, tokens: unknown, label: string): string[] {
  const violations: string[] = []
  if (!isRecord(sample)) return [`${label} 不是对象`]
  if (sample.schema !== SAMPLE_SCHEMA) violations.push(`${label} 的 schema 应为 ${SAMPLE_SCHEMA}`)
  if (typeof sample.id !== 'string' || sample.id.length === 0) violations.push(`${label} 缺少 id`)
  else if (!KEBAB_CASE.test(sample.id)) {
    violations.push(`${label} 的 id 必须是 kebab-case（小写字母、数字与连字符），它会拼进输出文件名`)
  }
  if (typeof sample.title !== 'string' || sample.title.length === 0) violations.push(`${label} 缺少 title`)
  if (typeof sample.origin !== 'string' || sample.origin.length === 0) violations.push(`${label} 缺少 origin`)

  const canvas = sample.canvas
  if (!isRecord(canvas) || !isInteger(canvas.width) || !isInteger(canvas.height) || canvas.width <= 0 || canvas.height <= 0) {
    violations.push(`${label} 的 canvas 必须是正整数宽高`)
    return violations
  }
  if (canvas.width % TILE_SIZE !== 0 || canvas.height % TILE_SIZE !== 0) {
    violations.push(`${label} 的 canvas 宽高必须是 ${TILE_SIZE} 的整数倍`)
  }
  if (!isInteger(sample.scale) || sample.scale <= 0) violations.push(`${label} 的 scale 必须是正整数`)

  const tileColumns = canvas.width / TILE_SIZE
  const tileRows = canvas.height / TILE_SIZE
  if (!Array.isArray(sample.rows) || sample.rows.length !== tileRows) {
    violations.push(`${label} 的 rows 行数必须是 ${tileRows}`)
  } else {
    sample.rows.forEach((row, index) => {
      if (typeof row !== 'string' || row.length !== tileColumns) {
        violations.push(`${label} 的 rows[${index}] 长度必须是 ${tileColumns}`)
      }
    })
  }
  if (typeof sample.voidChar !== 'string' || sample.voidChar.length !== 1) {
    violations.push(`${label} 的 voidChar 必须是单个字符`)
  }
  if (!isRecord(sample.legend)) {
    violations.push(`${label} 的 legend 必须是对象`)
  } else {
    for (const [char, tileId] of Object.entries(sample.legend)) {
      if (!manifest.tiles.some((tile) => tile.id === tileId)) {
        violations.push(`${label} 的 legend[${char}] 引用了帧清单里没有的瓦片 ${tileId}`)
      }
    }
    if (Array.isArray(sample.rows) && typeof sample.voidChar === 'string') {
      sample.rows.forEach((row, rowIndex) => {
        if (typeof row !== 'string') return
        for (const char of row) {
          if (char !== sample.voidChar && !(char in sample.legend)) {
            violations.push(`${label} 的 rows[${rowIndex}] 出现 legend 与 voidChar 之外的字符 ${char}`)
          }
        }
      })
    }
  }
  if (!manifest.palette.some((entry) => entry.name === sample.background)) {
    violations.push(`${label} 的 background 引用了调色板里没有的槽位名 ${sample.background}`)
  }

  const theme = sample.theme
  if (!isRecord(theme) || typeof theme.id !== 'string' || !Array.isArray(theme.variants) || theme.variants.length === 0) {
    violations.push(`${label} 的 theme 必须给出 id 与至少一个变体`)
  } else {
    for (const variant of theme.variants) {
      if (typeof variant !== 'string') {
        violations.push(`${label} 的 theme 变体 ${String(variant)} 必须是字符串`)
        continue
      }
      if (!KEBAB_CASE.test(variant)) {
        violations.push(`${label} 的 theme 变体 ${variant} 必须是 kebab-case（小写字母、数字与连字符），它会拼进输出文件名与令牌路径`)
      }
      if (!isRecord(readTokenPath(tokens, `themes.${theme.id}.${variant}`))) {
        violations.push(`${label} 的 theme 变体 ${variant} 在设计令牌里取不到`)
      }
    }
  }

  if (!Array.isArray(sample.allowedThemeColors) || sample.allowedThemeColors.length === 0) {
    violations.push(`${label} 的 allowedThemeColors 必须是非空数组`)
  } else if (isRecord(theme) && Array.isArray(theme.variants)) {
    for (const role of sample.allowedThemeColors) {
      for (const variant of theme.variants) {
        if (typeof variant !== 'string') continue
        if (resolveThemeColor(tokens, sample, variant, role) === undefined) {
          violations.push(`${label} 的 allowedThemeColors 角色 ${role} 在 ${variant} 变体下取不到色值`)
        }
      }
    }
  }

  const botIds = new Set<string>()
  if (!Array.isArray(sample.characters)) {
    violations.push(`${label} 的 characters 必须是数组`)
  } else {
    for (const character of sample.characters) {
      if (!isRecord(character)) {
        violations.push(`${label} 的 characters 含有非对象条目`)
        continue
      }
      const id = `${label} 的小人 ${String(character.botId)}`
      if (typeof character.botId !== 'string' || character.botId.length === 0) {
        violations.push(`${label} 的 characters 缺少 botId`)
        continue
      }
      if (botIds.has(character.botId)) violations.push(`${id} 的 botId 重复`)
      botIds.add(character.botId)
      if (!Object.prototype.hasOwnProperty.call(manifest.ramps.mainColorRamps, character.color)) {
        violations.push(`${id} 的 color 引用了 ramps 里没有的主色 ${String(character.color)}`)
      }
      if (!manifest.character.frames.some((frame) => frame.id === character.frame)) {
        violations.push(`${id} 的 frame 引用了帧清单里没有的姿态帧 ${String(character.frame)}`)
      }
      if (!isInteger(character.x) || !isInteger(character.y)) violations.push(`${id} 的 x 与 y 必须是整数`)
      else if (character.x < 0 || character.y < 0 || character.x >= canvas.width || character.y >= canvas.height) {
        violations.push(`${id} 的锚点超出画布`)
      }
      if (character.role !== undefined && typeof character.role !== 'string') violations.push(`${id} 的 role 必须是字符串`)
      if (character.capabilities !== undefined && !Array.isArray(character.capabilities)) {
        violations.push(`${id} 的 capabilities 必须是数组`)
      }
      if (character.mainBot !== undefined && typeof character.mainBot !== 'boolean') {
        violations.push(`${id} 的 mainBot 必须是布尔值`)
      }
    }
  }

  if (!Array.isArray(sample.icons)) {
    violations.push(`${label} 的 icons 必须是数组`)
  } else {
    for (const icon of sample.icons) {
      if (!isRecord(icon)) {
        violations.push(`${label} 的 icons 含有非对象条目`)
        continue
      }
      if (!manifest.statusIcons.some((item) => item.state === icon.state)) {
        violations.push(`${label} 的 icons 引用了帧清单里没有的状态 ${String(icon.state)}`)
      }
      if (!isInteger(icon.x) || !isInteger(icon.y)) violations.push(`${label} 的 icons 坐标必须是整数`)
    }
  }

  if (!Array.isArray(sample.legendIcons)) {
    violations.push(`${label} 的 legendIcons 必须是数组`)
  } else {
    const states = sample.legendIcons.map((icon) => (isRecord(icon) ? icon.state : undefined))
    for (const item of manifest.statusIcons) {
      if (!states.includes(item.state)) violations.push(`${label} 的 legendIcons 缺少状态 ${item.state}`)
    }
    if (sample.legendIcons.length !== manifest.statusIcons.length) {
      violations.push(`${label} 的 legendIcons 数量必须是 ${manifest.statusIcons.length}`)
    }
    for (const icon of sample.legendIcons) {
      if (isRecord(icon) && (!isInteger(icon.x) || !isInteger(icon.y))) {
        violations.push(`${label} 的 legendIcons 坐标必须是整数`)
      }
    }
  }

  if (!Array.isArray(sample.bubbles)) {
    violations.push(`${label} 的 bubbles 必须是数组`)
  } else {
    for (const bubble of sample.bubbles) {
      if (!isRecord(bubble)) {
        violations.push(`${label} 的 bubbles 含有非对象条目`)
        continue
      }
      if (!isInteger(bubble.middleRepeat) || bubble.middleRepeat < 0) {
        violations.push(`${label} 的 bubbles.middleRepeat 必须是非负整数`)
      }
      if (!isInteger(bubble.x) || !isInteger(bubble.y)) violations.push(`${label} 的 bubbles 坐标必须是整数`)
      if (bubble.botId !== undefined && !botIds.has(bubble.botId)) {
        violations.push(`${label} 的 bubbles 引用了不存在的 botId ${String(bubble.botId)}`)
      }
    }
  }

  if (!Array.isArray(sample.blocks)) {
    violations.push(`${label} 的 blocks 必须是数组`)
  } else {
    const allowed = Array.isArray(sample.allowedThemeColors) ? sample.allowedThemeColors : []
    for (const block of sample.blocks) {
      if (!isRecord(block)) {
        violations.push(`${label} 的 blocks 含有非对象条目`)
        continue
      }
      if (!allowed.includes(block.themeColor)) {
        violations.push(`${label} 的 blocks 引用了未登记的主题色角色 ${String(block.themeColor)}`)
      }
      if (!isInteger(block.x) || !isInteger(block.y) || !isInteger(block.width) || !isInteger(block.height)) {
        violations.push(`${label} 的 blocks 坐标与尺寸必须是整数`)
      } else if (block.width <= 0 || block.height <= 0) {
        violations.push(`${label} 的 blocks 宽高必须是正整数`)
      }
    }
  }

  if (!Array.isArray(sample.unoccludableTiles) || sample.unoccludableTiles.length === 0) {
    violations.push(`${label} 的 unoccludableTiles 必须是非空数组`)
  } else {
    for (const tileId of sample.unoccludableTiles) {
      if (typeof tileId !== 'string' || !manifest.tiles.some((tile) => tile.id === tileId)) {
        violations.push(`${label} 的 unoccludableTiles 引用了帧清单里没有的瓦片 ${String(tileId)}`)
      }
    }
  }

  violations.push(...checkOcclusion(sample, manifest, label))

  return violations
}

export interface RenderedSample {
  file: string
  rgba: Buffer
  width: number
  height: number
}

export function renderSample(manifest: Manifest, bitmap: Uint8Array, tokens: unknown, sample: PrototypeSample, variant: string): RenderedSample {
  const base = composeSample(manifest, bitmap, tokens, sample, variant)
  const { width, height } = sample.canvas
  return {
    file: outputFileName(sample, variant),
    rgba: upscaleRgba(base, width, height, sample.scale),
    width: width * sample.scale,
    height: height * sample.scale,
  }
}

async function encodePng(rgba: Buffer, width: number, height: number): Promise<Buffer> {
  const sharp = (await import('sharp')).default
  return sharp(rgba, { raw: { width, height, channels: 4 } })
    .png({ compressionLevel: 9, adaptiveFiltering: false })
    .toBuffer()
}

async function decodePng(path: string): Promise<{ rgba: Buffer; width: number; height: number }> {
  const sharp = (await import('sharp')).default
  const image = sharp(path).ensureAlpha()
  const { data, info } = await image.raw().toBuffer({ resolveWithObject: true })
  return { rgba: data, width: info.width, height: info.height }
}

function comparePixels(actual: Buffer, expected: Buffer, width: number, height: number): { count: number; first?: { x: number; y: number } } {
  let count = 0
  let first: { x: number; y: number } | undefined
  for (let index = 0; index < width * height; index += 1) {
    const at = index * 4
    if (
      actual[at] !== expected[at] ||
      actual[at + 1] !== expected[at + 1] ||
      actual[at + 2] !== expected[at + 2] ||
      actual[at + 3] !== expected[at + 3]
    ) {
      count += 1
      if (first === undefined) first = { x: index % width, y: Math.floor(index / width) }
    }
  }
  return { count, first }
}

function checkAllowedColors(rgba: Buffer, width: number, height: number, allowed: Set<string>, label: string): string[] {
  const violations: string[] = []
  let count = 0
  let first: { x: number; y: number; color: string } | undefined
  for (let index = 0; index < width * height; index += 1) {
    const at = index * 4
    const key = `${rgba[at] ?? 0},${rgba[at + 1] ?? 0},${rgba[at + 2] ?? 0},${rgba[at + 3] ?? 0}`
    if (allowed.has(key)) continue
    count += 1
    if (first === undefined) first = { x: index % width, y: Math.floor(index / width), color: key }
  }
  if (count > 0 && first !== undefined) {
    violations.push(`${label} 有 ${count} 个像素不在允许色集合内（首个在 x=${first.x}, y=${first.y}，颜色 ${first.color}）`)
  }
  return violations
}

/** 回归门禁：重新合成全部原型图并与入库 PNG 逐像素比较，同时断言放大倍数、允许色集合与遮挡。 */
export async function validate(repoRoot: string): Promise<string[]> {
  const violations: string[] = []
  let manifest: Manifest
  let bitmap: Uint8Array
  let tokens: unknown
  try {
    manifest = loadManifest(repoRoot)
    bitmap = loadBitmap(repoRoot)
    tokens = loadTokens(repoRoot)
  } catch (error) {
    return [(error as Error).message]
  }

  violations.push(...checkDerivation(manifest), ...checkManifestImages(manifest))
  const expectedFiles = new Set<string>()

  for (const file of SAMPLE_FILES) {
    const label = toPosix(join(PROTOTYPE_DIR, file))
    const { sample, violations: fileViolations } = readSampleFile(repoRoot, file)
    violations.push(...fileViolations)
    if (sample === undefined) continue
    violations.push(...checkSample(sample, manifest, tokens, label))
    if (!isRecord(sample.canvas) || !isInteger(sample.scale) || sample.scale <= 0) continue
    if (!isRecord(sample.theme) || !Array.isArray(sample.theme.variants)) continue

    for (const variant of sample.theme.variants) {
      if (typeof variant !== 'string') continue
      const rendered = renderSample(manifest, bitmap, tokens, sample, variant)
      const outputLabel = toPosix(join(PROTOTYPE_DIR, rendered.file))
      expectedFiles.add(rendered.file)
      let path: string
      try {
        path = outputPath(repoRoot, rendered.file)
      } catch (error) {
        violations.push((error as Error).message)
        continue
      }
      if (!existsSync(path)) {
        violations.push(`${outputLabel} 缺失：先用 --write 生成`)
        continue
      }
      const decoded = await decodePng(path)
      if (decoded.width !== rendered.width || decoded.height !== rendered.height) {
        violations.push(`${outputLabel} 尺寸是 ${decoded.width}x${decoded.height}，应为 ${rendered.width}x${rendered.height}`)
        continue
      }
      const diff = comparePixels(decoded.rgba, rendered.rgba, rendered.width, rendered.height)
      if (diff.count > 0 && diff.first !== undefined) {
        violations.push(
          `${outputLabel} 与重新合成结果有 ${diff.count} 个像素不一致（首个在 x=${diff.first.x}, y=${diff.first.y}）`,
        )
      }
      violations.push(...checkAllowedColors(decoded.rgba, rendered.width, rendered.height, allowedColorKeys(manifest, tokens, sample, variant), outputLabel))
    }
  }

  violations.push(...checkOutputSet(repoRoot, expectedFiles))
  return capViolations(violations)
}

export async function main(repoRoot: string, write: boolean): Promise<number> {
  if (write) {
    let manifest: Manifest
    let bitmap: Uint8Array
    let tokens: unknown
    try {
      manifest = loadManifest(repoRoot)
      bitmap = loadBitmap(repoRoot)
      tokens = loadTokens(repoRoot)
    } catch (error) {
      process.stderr.write(`原型图生成失败：\n  - ${(error as Error).message}\n`)
      return 1
    }

    // 写入模式先跑完与校验模式相同的断言：任一违例都不写盘，避免把不合规的图入库。
    const violations: string[] = [...checkDerivation(manifest), ...checkManifestImages(manifest)]
    const pending: { path: string; label: string; rendered: RenderedSample }[] = []
    for (const file of SAMPLE_FILES) {
      const label = toPosix(join(PROTOTYPE_DIR, file))
      const { sample, violations: fileViolations } = readSampleFile(repoRoot, file)
      violations.push(...fileViolations)
      if (sample === undefined) continue
      violations.push(...checkSample(sample, manifest, tokens, label))
      if (!isRecord(sample.canvas) || !isInteger(sample.scale) || sample.scale <= 0) continue
      if (!isRecord(sample.theme) || !Array.isArray(sample.theme.variants)) continue
      for (const variant of sample.theme.variants) {
        if (typeof variant !== 'string') continue
        const rendered = renderSample(manifest, bitmap, tokens, sample, variant)
        const outputLabel = toPosix(join(PROTOTYPE_DIR, rendered.file))
        violations.push(
          ...checkAllowedColors(rendered.rgba, rendered.width, rendered.height, allowedColorKeys(manifest, tokens, sample, variant), outputLabel),
        )
        try {
          pending.push({ path: outputPath(repoRoot, rendered.file), label: outputLabel, rendered })
        } catch (error) {
          violations.push((error as Error).message)
        }
      }
    }

    if (violations.length > 0) {
      process.stderr.write(`原型图生成失败（${violations.length} 处）：\n${capViolations(violations).map((item) => `  - ${item}`).join('\n')}\n`)
      return 1
    }

    const written: string[] = []
    for (const item of pending) {
      writeFileSync(item.path, await encodePng(item.rendered.rgba, item.rendered.width, item.rendered.height))
      written.push(item.label)
    }
    process.stdout.write(`已写入 ${written.join('、')}\n`)
    return 0
  }

  const violations = await validate(repoRoot)
  if (violations.length > 0) {
    process.stderr.write(`原型图校验失败（${violations.length} 处）：\n${violations.map((item) => `  - ${item}`).join('\n')}\n`)
    return 1
  }
  process.stdout.write('原型图校验通过\n')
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
      process.stderr.write(`原型图流水线出错：${(error as Error).message}\n`)
      process.exit(1)
    },
  )
}
