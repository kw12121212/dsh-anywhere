/**
 * 像素图集的直读（tech/pixel-assets 的 pixel-clients-read-raw-only）。
 *
 * 只读调色板索引的原始位图（每像素 1 字节）与帧清单 JSON，不解码 PNG。
 * 帧清单自带各端合成所需的全部算法参数：这里只读取它登记的取值，遇到实现没支持的取值一律报错，
 * 不退回硬编码的等价实现（pixel-manifest-rule-fields-consumed）。调用方读入文件后交给 parseAtlas，
 * 本模块不读文件系统，不依赖 DOM、Electron API 与 node 模块。
 */

import { asArray, asInteger, asObject, nonEmptyString, stringList } from './json'

/** 帧清单缺失、结构畸形、引用落空，或登记了实现没支持的取值时抛出。 */
export class AtlasError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AtlasError'
  }
}

type UnknownObject = { [key: string]: unknown }

export interface Rgba {
  readonly r: number
  readonly g: number
  readonly b: number
  readonly a: number
}

export interface Point {
  readonly x: number
  readonly y: number
}

/** 帧清单登记的一个图像条目：在画布上的位置与在原始位图里的起始下标。 */
export interface AtlasImage {
  readonly id: string
  readonly kind: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
  readonly offset: number
  readonly anchor: Point
}

export interface PaletteEntry {
  readonly index: number
  readonly name: string
  readonly rgba: Rgba
}

export interface Tile {
  readonly id: string
  readonly name: string
  readonly image: string
}

export interface StatusIcon {
  readonly id: string
  readonly name: string
  readonly state: string
  readonly colorSlot: string
  readonly image: string
}

export interface Badge {
  readonly id: string
  readonly name: string
  readonly colorSlot: string
  readonly image: string
}

/** 叠层槽位的显示条件：要求服装为某个变体，或要求确有道具。 */
export interface SlotRequirement {
  readonly outfit?: string
  readonly prop?: true
}

export interface LayoutSlot {
  readonly slot: string
  readonly part: string
  readonly dx: number
  readonly dy: number
  readonly requires: SlotRequirement | null
}

export interface CharacterFrame {
  readonly id: string
  readonly anim: string
  readonly dir: string
  readonly index: number
  readonly layout: string
  readonly flip: boolean
  readonly showProp: boolean
  readonly bob: number
  readonly resolvedDir: string
}

export interface MainColorRamp {
  readonly base: string
  readonly shade: string
  readonly light: string
}

export interface SkinRamp {
  readonly base: string
  readonly shade: string
}

/** 保留槽位与色阶：外观替换调色板色时只按这里的登记进行。 */
export interface AtlasRamps {
  readonly mainColorRamps: Readonly<Record<string, MainColorRamp>>
  readonly skinRamps: Readonly<Record<string, SkinRamp>>
  readonly defaultMainColor: string
  readonly reservedSlots: Readonly<Record<string, number>>
}

export interface KeywordRule {
  readonly keywords: readonly string[]
  readonly variant: string
}

/** 外观派生规则（帧清单 character.derivation）。 */
export interface AtlasDerivation {
  readonly hash: { readonly algorithm: string; readonly encoding: string; readonly offsetUnit: string }
  readonly dimensions: Readonly<Record<string, { readonly offset: number; readonly bits: number; readonly reduce: string; readonly variants: readonly string[] }>>
  readonly outfit: { readonly from: string; readonly match: string; readonly rules: readonly KeywordRule[]; readonly fallback: string }
  readonly prop: { readonly from: string; readonly match: string; readonly rules: readonly KeywordRule[]; readonly fallback: string | null }
  readonly mainBot: { readonly from: string; readonly match: string; readonly outfit: string; readonly prop: string | null }
  /** 玩家化身的固定专属造型（pixel-office-player-avatar）：发型/肤色/体型以本机种子派生，服装与道具取固定值。 */
  readonly avatar: { readonly seedFrom: string; readonly outfit: string; readonly prop: string | null }
  readonly stateAnims: Readonly<Record<string, string>>
}

/** 环境生物母版（pixel-office-ambient-actors）：一个物种的帧尺寸、站立基点与两帧图像的 id。 */
export interface AmbientSprite {
  readonly id: string
  readonly name: string
  readonly width: number
  readonly height: number
  readonly anchor: Point
  readonly frames: readonly string[]
}

export interface Atlas {
  readonly canvas: { readonly width: number; readonly height: number }
  readonly palette: readonly PaletteEntry[]
  readonly paletteByName: ReadonlyMap<string, PaletteEntry>
  readonly images: ReadonlyMap<string, AtlasImage>
  readonly tiles: readonly Tile[]
  /** 环境生物帧表（frames.json 的 ambient），按物种 id 升序。 */
  readonly ambient: readonly AmbientSprite[]
  readonly statusIcons: readonly StatusIcon[]
  readonly badges: readonly Badge[]
  /** 小人帧的尺寸与锚点。 */
  readonly characterFrame: { readonly width: number; readonly height: number; readonly anchor: Point }
  /** 布局名到叠层槽位列表。 */
  readonly layouts: ReadonlyMap<string, readonly LayoutSlot[]>
  readonly frames: readonly CharacterFrame[]
  readonly ramps: AtlasRamps
  readonly derivation: AtlasDerivation
  /** 原始位图，每像素 1 字节的调色板下标，0 为透明。 */
  readonly bitmap: Uint8Array
}

const TRANSPARENT: Rgba = { r: 0, g: 0, b: 0, a: 0 }

function fail(what: string): never {
  throw new AtlasError(`帧清单的 ${what} 缺失或类型不符`)
}

/** 取对象的一个键；键缺失时抛错。显式的 null 原样返回，由调用方决定是否允许。 */
function value(object: UnknownObject, key: string, what: string): unknown {
  if (!(key in object)) fail(what)
  return object[key]
}

function child(object: UnknownObject, key: string, what: string): UnknownObject {
  const nested = asObject(value(object, key, what))
  if (nested === null) fail(what)
  return nested
}

function text(object: UnknownObject, key: string, what: string): string {
  const field = nonEmptyString(value(object, key, what))
  if (field === null) fail(what)
  return field
}

function integer(object: UnknownObject, key: string, what: string, min: number): number {
  const field = asInteger(value(object, key, what))
  if (field === null || field < min) fail(what)
  return field
}

function flag(object: UnknownObject, key: string, what: string): boolean {
  const field = value(object, key, what)
  if (typeof field !== 'boolean') fail(what)
  return field
}

function arrayField(object: UnknownObject, key: string, what: string): readonly unknown[] {
  const field = asArray(value(object, key, what))
  if (field === null) fail(what)
  return field
}

/** 逐项解析数组；序号进到报错位置里。 */
function parseList<T>(items: readonly unknown[], what: string, parse: (item: UnknownObject, label: string) => T): readonly T[] {
  return items.map((item, position) => {
    const object = asObject(item)
    const label = `${what}[${position}]`
    if (object === null) fail(label)
    return parse(object, label)
  })
}

function point(object: UnknownObject, what: string): Point {
  return { x: integer(object, 'x', `${what}.x`, 0), y: integer(object, 'y', `${what}.y`, 0) }
}

function parseKeywordRules(items: readonly unknown[], what: string): readonly KeywordRule[] {
  return parseList(items, what, (rule, label) => {
    const keywords = stringList(value(rule, 'keywords', `${label}.keywords`))
    if (keywords.length === 0) fail(`${label}.keywords`)
    return { keywords, variant: text(rule, 'variant', `${label}.variant`) }
  })
}

/** 可以为 null 的字符串字段：缺失报错，显式 null 原样返回。 */
function optionalText(object: UnknownObject, key: string, what: string): string | null {
  const field = value(object, key, what)
  if (field === null) return null
  const text = nonEmptyString(field)
  if (text === null) fail(what)
  return text
}

function parseDerivation(raw: unknown): AtlasDerivation {
  const root = asObject(raw)
  const what = 'character.derivation'
  if (root === null) fail(what)
  const hash = child(root, 'hash', `${what}.hash`)
  const dimensionsValue = child(root, 'dimensions', `${what}.dimensions`)
  const dimensions: Record<string, { offset: number; bits: number; reduce: string; variants: readonly string[] }> = {}
  for (const name of Object.keys(dimensionsValue)) {
    const dimension = child(dimensionsValue, name, `${what}.dimensions.${name}`)
    const variants = stringList(value(dimension, 'variants', `${what}.dimensions.${name}.variants`))
    if (variants.length === 0) fail(`${what}.dimensions.${name}.variants`)
    dimensions[name] = {
      offset: integer(dimension, 'offset', `${what}.dimensions.${name}.offset`, 0),
      bits: integer(dimension, 'bits', `${what}.dimensions.${name}.bits`, 1),
      reduce: text(dimension, 'reduce', `${what}.dimensions.${name}.reduce`),
      variants
    }
  }
  const outfit = child(root, 'outfit', `${what}.outfit`)
  const prop = child(root, 'prop', `${what}.prop`)
  const mainBot = child(root, 'mainBot', `${what}.mainBot`)
  const avatar = child(root, 'avatar', `${what}.avatar`)
  const stateAnimsValue = child(root, 'stateAnims', `${what}.stateAnims`)
  const stateAnims: Record<string, string> = {}
  for (const status of Object.keys(stateAnimsValue)) stateAnims[status] = text(stateAnimsValue, status, `${what}.stateAnims.${status}`)
  return {
    hash: {
      algorithm: text(hash, 'algorithm', `${what}.hash.algorithm`),
      encoding: text(hash, 'encoding', `${what}.hash.encoding`),
      offsetUnit: text(hash, 'offsetUnit', `${what}.hash.offsetUnit`)
    },
    dimensions,
    outfit: {
      from: text(outfit, 'from', `${what}.outfit.from`),
      match: text(outfit, 'match', `${what}.outfit.match`),
      rules: parseKeywordRules(arrayField(outfit, 'rules', `${what}.outfit.rules`), `${what}.outfit.rules`),
      fallback: text(outfit, 'fallback', `${what}.outfit.fallback`)
    },
    prop: {
      from: text(prop, 'from', `${what}.prop.from`),
      match: text(prop, 'match', `${what}.prop.match`),
      rules: parseKeywordRules(arrayField(prop, 'rules', `${what}.prop.rules`), `${what}.prop.rules`),
      fallback: optionalText(prop, 'fallback', `${what}.prop.fallback`)
    },
    mainBot: {
      from: text(mainBot, 'from', `${what}.mainBot.from`),
      match: text(mainBot, 'match', `${what}.mainBot.match`),
      outfit: text(mainBot, 'outfit', `${what}.mainBot.outfit`),
      prop: optionalText(mainBot, 'prop', `${what}.mainBot.prop`)
    },
    avatar: {
      seedFrom: text(avatar, 'seedFrom', `${what}.avatar.seedFrom`),
      outfit: text(avatar, 'outfit', `${what}.avatar.outfit`),
      prop: optionalText(avatar, 'prop', `${what}.avatar.prop`)
    },
    stateAnims
  }
}

function parseRamps(raw: unknown): AtlasRamps {
  const root = asObject(raw)
  const what = 'ramps'
  if (root === null) fail(what)
  const mainColorRampsValue = child(root, 'mainColorRamps', `${what}.mainColorRamps`)
  const mainColorRamps: Record<string, MainColorRamp> = {}
  for (const name of Object.keys(mainColorRampsValue)) {
    const ramp = child(mainColorRampsValue, name, `${what}.mainColorRamps.${name}`)
    mainColorRamps[name] = {
      base: text(ramp, 'base', `${what}.mainColorRamps.${name}.base`),
      shade: text(ramp, 'shade', `${what}.mainColorRamps.${name}.shade`),
      light: text(ramp, 'light', `${what}.mainColorRamps.${name}.light`)
    }
  }
  const skinRampsValue = child(root, 'skinRamps', `${what}.skinRamps`)
  const skinRamps: Record<string, SkinRamp> = {}
  for (const name of Object.keys(skinRampsValue)) {
    const skin = child(skinRampsValue, name, `${what}.skinRamps.${name}`)
    skinRamps[name] = { base: text(skin, 'base', `${what}.skinRamps.${name}.base`), shade: text(skin, 'shade', `${what}.skinRamps.${name}.shade`) }
  }
  const reservedSlotsValue = child(root, 'reservedSlots', `${what}.reservedSlots`)
  const reservedSlots: Record<string, number> = {}
  for (const name of Object.keys(reservedSlotsValue)) reservedSlots[name] = integer(reservedSlotsValue, name, `${what}.reservedSlots.${name}`, 0)
  return {
    mainColorRamps,
    skinRamps,
    defaultMainColor: text(root, 'defaultMainColor', `${what}.defaultMainColor`),
    reservedSlots
  }
}

/** 断言帧清单登记的取值是本实现支持的；清单换了取值而实现没跟上时是硬失败。 */
function supported(actual: string, expected: string, what: string): void {
  if (actual !== expected) throw new AtlasError(`帧清单的 ${what} 取值为 ${actual}，实现只支持 ${expected}`)
}

/**
 * 叠层槽位的 part 模板解析后必须直接命中图像条目（pixel-manifest-part-ids-resolvable）：
 * 占位符只能取帧清单登记的取值，每一种取值组合都必须存在对应的图像。
 */
function validateSlotParts(
  layouts: ReadonlyMap<string, readonly LayoutSlot[]>,
  images: ReadonlyMap<string, AtlasImage>,
  derivation: AtlasDerivation
): void {
  const outfitVariants = [...derivation.outfit.rules.map((rule) => rule.variant), derivation.outfit.fallback, derivation.mainBot.outfit]
  const propVariants = [...derivation.prop.rules.map((rule) => rule.variant)]
  if (derivation.mainBot.prop !== null) propVariants.push(derivation.mainBot.prop)
  const choices = new Map<string, readonly string[]>([
    ['dir', [...layouts.keys()]],
    ['hair', derivation.dimensions.hair?.variants ?? []],
    ['body', derivation.dimensions.body?.variants ?? []],
    ['outfit', outfitVariants],
    ['prop', propVariants]
  ])
  for (const [dir, slots] of layouts) {
    for (const slot of slots) {
      const names = [...slot.part.matchAll(/\{([a-z]+)\}/g)].map((match) => match[1] as string)
      let expanded = [slot.part]
      for (const name of names) {
        const options = choices.get(name)
        if (options === undefined || options.length === 0) throw new AtlasError(`叠层槽位 ${dir}.${slot.slot} 的占位符 {${name}} 没有可取的登记值`)
        expanded = expanded.flatMap((template) => options.map((option) => template.replace(`{${name}}`, option)))
      }
      for (const part of expanded) {
        if (!images.has(part)) throw new AtlasError(`布局 ${dir} 的槽位 ${slot.slot} 解析出帧清单没有登记的图像 ${part}`)
      }
    }
  }
}

/**
 * 解析帧清单与原始位图。字节数必须等于画布宽乘高，图像条目必须落在位图范围内，
 * 状态图标、瓦片与叠层槽位引用的图像和色槽必须存在，算法取值必须是实现支持的，否则抛错。
 */
export function parseAtlas(frames: unknown, atlasBin: Uint8Array): Atlas {
  const root = asObject(frames)
  if (root === null) fail('根对象')
  const canvas = child(root, 'canvas', 'canvas')
  const width = integer(canvas, 'width', 'canvas.width', 1)
  const height = integer(canvas, 'height', 'canvas.height', 1)
  if (atlasBin.length !== width * height) {
    throw new AtlasError(`atlas.bin 有 ${atlasBin.length} 字节，画布 ${width} 乘 ${height} 应为 ${width * height} 字节`)
  }

  const palette: PaletteEntry[] = []
  const paletteByName = new Map<string, PaletteEntry>()
  parseList(arrayField(root, 'palette', 'palette'), 'palette', (entry, label) => {
    const name = text(entry, 'name', `${label}.name`)
    const channels = arrayField(entry, 'rgba', `${label}.rgba`).map((channel) => integer({ channel }, 'channel', `${label}.rgba`, 0))
    const index = integer(entry, 'index', `${label}.index`, 0)
    if (channels.length !== 4) fail(`${label}.rgba`)
    if (index !== palette.length || paletteByName.has(name)) fail(`${label} 的 index`)
    const record: PaletteEntry = { index, name, rgba: { r: channels[0] as number, g: channels[1] as number, b: channels[2] as number, a: channels[3] as number } }
    palette.push(record)
    paletteByName.set(name, record)
    return record
  })

  const imagesValue = child(root, 'images', 'images')
  const images = new Map<string, AtlasImage>()
  for (const id of Object.keys(imagesValue)) {
    const image = child(imagesValue, id, `images.${id}`)
    const record: AtlasImage = {
      id,
      kind: text(image, 'kind', `images.${id}.kind`),
      x: integer(image, 'x', `images.${id}.x`, 0),
      y: integer(image, 'y', `images.${id}.y`, 0),
      width: integer(image, 'width', `images.${id}.width`, 1),
      height: integer(image, 'height', `images.${id}.height`, 1),
      offset: integer(image, 'offset', `images.${id}.offset`, 0),
      anchor: point(child(image, 'anchor', `images.${id}.anchor`), `images.${id}.anchor`)
    }
    if (record.offset + record.width * record.height > atlasBin.length) throw new AtlasError(`帧清单的图像 ${id} 超出原始位图范围`)
    images.set(id, record)
  }

  const tiles = parseList<Tile>(arrayField(root, 'tiles', 'tiles'), 'tiles', (tile, label) => ({
    id: text(tile, 'id', `${label}.id`),
    name: text(tile, 'name', `${label}.name`),
    image: text(tile, 'image', `${label}.image`)
  }))
  for (const tile of tiles) {
    if (!images.has(tile.image)) throw new AtlasError(`帧清单的瓦片 ${tile.id} 引用了没有登记的图像 ${tile.image}`)
  }

  /** 带色槽的图像引用（状态图标与角标共有的四个字段）：图像与色槽都必须已登记。 */
  const colored = (item: UnknownObject, label: string, what: string): Badge => {
    const record = {
      id: text(item, 'id', `${label}.id`),
      name: text(item, 'name', `${label}.name`),
      colorSlot: text(item, 'colorSlot', `${label}.colorSlot`),
      image: text(item, 'image', `${label}.image`)
    }
    if (!images.has(record.image)) throw new AtlasError(`帧清单的${what} ${record.id} 引用了没有登记的图像 ${record.image}`)
    if (!paletteByName.has(record.colorSlot)) throw new AtlasError(`帧清单的${what} ${record.id} 引用了没有登记的调色板色槽 ${record.colorSlot}`)
    return record
  }
  const statusIcons = parseList<StatusIcon>(arrayField(root, 'statusIcons', 'statusIcons'), 'statusIcons', (item, label) => ({
    ...colored(item, label, '状态图标'),
    state: text(item, 'state', `${label}.state`)
  }))
  const badges = parseList<Badge>(arrayField(root, 'badges', 'badges'), 'badges', (item, label) => colored(item, label, '角标'))
  const ambient = parseList<AmbientSprite>(arrayField(root, 'ambient', 'ambient'), 'ambient', (item, label) => {
    const rawFrames = item['frames']
    if (!Array.isArray(rawFrames)) throw new AtlasError(`帧清单的环境生物 ${label} 缺少 frames 数组`)
    const frames = rawFrames.map((frame, index) => {
      if (typeof frame !== 'string') throw new AtlasError(`帧清单的环境生物 ${label} 第 ${index} 帧不是字符串`)
      if (!images.has(frame)) throw new AtlasError(`帧清单的环境生物 ${label} 引用了没有登记的图像 ${frame}`)
      return frame
    })
    return {
      id: text(item, 'id', `${label}.id`),
      name: text(item, 'name', `${label}.name`),
      width: integer(item, 'width', `${label}.width`, 1),
      height: integer(item, 'height', `${label}.height`, 1),
      anchor: point(child(item, 'anchor', `${label}.anchor`), `${label}.anchor`),
      frames
    }
  })

  const character = child(root, 'character', 'character')
  const frame = child(character, 'frame', 'character.frame')
  const characterFrame = {
    width: integer(frame, 'width', 'character.frame.width', 1),
    height: integer(frame, 'height', 'character.frame.height', 1),
    anchor: point(child(frame, 'anchor', 'character.frame.anchor'), 'character.frame.anchor')
  }
  const layoutsValue = child(character, 'layouts', 'character.layouts')
  const layouts = new Map<string, readonly LayoutSlot[]>()
  for (const dir of Object.keys(layoutsValue)) {
    layouts.set(
      dir,
      parseList<LayoutSlot>(arrayField(layoutsValue, dir, `character.layouts.${dir}`), `character.layouts.${dir}`, (slot, label) => {
        // requires 可省略：没有显示条件的槽位一律叠放。
        const requirement = 'requires' in slot ? slot.requires : null
        if (requirement !== null && asObject(requirement) === null) fail(`${label}.requires`)
        return {
          slot: text(slot, 'slot', `${label}.slot`),
          part: text(slot, 'part', `${label}.part`),
          dx: integer(slot, 'dx', `${label}.dx`, 0),
          dy: integer(slot, 'dy', `${label}.dy`, 0),
          requires: requirement === null ? null : { ...asObject(requirement) }
        }
      })
    )
  }
  const characterFrames = parseList<CharacterFrame>(arrayField(character, 'frames', 'character.frames'), 'character.frames', (item, label) => ({
    id: text(item, 'id', `${label}.id`),
    anim: text(item, 'anim', `${label}.anim`),
    dir: text(item, 'dir', `${label}.dir`),
    index: integer(item, 'index', `${label}.index`, 0),
    layout: text(item, 'layout', `${label}.layout`),
    flip: flag(item, 'flip', `${label}.flip`),
    showProp: flag(item, 'showProp', `${label}.showProp`),
    // 整体起伏可为负（上浮），所以不限下界；deltas 由渲染时按槽位读取，这里不解析。
    bob: integer(item, 'bob', `${label}.bob`, Number.NEGATIVE_INFINITY),
    resolvedDir: text(item, 'resolvedDir', `${label}.resolvedDir`)
  }))
  const frameIds = new Set<string>()
  for (const item of characterFrames) {
    if (frameIds.has(item.id)) throw new AtlasError(`帧清单的姿态帧 id 重复：${item.id}`)
    if (!layouts.has(item.layout)) throw new AtlasError(`帧清单的姿态帧 ${item.id} 引用了没有登记的布局 ${item.layout}`)
    frameIds.add(item.id)
  }

  const derivation = parseDerivation(value(character, 'derivation', 'character.derivation'))
  supported(derivation.hash.algorithm, 'fnv1a32', 'character.derivation.hash.algorithm')
  supported(derivation.hash.encoding, 'utf8', 'character.derivation.hash.encoding')
  supported(derivation.hash.offsetUnit, 'bit', 'character.derivation.hash.offsetUnit')
  for (const name of Object.keys(derivation.dimensions)) supported(derivation.dimensions[name].reduce, 'modulo', `character.derivation.dimensions.${name}.reduce`)
  supported(derivation.outfit.from, 'role', 'character.derivation.outfit.from')
  supported(derivation.outfit.match, 'keyword-contains', 'character.derivation.outfit.match')
  supported(derivation.prop.from, 'capabilities', 'character.derivation.prop.from')
  supported(derivation.prop.match, 'keyword-contains', 'character.derivation.prop.match')
  supported(derivation.mainBot.from, 'state.mainBotIds', 'character.derivation.mainBot.from')
  supported(derivation.mainBot.match, 'id-equals', 'character.derivation.mainBot.match')
  // 玩家化身的固定专属造型：种子只认本机 avatarSeed；服装与道具只取登记过的变体（或不变道具）。
  supported(derivation.avatar.seedFrom, 'local.avatarSeed', 'character.derivation.avatar.seedFrom')
  const outfitVariants = [...derivation.outfit.rules.map((rule) => rule.variant), derivation.outfit.fallback, derivation.mainBot.outfit]
  if (!outfitVariants.includes(derivation.avatar.outfit)) throw new AtlasError(`帧清单的 character.derivation.avatar.outfit 取值为 ${derivation.avatar.outfit}，不在登记的服装变体里`)
  const propVariants = [...derivation.prop.rules.map((rule) => rule.variant), ...(derivation.mainBot.prop === null ? [] : [derivation.mainBot.prop])]
  if (derivation.avatar.prop !== null && !propVariants.includes(derivation.avatar.prop)) throw new AtlasError(`帧清单的 character.derivation.avatar.prop 取值为 ${derivation.avatar.prop}，不是登记的道具变体也不是 null`)
  const anims = new Set(characterFrames.map((item) => item.anim))
  for (const [status, anim] of Object.entries(derivation.stateAnims)) {
    if (!anims.has(anim)) throw new AtlasError(`帧清单的 stateAnims 把 ${status} 映射到没有姿态帧的动作 ${anim}`)
  }
  validateSlotParts(layouts, images, derivation)

  return {
    canvas: { width, height },
    palette,
    paletteByName,
    images,
    tiles,
    ambient,
    statusIcons,
    badges,
    characterFrame,
    layouts,
    frames: characterFrames,
    ramps: parseRamps(value(root, 'ramps', 'ramps')),
    derivation,
    bitmap: atlasBin
  }
}

/** 读原始位图的一个调色板下标；越界读作透明。 */
export function indexAt(atlas: Atlas, image: AtlasImage, col: number, row: number): number {
  if (col < 0 || row < 0 || col >= image.width || row >= image.height) return 0
  return atlas.bitmap[image.offset + row * atlas.canvas.width + col] ?? 0
}

/** 按图像条目取出整幅调色板索引位图（宽乘高，按行排列）。 */
export function readImageIndices(atlas: Atlas, image: AtlasImage): Uint8Array {
  const indices = new Uint8Array(image.width * image.height)
  for (let row = 0; row < image.height; row++) {
    for (let col = 0; col < image.width; col++) indices[row * image.width + col] = indexAt(atlas, image, col, row)
  }
  return indices
}

/** 按调色板解析一个下标的 rgba；下标超出调色板读作透明。 */
export function resolveRgba(atlas: Atlas, index: number): Rgba {
  return atlas.palette[index]?.rgba ?? TRANSPARENT
}

/** 某动作的全部姿态帧，按 index 升序。 */
export function framesOfAnim(atlas: Atlas, anim: string): readonly CharacterFrame[] {
  return atlas.frames.filter((frame) => frame.anim === anim).sort((a, b) => a.index - b.index)
}

/** 状态到动作的映射（帧清单的 stateAnims）；清单没有登记该状态时为 null。 */
export function animForStatus(atlas: Atlas, status: string): string | null {
  return atlas.derivation.stateAnims[status] ?? null
}

/** 某状态的状态图标；清单没有登记该状态时为 null。 */
export function statusIcon(atlas: Atlas, state: string): StatusIcon | null {
  return atlas.statusIcons.find((icon) => icon.state === state) ?? null
}

/** 某瓦片的图像条目；清单没有登记该瓦片时为 null。 */
export function tileImage(atlas: Atlas, tileId: string): AtlasImage | null {
  const tile = atlas.tiles.find((item) => item.id === tileId)
  return tile === undefined ? null : (atlas.images.get(tile.image) ?? null)
}
