import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * fix-android-classic-accent-ink-contrast 源码结构断言 + tokens 对比度实算：
 * 经典界面强调色上的文字墨色（TeamColorScheme 的 ink）改用 pixelAccentInk——纯黑/纯白中 WCAG 对比度更高者，
 * 不再取 core TeamPrefs.inkOnAccent 的深墨（0x141414）或白。
 * 只读 Kotlin 源码文本与 testdata/design/tokens.json，不编译、不渲染；实际观感要在模拟器 / 真机上看。
 * 对比度算法与 scripts/android-pixel-hud-theme-follow.test.mts 相同（sRGB 线性化阈值 0.04045）。
 */
const APP = 'android/app/src/main/kotlin/work/keepwriting/dshanywhere'
const SCHEME = `${APP}/ui/theme/TeamColorScheme.kt`
const PIXEL = `${APP}/PixelTheme.kt`
const read = (file: string) => readFileSync(resolve(process.cwd(), file), 'utf8')

const IMPORT = 'import work.keepwriting.dshanywhere.pixelAccentInk'
const INK_VAL = 'val ink = pixelAccentInk(accent)'
/** 强调色做底的三个槽位都取 ink。 */
const SLOTS = ['onPrimary = ink,', 'onSecondary = ink,', 'onTertiary = ink,']
const OLD_KDOC = '文字墨色同网页端 accentInk'
/** PixelTheme.kt 里 pixelAccentInk 的判定式原文；下面的 tokens 实算按同一规则建模，实现变了这里要先红。 */
const PIXEL_INK_RULE = 'if ((l + 0.05f) * (l + 0.05f) > 1.05f * 0.05f) Color.Black else Color.White'
/** core TeamPrefs.DARK_INK：旧口径的深色墨。 */
const CORE_DARK_INK = '#141414'
/** core TeamPrefs.ACCENTS 的 7 个预设强调色，与 tokens.accents 一一对应。 */
const PRESET_ACCENTS = ['charcoal', 'cobalt', 'deepseek', 'graphite', 'rose', 'sky', 'tangerine']
const BUILT_IN_THEMES = ['deepseek', 'fei', 'mono', 'moonlight', 'paper']
const MODES = ['light', 'dark'] as const
type Mode = (typeof MODES)[number]

/** 片段在 text 里出现的次数。 */
const count = (text: string, needle: string) => text.split(needle).length - 1

// ---- WCAG 对比度实算 ----
type Rgb = [number, number, number]
interface Tokens {
  accents: Record<string, string>[]
  themes: Record<string, Record<Mode, Record<'accent', string>>>
}
const BLACK: Rgb = [0, 0, 0]
const WHITE: Rgb = [255, 255, 255]
const rgb = (h: string): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb
const luminance = (c: Rgb): number => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: Rgb, b: Rgb): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}
/** 旧 core 口径（TeamPrefs.inkOnAccent）：深墨 0x141414 与白中对比度较高者。 */
const legacyInk = (c: Rgb): Rgb => {
  const l = luminance(c) + 0.05
  return l * l > 1.05 * (luminance(rgb(CORE_DARK_INK)) + 0.05) ? rgb(CORE_DARK_INK) : WHITE
}

describe('经典界面强调色上的文字墨色', () => {
  it('classic-ink-uses-pure-black-white：ink 改用 pixelAccentInk，三个槽位都取 ink，旧说法消失', () => {
    const src = read(SCHEME)
    for (const part of [IMPORT, INK_VAL, ...SLOTS]) {
      expect(count(src, part), `「${part}」应恰好出现一次`).toBe(1)
    }
    expect(src, '不再取 core 的 inkOnAccent').not.toContain('TeamPrefs.inkOnAccent')
    expect(src, '旧 KDoc 说法「文字墨色同网页端 accentInk」应消失').not.toContain(OLD_KDOC)
    expect(src, '新注释应说明纯黑/纯白择优').toContain('纯黑/纯白')
    expect(src, '新注释应写明 4.5 的对比度下限').toContain('4.5')
  })

  it('classic-ink-contrast-tokens：24 个 accent 上纯黑/纯白择优最小 ≥ 4.5，旧 core 口径至少一档 < 4.5', () => {
    // 公式自检（WCAG 已知答案）：白对黑 21:1；#767676 对白约 4.54:1。
    expect(contrast(WHITE, BLACK)).toBeCloseTo(21, 0)
    expect(contrast([0x76, 0x76, 0x76], WHITE)).toBeCloseTo(4.54, 1)
    // 建模与实现同口径：pixelAccentInk 的判定式变了，这里要先红。
    expect(read(PIXEL), 'PixelTheme.kt 的 pixelAccentInk 判定式变了，请同步本测试的建模').toContain(PIXEL_INK_RULE)

    const tokens = JSON.parse(read('testdata/design/tokens.json')) as Tokens
    expect(tokens.accents.map((a) => a.name as string).sort(), 'tokens.accents 应是 core 的 7 个预设强调色').toEqual(PRESET_ACCENTS)
    const themeNames = Object.keys(tokens.themes).sort()
    for (const name of BUILT_IN_THEMES) expect(themeNames, `内置主题 ${name} 应在 tokens.themes 里`).toContain(name)

    const accents: { tag: string; rgb: Rgb }[] = []
    for (const a of tokens.accents) {
      for (const mode of MODES) accents.push({ tag: `accents/${a.name}/${mode}`, rgb: rgb(a[mode] as string) })
    }
    for (const [id, modes] of Object.entries(tokens.themes)) {
      for (const mode of MODES) accents.push({ tag: `themes/${id}/${mode}`, rgb: rgb(modes[mode].accent) })
    }
    expect(accents.length, '枚举数 = 预设强调色 × 2 + 内置主题 × 2').toBeGreaterThanOrEqual(PRESET_ACCENTS.length * 2 + BUILT_IN_THEMES.length * 2)

    // 纯黑/纯白择优：每一档都 ≥ 4.5；当前 tokens 上最差的一档与数值按实算写死（design：约 4.68）。
    const pure = accents.map((a) => ({ tag: a.tag, c: Math.max(contrast(a.rgb, BLACK), contrast(a.rgb, WHITE)) }))
    for (const p of pure) expect(p.c, `${p.tag}：纯黑/纯白择优应 ≥ 4.5（实算 ${p.c.toFixed(2)}）`).toBeGreaterThanOrEqual(4.5)
    const worst = pure.reduce((x, y) => (y.c < x.c ? y : x))
    expect(worst.tag, '当前 tokens 上纯黑/纯白择优最差的一档').toBe('themes/fei/light')
    expect(worst.c, '当前 tokens 上纯黑/纯白择优的最小值').toBeCloseTo(4.68, 1)

    // 旧 core 口径（深墨 0x141414 或白）：至少一档 < 4.5，且包含 design 点名的 deepseek 浅色预设与 fei 浅色主题。
    const legacy = accents.map((a) => ({ tag: a.tag, c: contrast(a.rgb, legacyInk(a.rgb)) }))
    const below = legacy.filter((x) => x.c < 4.5)
    expect(below.length, `旧 core 口径应至少一档 < 4.5（实算：${legacy.map((x) => `${x.tag}=${x.c.toFixed(2)}`).join(' ')}）`).toBeGreaterThan(0)
    for (const tag of ['accents/deepseek/light', 'themes/fei/light']) {
      const hit = legacy.find((x) => x.tag === tag)
      expect(hit, `应枚举到 ${tag}`).toBeDefined()
      expect(hit?.c, `${tag}：旧 core 口径应 < 4.5`).toBeLessThan(4.5)
    }
  })
})
