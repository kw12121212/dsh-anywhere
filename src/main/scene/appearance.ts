/**
 * 小人的外观派生与保留槽位的调色板替换（model-appearance-from-atlas）。
 *
 * 外观一律按帧清单的 derivation 派生，场景规格不重复定义。哈希算法、编码、各维度的位段与归约、
 * 服装与道具的来源与匹配方式都读帧清单登记的取值；parseAtlas 已经拒绝过实现没支持的取值，
 * 这里再核一次，清单换了取值而绕过解析时同样是硬失败（pixel-manifest-rule-fields-consumed）。
 * 不依赖 DOM、Electron API 与 node 模块。
 */

import { type Rgba, AtlasError, type Atlas, type AtlasDerivation, type AtlasRamps } from './atlas'

export interface Appearance {
  readonly hair: string
  readonly skin: string
  readonly body: string
  readonly outfit: string
  readonly prop: string | null
}

const FNV_OFFSET_BASIS = 0x811c9dc5
const FNV_PRIME = 0x01000193

/** FNV-1a 32 位：对 UTF-8 字节逐个异或后乘以 FNV 素数，按 32 位无符号回绕。 */
export function fnv1a32(text: string): number {
  let hash = FNV_OFFSET_BASIS
  for (const byte of new TextEncoder().encode(text)) {
    hash ^= byte
    hash = Math.imul(hash, FNV_PRIME) >>> 0
  }
  return hash >>> 0
}

function supported(actual: string, expected: string, what: string): void {
  if (actual !== expected) throw new AtlasError(`帧清单的 ${what} 取值为 ${actual}，实现只支持 ${expected}`)
}

function dimensionVariant(derivation: AtlasDerivation, name: string, hash: number): string {
  const dimension = derivation.dimensions[name]
  if (dimension === undefined) throw new AtlasError(`帧清单没有登记 ${name} 维度`)
  supported(dimension.reduce, 'modulo', `character.derivation.dimensions.${name}.reduce`)
  if (dimension.bits > 30 || dimension.bits < 1) throw new AtlasError(`帧清单的 ${name} 维度位数 ${dimension.bits} 超出实现支持的范围`)
  const index = (hash >>> dimension.offset) & ((1 << dimension.bits) - 1)
  return dimension.variants[index % dimension.variants.length] as string
}

/** keyword-contains：按规则顺序取第一条有任一取值包含任一关键词的规则；包含是逐字符的子串判定。 */
function matchKeyword(derivation: AtlasDerivation, kind: 'outfit' | 'prop', values: readonly string[]): string | null {
  const rule = derivation[kind]
  supported(rule.match, 'keyword-contains', `character.derivation.${kind}.match`)
  for (const candidate of rule.rules) {
    if (values.some((value) => candidate.keywords.some((keyword) => value.includes(keyword)))) return candidate.variant
  }
  return rule.fallback
}

function hashed(derivation: AtlasDerivation, id: string): { hair: string; skin: string; body: string } {
  supported(derivation.hash.algorithm, 'fnv1a32', 'character.derivation.hash.algorithm')
  supported(derivation.hash.encoding, 'utf8', 'character.derivation.hash.encoding')
  supported(derivation.hash.offsetUnit, 'bit', 'character.derivation.hash.offsetUnit')
  const hash = fnv1a32(id)
  return {
    hair: dimensionVariant(derivation, 'hair', hash),
    skin: dimensionVariant(derivation, 'skin', hash),
    body: dimensionVariant(derivation, 'body', hash)
  }
}

/**
 * Bot 的外观：发型、肤色与体型取 botId 哈希的位段；服装取 role 关键词；道具取 capabilities 关键词；
 * 主 Bot 一律走帧清单登记的专属造型（id 命中 state.mainBotIds）。
 */
export function botAppearance(atlas: Atlas, botId: string, role: string | null, capabilities: readonly string[], isMainBot: boolean): Appearance {
  const derivation = atlas.derivation
  supported(derivation.outfit.from, 'role', 'character.derivation.outfit.from')
  supported(derivation.outfit.match, 'keyword-contains', 'character.derivation.outfit.match')
  supported(derivation.prop.from, 'capabilities', 'character.derivation.prop.from')
  supported(derivation.prop.match, 'keyword-contains', 'character.derivation.prop.match')
  supported(derivation.mainBot.from, 'state.mainBotIds', 'character.derivation.mainBot.from')
  supported(derivation.mainBot.match, 'id-equals', 'character.derivation.mainBot.match')
  const outfit = isMainBot ? derivation.mainBot.outfit : (matchKeyword(derivation, 'outfit', role === null ? [] : [role]) as string)
  const prop = isMainBot ? derivation.mainBot.prop : matchKeyword(derivation, 'prop', capabilities)
  return { ...hashed(derivation, botId), outfit, prop }
}

/**
 * Agent 小人的外观（model-agent-appearance）：发型、肤色与体型以 agentId 为输入派生，
 * 服装取 fallback，不持道具，不参与主 Bot 专属造型匹配。
 */
export function agentAppearance(atlas: Atlas, agentId: string): Appearance {
  return { ...hashed(atlas.derivation, agentId), outfit: atlas.derivation.outfit.fallback, prop: null }
}

/**
 * 玩家化身的外观（pixel-office-player-avatar）：发型、肤色与体型以本机种子字符串为哈希输入派生，
 * 服装与道具走帧清单登记的固定专属造型（main 服装、不持道具），不随团队数据变化。
 */
export function avatarAppearance(atlas: Atlas, seed: string): Appearance {
  const derivation = atlas.derivation
  supported(derivation.avatar.seedFrom, 'local.avatarSeed', 'character.derivation.avatar.seedFrom')
  return { ...hashed(derivation, seed), outfit: derivation.avatar.outfit, prop: derivation.avatar.prop }
}

/** 小人服装主色对应的色阶名：bot.color 是色阶名，不在清单里（或缺失）时取 defaultMainColor。 */
export function mainColorRampName(ramps: AtlasRamps, colorName: string | null): string {
  return colorName !== null && Object.hasOwn(ramps.mainColorRamps, colorName) ? colorName : ramps.defaultMainColor
}

function hexToRgba(hex: string): Rgba {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) throw new AtlasError(`帧清单 ramps 的色值 ${hex} 不是井号加六位十六进制`)
  const value = Number.parseInt(hex.slice(1, 7), 16)
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff, a: 255 }
}

/**
 * 按外观替换保留槽位后的调色板（pixel-clients-read-raw-only）：肤色换 skin.base 与 skin.shade，
 * 服装主色换 main.base、main.shade 与 main.light；替换的位置只取帧清单登记的 reservedSlots。
 */
export function paletteFor(atlas: Atlas, appearance: Appearance, colorName: string | null): readonly Rgba[] {
  const colors = atlas.palette.map((entry) => ({ ...entry.rgba }))
  const replace = (slot: string, hex: string): void => {
    const index = atlas.ramps.reservedSlots[slot]
    if (index === undefined || index < 0 || index >= colors.length) {
      throw new AtlasError(`帧清单的 reservedSlots.${slot} 超出调色板范围`)
    }
    colors[index] = hexToRgba(hex)
  }
  if (Object.hasOwn(atlas.ramps.skinRamps, appearance.skin)) {
    const skin = atlas.ramps.skinRamps[appearance.skin] as { base: string; shade: string }
    replace('skin.base', skin.base)
    replace('skin.shade', skin.shade)
  }
  const main = atlas.ramps.mainColorRamps[mainColorRampName(atlas.ramps, colorName)]
  if (main !== undefined) {
    replace('main.base', main.base)
    replace('main.shade', main.shade)
    replace('main.light', main.light)
  }
  return colors
}
