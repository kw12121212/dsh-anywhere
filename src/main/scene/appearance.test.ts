import { describe, expect, it } from 'vitest'
import { agentAppearance, avatarAppearance, botAppearance, fnv1a32, mainColorRampName, paletteFor, type Appearance } from './appearance'
import type { Atlas, Rgba } from './atlas'
import { buildScene } from './scene'
import { envelopeValue, fixturePath, loadAtlas, loadSceneSpec } from './testkit'

const spec = loadSceneSpec()
const atlas = loadAtlas()
const mainBotOutfit = (): { appearanceOf(botId: string): Appearance } =>
  buildScene(spec, atlas, envelopeValue(fixturePath('main-bot-outfit', 'state')), envelopeValue(fixturePath('main-bot-outfit', 'live')), null, 0)

function rgb(hex: string): Rgba {
  const value = Number.parseInt(hex.slice(1, 7), 16)
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff, a: 255 }
}

describe('帧清单登记的哈希（derivation.hash 为 fnv1a32、utf8）', () => {
  it('FNV-1a 32 位的标准测试向量', () => {
    expect(fnv1a32('')).toBe(0x811c9dc5)
    expect(fnv1a32('a')).toBe(0xe40c292c)
    expect(fnv1a32('foobar')).toBe(0xbf9cf968)
  })

  it('按 UTF-8 字节哈希并回绕成 32 位无符号整数', () => {
    for (const id of ['运维', 'agent-\u{1F680}', 'session-bot-'.repeat(40)]) {
      const hash = fnv1a32(id)
      expect(Number.isInteger(hash), id).toBe(true)
      expect(hash, id).toBeGreaterThanOrEqual(0)
      expect(hash, id).toBeLessThan(0x100000000)
    }
    // 同一字符重复三次的哈希不等于只算一次：多字节逐字节参与。
    expect(fnv1a32('中中中')).not.toBe(fnv1a32('中'))
  })
})

describe('Bot 的外观派生（model-appearance-from-atlas）', () => {
  it('主 Bot 走帧清单登记的专属造型，两个主 Bot 都按 id 命中', () => {
    const scene = mainBotOutfit()
    expect(scene.appearanceOf('session-bot-main-1')).toMatchObject({ outfit: 'main', prop: 'book' })
    expect(scene.appearanceOf('session-bot-main-2')).toMatchObject({ outfit: 'main', prop: 'book' })
  })

  it('服装按 role 关键词匹配，没有命中时取 fallback', () => {
    expect(botAppearance(atlas, 'id', '财务', [], false).outfit).toBe('vest')
    expect(botAppearance(atlas, 'id', 'finance', [], false).outfit).toBe('vest')
    expect(botAppearance(atlas, 'id', '运维', [], false).outfit).toBe('hat')
    expect(botAppearance(atlas, 'id', 'devops', [], false).outfit).toBe('hat')
    expect(botAppearance(atlas, 'id', '分析师', [], false).outfit).toBe('default')
    expect(botAppearance(atlas, 'id', null, [], false).outfit).toBe(atlas.derivation.outfit.fallback)
    expect(mainBotOutfit().appearanceOf('session-bot-plain').outfit).toBe('hat')
  })

  it('道具按 capabilities 关键词匹配，按规则顺序取第一条命中，没有命中时不持道具', () => {
    const prop = (capabilities: string[]): string | null => botAppearance(atlas, 'id', null, capabilities, false).prop
    expect(prop(['code'])).toBe('keyboard')
    expect(prop(['docs'])).toBe('book')
    expect(prop(['deploy'])).toBe('wrench')
    expect(prop(['plan'])).toBe('clipboard')
    expect(prop(['code', 'docs'])).toBe('keyboard')
    expect(prop(['nothing-matches'])).toBeNull()
    expect(prop([])).toBeNull()
    expect(mainBotOutfit().appearanceOf('session-bot-plain').prop).toBeNull()
  })

  it('主 Bot 的专属造型覆盖服装与道具两项', () => {
    const appearance = botAppearance(atlas, 'id', '运维', ['code'], true)
    expect([appearance.outfit, appearance.prop]).toEqual(['main', 'book'])
  })

  it('发型、肤色与体型只由 id 决定，与 role、capabilities 和主 Bot 身份无关', () => {
    const first = botAppearance(atlas, 'same-id', '运维', ['code'], false)
    const second = botAppearance(atlas, 'same-id', null, [], true)
    expect([second.hair, second.skin, second.body]).toEqual([first.hair, first.skin, first.body])
    for (const id of ['session-bot-a', 'agent-x', 'x']) {
      const appearance = botAppearance(atlas, id, null, [], false)
      expect(atlas.derivation.dimensions.hair?.variants, id).toContain(appearance.hair)
      expect(atlas.derivation.dimensions.skin?.variants, id).toContain(appearance.skin)
      expect(atlas.derivation.dimensions.body?.variants, id).toContain(appearance.body)
    }
  })

  it('不同 id 的哈希分散到各个变体上，不是全都落到第一个变体', () => {
    const ids = Array.from({ length: 32 }, (_, index) => `bot-${index}`)
    const hairs = new Set(ids.map((id) => botAppearance(atlas, id, null, [], false).hair))
    const skins = new Set(ids.map((id) => botAppearance(atlas, id, null, [], false).skin))
    const bodies = new Set(ids.map((id) => botAppearance(atlas, id, null, [], false).body))
    expect([...hairs].sort()).toEqual([...(atlas.derivation.dimensions.hair?.variants ?? [])].sort())
    expect([...skins].sort()).toEqual([...(atlas.derivation.dimensions.skin?.variants ?? [])].sort())
    expect([...bodies].sort()).toEqual([...(atlas.derivation.dimensions.body?.variants ?? [])].sort())
  })
})

describe('玩家化身的外观（pixel-office-player-avatar）', () => {
  it('同一种子两次派生逐项相同；服装固定为帧清单登记的 main、不持道具', () => {
    const first = avatarAppearance(atlas, 'pixel-avatar')
    expect(avatarAppearance(atlas, 'pixel-avatar')).toEqual(first)
    expect(first).toMatchObject({ outfit: 'main', prop: null })
    expect(Object.keys(first).sort()).toEqual(['body', 'hair', 'outfit', 'prop', 'skin'])
  })

  it('发型、肤色与体型以本机种子派生：换种子会改变派生维度，各维度的取值都在登记的变体里', () => {
    const seeds = ['pixel-avatar', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h']
    const looks = seeds.map((seed) => avatarAppearance(atlas, seed))
    expect(new Set(looks.map((look) => `${look.hair}/${look.skin}/${look.body}`)).size).toBeGreaterThan(1)
    expect(new Set(looks.map((look) => look.hair)).size).toBeGreaterThan(1)
    for (const look of looks) {
      expect(atlas.derivation.dimensions.hair?.variants, look.hair).toContain(look.hair)
      expect(atlas.derivation.dimensions.skin?.variants, look.skin).toContain(look.skin)
      expect(atlas.derivation.dimensions.body?.variants, look.body).toContain(look.body)
    }
  })

  it('化身的维度派生与同输入的 Bot 一致（走同一套哈希位段），服装与道具不随 role 与 capabilities 变化', () => {
    const avatar = avatarAppearance(atlas, 'seed-7')
    const bot = botAppearance(atlas, 'seed-7', '财务', ['code'], false)
    expect(avatar).toEqual({ hair: bot.hair, skin: bot.skin, body: bot.body, outfit: 'main', prop: null })
  })
})

describe('Agent 小人的外观（model-agent-appearance）', () => {
  it('发型、肤色与体型以 agentId 派生，服装取 fallback，不持道具', () => {
    const appearance = agentAppearance(atlas, 'agent-dsh')
    expect(appearance).toEqual({ ...botAppearance(atlas, 'agent-dsh', null, [], false), outfit: atlas.derivation.outfit.fallback, prop: null })
  })

  it('不参与主 Bot 专属造型：拿主 Bot 的 id 当 agentId 也得不到专属造型', () => {
    const mainBotId = 'session-bot-main-1'
    expect(botAppearance(atlas, mainBotId, null, [], true).outfit).toBe('main')
    expect(agentAppearance(atlas, mainBotId).outfit).toBe(atlas.derivation.outfit.fallback)
    expect(agentAppearance(atlas, mainBotId).prop).toBeNull()
  })
})

describe('保留槽位的调色板替换（pixel-clients-read-raw-only）', () => {
  const appearance: Appearance = { hair: 'a', skin: 'dark', body: 'narrow', outfit: 'default', prop: null }
  const slot = (name: string): number => atlas.ramps.reservedSlots[name] as number

  it('服装主色名是帧清单登记的色阶名，不在清单里或缺失时取 defaultMainColor', () => {
    expect(mainColorRampName(atlas.ramps, 'deepseek')).toBe('deepseek')
    expect(mainColorRampName(atlas.ramps, 'not-a-ramp')).toBe(atlas.ramps.defaultMainColor)
    expect(mainColorRampName(atlas.ramps, null)).toBe(atlas.ramps.defaultMainColor)
    expect(mainColorRampName(atlas.ramps, 'constructor')).toBe(atlas.ramps.defaultMainColor)
  })

  it('肤色换两个保留槽位，服装主色换三个保留槽位，其余条目不变', () => {
    const before = JSON.stringify(atlas.palette)
    const colors = paletteFor(atlas, appearance, 'deepseek')
    expect(colors.length).toBe(atlas.palette.length)
    const skin = atlas.ramps.skinRamps.dark as { base: string; shade: string }
    const main = atlas.ramps.mainColorRamps.deepseek as { base: string; shade: string; light: string }
    expect(colors[slot('skin.base')]).toEqual(rgb(skin.base))
    expect(colors[slot('skin.shade')]).toEqual(rgb(skin.shade))
    expect(colors[slot('main.base')]).toEqual(rgb(main.base))
    expect(colors[slot('main.shade')]).toEqual(rgb(main.shade))
    expect(colors[slot('main.light')]).toEqual(rgb(main.light))
    const replaced = new Set(['skin.base', 'skin.shade', 'main.base', 'main.shade', 'main.light'].map(slot))
    colors.forEach((color, index) => {
      if (!replaced.has(index)) expect(color, String(index)).toEqual(atlas.palette[index]?.rgba)
    })
    // 每次替换都返回新数组，帧清单的调色板不被改动。
    expect(colors).not.toBe(atlas.palette)
    expect(JSON.stringify(atlas.palette)).toBe(before)
    expect(colors[slot('skin.base')]).not.toEqual(atlas.palette[slot('skin.base')]?.rgba)
  })

  it('未知的主色名用默认色阶，未登记的肤色变体不替换肤色', () => {
    const colors = paletteFor(atlas, { ...appearance, skin: 'not-a-skin' }, 'not-a-ramp')
    const main = atlas.ramps.mainColorRamps[atlas.ramps.defaultMainColor] as { base: string; shade: string; light: string }
    expect(colors[slot('main.base')]).toEqual(rgb(main.base))
    expect(colors[slot('skin.base')]).toEqual(atlas.palette[slot('skin.base')]?.rgba)
  })

  it('色值不是井号加六位十六进制、保留槽位超出调色板范围时报错', () => {
    const red = atlas.ramps.mainColorRamps.red as { base: string; shade: string; light: string }
    const badRamp: Atlas = {
      ...atlas,
      ramps: { ...atlas.ramps, mainColorRamps: { ...atlas.ramps.mainColorRamps, red: { ...red, base: 'not-a-color' } }, defaultMainColor: 'red' }
    }
    expect(() => paletteFor(badRamp, appearance, 'red')).toThrow('井号')
    const badSlot: Atlas = { ...atlas, ramps: { ...atlas.ramps, reservedSlots: { ...atlas.ramps.reservedSlots, 'main.base': atlas.palette.length } } }
    expect(() => paletteFor(badSlot, appearance, 'deepseek')).toThrow('调色板范围')
  })
})
