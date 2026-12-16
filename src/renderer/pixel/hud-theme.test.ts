import { describe, expect, it } from 'vitest'
import {
  HUD_ACCENTS,
  HUD_SEMANTIC,
  HUD_THEMES,
  accentInk,
  applyHudTheme,
  contrastRatio,
  hudFrameDataUri,
  mixHex,
  resolveHudTheme
} from './hud-theme'

// 纯逻辑测试：不导入任何 node 模块（src/renderer/tsconfig.json 的 types 为 []）。
const THEME_IDS = Object.keys(HUD_THEMES)
const MODES = ['light', 'dark'] as const
/** 调色板语义键 → tokens.json semantic 键。 */
const SEMANTIC = [
  { key: 'ok', source: 'success' },
  { key: 'warn', source: 'warning' },
  { key: 'danger', source: 'danger' },
  { key: 'info', source: 'info' },
  { key: 'link', source: 'link' }
] as const

describe('hud-theme', () => {
  it('内嵌 5 套内置主题（deepseek、mono、paper、moonlight、fei），各含明暗两套 7 色调色板', () => {
    expect(THEME_IDS).toEqual(['deepseek', 'mono', 'paper', 'moonlight', 'fei'])
    for (const id of THEME_IDS) {
      for (const mode of MODES) {
        const palette = HUD_THEMES[id][mode]
        for (const key of ['bg', 'bubble', 'card', 'text', 'user', 'userText', 'accent'] as const) {
          expect(palette[key], `${id}.${mode}.${key}`).toMatch(/^#[0-9a-f]{6}$/)
        }
      }
    }
  })

  it('内置主题解析：themeId 为自身，mode 对应的 7 色原样进入调色板，panel 取 bubble', () => {
    for (const id of THEME_IDS) {
      for (const mode of MODES) {
        const resolved = resolveHudTheme({ prefs: { theme: id }, appearance: mode })
        const source = HUD_THEMES[id][mode]
        expect(resolved.themeId).toBe(id)
        expect(resolved.mode).toBe(mode)
        expect(resolved.palette.bg).toBe(source.bg)
        expect(resolved.palette.panel).toBe(source.bubble)
        expect(resolved.palette.bubble).toBe(source.bubble)
        expect(resolved.palette.card).toBe(source.card)
        expect(resolved.palette.text).toBe(source.text)
        expect(resolved.palette.user).toBe(source.user)
        expect(resolved.palette.userText).toBe(source.userText)
        expect(resolved.palette.accent).toBe(source.accent)
      }
    }
  })

  it('本机外观映射：light/dark 强制对应模式，system 或缺省跟随 systemDark', () => {
    expect(resolveHudTheme({ appearance: 'light', systemDark: true }).mode).toBe('light')
    expect(resolveHudTheme({ appearance: 'dark', systemDark: false }).mode).toBe('dark')
    expect(resolveHudTheme({ appearance: 'system', systemDark: true }).mode).toBe('dark')
    expect(resolveHudTheme({ appearance: 'system', systemDark: false }).mode).toBe('light')
    expect(resolveHudTheme({ systemDark: true }).mode).toBe('dark')
    expect(resolveHudTheme({}).mode).toBe('light')
    expect(resolveHudTheme({}).themeId).toBe('deepseek')
  })

  it('自定义 my-* 主题：light 与 dark 都含合法 7 色时生效，按模式取对应 7 色并归一化为小写', () => {
    const custom = {
      light: { bg: '#FFFFFF', bubble: '#EEEEEE', card: '#FFFFFF', text: '#111111', user: '#222222', userText: '#FFFFFF', accent: '#123456' },
      dark: { bg: '#101010', bubble: '#202020', card: '#181818', text: '#EEEEEE', user: '#DDDDDD', userText: '#101010', accent: '#654321' }
    }
    const light = resolveHudTheme({ prefs: { theme: 'my-team', themes: { 'my-team': custom } }, appearance: 'light' })
    const dark = resolveHudTheme({ prefs: { theme: 'my-team', themes: { 'my-team': custom } }, appearance: 'dark' })
    expect(light.themeId).toBe('my-team')
    expect(light.palette.bg).toBe('#ffffff')
    expect(light.palette.accent).toBe('#123456')
    expect(dark.themeId).toBe('my-team')
    expect(dark.palette.bg).toBe('#101010')
    expect(dark.palette.accent).toBe('#654321')
  })

  it('未知主题与原型上的键（constructor）回退 deepseek，不抛错', () => {
    expect(resolveHudTheme({ prefs: { theme: 'no-such-theme' } }).themeId).toBe('deepseek')
    expect(resolveHudTheme({ prefs: { theme: 'constructor' } }).themeId).toBe('deepseek')
    expect(resolveHudTheme({ prefs: { theme: '__proto__' } }).palette.bg).toBe(HUD_THEMES.deepseek.light.bg)
    expect(resolveHudTheme({ prefs: null }).themeId).toBe('deepseek')
  })

  it('非法的 my-* 定义回退 deepseek：缺键、色值不是 #rrggbb、缺 dark、themes 缺失', () => {
    const good = { bg: '#ffffff', bubble: '#eeeeee', card: '#ffffff', text: '#111111', user: '#222222', userText: '#ffffff', accent: '#123456' }
    const cases: Array<Record<string, unknown>> = [
      { light: good },
      { light: { ...good, accent: 'red' }, dark: good },
      { light: { ...good, bg: '#fff' }, dark: good },
      { light: { bg: '#ffffff' }, dark: good }
    ]
    for (const themes of cases) {
      expect(resolveHudTheme({ prefs: { theme: 'my-bad', themes: { 'my-bad': themes } } }).themeId).toBe('deepseek')
    }
    expect(resolveHudTheme({ prefs: { theme: 'my-bad' } }).themeId).toBe('deepseek')
    expect(resolveHudTheme({ prefs: { theme: 'my-bad', themes: {} } }).themeId).toBe('deepseek')
  })

  it('accent 为 #rrggbb 时覆盖主题 accent（大小写归一化），非法 hex 不覆盖', () => {
    expect(resolveHudTheme({ prefs: { theme: 'paper', accent: '#FF6900' } }).palette.accent).toBe('#ff6900')
    expect(resolveHudTheme({ prefs: { theme: 'paper', accent: '#ff690' } }).palette.accent).toBe(HUD_THEMES.paper.light.accent)
    expect(resolveHudTheme({ prefs: { theme: 'paper', accent: 'tangerine!' } }).palette.accent).toBe(HUD_THEMES.paper.light.accent)
  })

  it('accent 为 accents 表里的名字时按当前模式取色（大小写不敏感），未知名用主题默认 accent', () => {
    expect(resolveHudTheme({ prefs: { accent: 'tangerine' }, appearance: 'light' }).palette.accent).toBe('#ff6900')
    expect(resolveHudTheme({ prefs: { accent: 'Tangerine' }, appearance: 'dark' }).palette.accent).toBe('#ff8a2e')
    expect(resolveHudTheme({ prefs: { accent: 'charcoal' }, appearance: 'dark' }).palette.accent).toBe('#f1f2f4')
    expect(resolveHudTheme({ prefs: { theme: 'fei', accent: 'nope' }, appearance: 'dark' }).palette.accent).toBe(HUD_THEMES.fei.dark.accent)
  })

  it('accent 缺失或为 null 时用主题默认 accent，accentInk 随之派生', () => {
    expect(resolveHudTheme({ prefs: { theme: 'moonlight', accent: null }, appearance: 'dark' }).palette.accent).toBe(HUD_THEMES.moonlight.dark.accent)
    expect(resolveHudTheme({ prefs: {} }).palette.accent).toBe(HUD_THEMES.deepseek.light.accent)
    expect(resolveHudTheme({}).palette.accentInk).toBe(accentInk(HUD_THEMES.deepseek.light.accent))
  })

  it('accentInk 在纯黑与纯白中取对比度更高者：fei.light 的 #1e8294 返回 #000000 且对比度 4.68 >= 4.5', () => {
    expect(accentInk('#1e8294')).toBe('#000000')
    expect(contrastRatio(accentInk('#1e8294'), '#1e8294')).toBeCloseTo(4.68, 2)
    expect(contrastRatio(accentInk('#1e8294'), '#1e8294')).toBeGreaterThanOrEqual(4.5)
    expect(accentInk('#ff8a2e')).toBe('#000000')
    expect(accentInk('#f1f2f4')).toBe('#000000')
    expect(accentInk('#082dff')).toBe('#ffffff')
    expect(accentInk('#000000')).toBe('#ffffff')
    expect(accentInk('#ffffff')).toBe('#000000')
  })

  it('mixHex 与 contrastRatio 的已知值：weight 为前者占比，黑白对比 21，同色为 1', () => {
    expect(mixHex('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixHex('#000000', '#ffffff', 0.7)).toBe('#4d4d4d')
    expect(mixHex('#ffffff', '#000000', 0.7)).toBe('#b3b3b3')
    expect(mixHex('#141414', '#fcfcfc', 0.7)).toBe('#5a5a5a')
    expect(mixHex('#ffffff', '#000000', 0)).toBe('#000000')
    expect(mixHex('#ffffff', '#000000', 2)).toBe('#ffffff')
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5)
    expect(contrastRatio('#808080', '#808080')).toBe(1)
    expect(contrastRatio('#595959', '#ffffff')).toBeCloseTo(7, 2)
  })

  it('派生色：muted = mixHex(text, bg, 0.7)，border = mixHex(text, card, 0.25)，语义色取当前模式的 fg 与 container', () => {
    for (const id of THEME_IDS) {
      for (const mode of MODES) {
        const { palette } = resolveHudTheme({ prefs: { theme: id }, appearance: mode })
        const source = HUD_THEMES[id][mode]
        expect(palette.muted).toBe(mixHex(source.text, source.bg, 0.7))
        expect(palette.border).toBe(mixHex(source.text, source.card, 0.25))
        expect(palette.ok).toBe(HUD_SEMANTIC.success[mode].fg)
        expect(palette.warn).toBe(HUD_SEMANTIC.warning[mode].fg)
        expect(palette.danger).toBe(HUD_SEMANTIC.danger[mode].fg)
        expect(palette.info).toBe(HUD_SEMANTIC.info[mode].fg)
        expect(palette.link).toBe(HUD_SEMANTIC.link[mode].fg)
        expect(palette.okContainer).toBe(HUD_SEMANTIC.success[mode].container)
        expect(palette.warnContainer).toBe(HUD_SEMANTIC.warning[mode].container)
        expect(palette.dangerContainer).toBe(HUD_SEMANTIC.danger[mode].container)
        expect(palette.infoContainer).toBe(HUD_SEMANTIC.info[mode].container)
        expect(palette.linkContainer).toBe(HUD_SEMANTIC.link[mode].container)
      }
    }
  })

  it('对比度矩阵（contrast-surface-matrix）：全主题 × 两模式下 text/muted on bg/panel/card、userText on user、语义前景 on bg/card/各自 container 全部 >= 4.5', () => {
    for (const id of THEME_IDS) {
      for (const mode of MODES) {
        const { palette } = resolveHudTheme({ prefs: { theme: id }, appearance: mode })
        for (const surface of ['bg', 'panel', 'card'] as const) {
          expect(contrastRatio(palette.text, palette[surface]), `${id}.${mode} text/${surface}`).toBeGreaterThanOrEqual(4.5)
          expect(contrastRatio(palette.muted, palette[surface]), `${id}.${mode} muted/${surface}`).toBeGreaterThanOrEqual(4.5)
        }
        expect(contrastRatio(palette.userText, palette.user), `${id}.${mode} userText/user`).toBeGreaterThanOrEqual(4.5)
        for (const { key } of SEMANTIC) {
          const fg = palette[key]
          const container = palette[`${key}Container`]
          expect(contrastRatio(fg, palette.bg), `${id}.${mode} ${key}/bg`).toBeGreaterThanOrEqual(4.5)
          expect(contrastRatio(fg, palette.card), `${id}.${mode} ${key}/card`).toBeGreaterThanOrEqual(4.5)
          expect(contrastRatio(fg, container), `${id}.${mode} ${key}/container`).toBeGreaterThanOrEqual(4.5)
        }
      }
    }
  })

  it('accentInk 对 accent 的对比度：5 主题默认 accent 与 HUD_ACCENTS 全部名字在两模式下都 >= 4.5', () => {
    for (const id of THEME_IDS) {
      for (const mode of MODES) {
        const own = resolveHudTheme({ prefs: { theme: id }, appearance: mode }).palette
        expect(contrastRatio(own.accentInk, own.accent), `${id}.${mode}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    for (const item of HUD_ACCENTS) {
      for (const mode of MODES) {
        const { palette } = resolveHudTheme({ prefs: { accent: item.name }, appearance: mode })
        expect(palette.accent).toBe(item[mode])
        expect(contrastRatio(palette.accentInk, palette.accent), `${item.name}.${mode}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('link 浅色前景 #2563EB 不裸放 panel（bubble）：deepseek/paper/moonlight/fei 浅色 bubble 上低于 4.5，而在 bg、card 与 linkContainer 上都 >= 4.5', () => {
    for (const id of THEME_IDS) {
      const { palette } = resolveHudTheme({ prefs: { theme: id }, appearance: 'light' })
      expect(palette.link).toBe('#2563eb')
      if (id !== 'mono') expect(contrastRatio(palette.link, palette.panel), `${id} link/panel`).toBeLessThan(4.5)
      expect(contrastRatio(palette.link, palette.bg), `${id} link/bg`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(palette.link, palette.card), `${id} link/card`).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(palette.link, palette.linkContainer), `${id} link/linkContainer`).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('applyHudTheme 把全部 --px-* 变量、color-scheme 与 data-pixel-theme / data-pixel-mode 写到文档根（最小桩对象）', () => {
    const properties: Array<[string, string]> = []
    const attributes: Array<[string, string]> = []
    const doc = {
      documentElement: {
        style: {
          setProperty(name: string, value: string): void {
            properties.push([name, value])
          }
        },
        setAttribute(name: string, value: string): void {
          attributes.push([name, value])
        }
      }
    }
    const theme = resolveHudTheme({ prefs: { theme: 'paper', accent: '#ff6900' }, appearance: 'dark' })
    applyHudTheme(doc, theme)
    const written = Object.fromEntries(properties)
    const names = properties.map(([name]) => name)
    expect(names.filter((name) => name.startsWith('--px-'))).toHaveLength(22)
    expect(new Set(names).size).toBe(names.length)
    expect(written['--px-bg']).toBe(HUD_THEMES.paper.dark.bg)
    expect(written['--px-panel']).toBe(HUD_THEMES.paper.dark.bubble)
    expect(written['--px-card']).toBe(HUD_THEMES.paper.dark.card)
    expect(written['--px-bubble']).toBe(HUD_THEMES.paper.dark.bubble)
    expect(written['--px-text']).toBe(HUD_THEMES.paper.dark.text)
    expect(written['--px-user']).toBe(HUD_THEMES.paper.dark.user)
    expect(written['--px-user-text']).toBe(HUD_THEMES.paper.dark.userText)
    expect(written['--px-accent']).toBe('#ff6900')
    expect(written['--px-accent-ink']).toBe(theme.palette.accentInk)
    expect(written['--px-muted']).toBe(theme.palette.muted)
    expect(written['--px-border']).toBe(theme.palette.border)
    expect(written['--px-ok']).toBe(HUD_SEMANTIC.success.dark.fg)
    expect(written['--px-warn']).toBe(HUD_SEMANTIC.warning.dark.fg)
    expect(written['--px-danger']).toBe(HUD_SEMANTIC.danger.dark.fg)
    expect(written['--px-info']).toBe(HUD_SEMANTIC.info.dark.fg)
    expect(written['--px-link']).toBe(HUD_SEMANTIC.link.dark.fg)
    expect(written['--px-ok-container']).toBe(HUD_SEMANTIC.success.dark.container)
    expect(written['--px-warn-container']).toBe(HUD_SEMANTIC.warning.dark.container)
    expect(written['--px-danger-container']).toBe(HUD_SEMANTIC.danger.dark.container)
    expect(written['--px-info-container']).toBe(HUD_SEMANTIC.info.dark.container)
    expect(written['--px-link-container']).toBe(HUD_SEMANTIC.link.dark.container)
    expect(written['--px-frame']).toBe(hudFrameDataUri(theme.palette.border))
    expect(written['color-scheme']).toBe('dark')
    expect(attributes).toEqual([
      ['data-pixel-theme', 'paper'],
      ['data-pixel-mode', 'dark']
    ])
  })

  it('hudFrameDataUri 返回含边框色的 9×9 crispEdges SVG data URI，可直接作 border-image 来源且不含外部资源', () => {
    const uri = hudFrameDataUri('#5a5750')
    expect(uri.startsWith('url("data:image/svg+xml,')).toBe(true)
    expect(uri.endsWith('")')).toBe(true)
    const svg = decodeURIComponent(uri.slice('url("'.length, -2))
    expect(svg).toContain(`fill='#5a5750'`)
    expect(svg).toContain(`shape-rendering='crispEdges'`)
    expect(svg).toContain(`width='9' height='9' viewBox='0 0 9 9'`)
    expect(svg).not.toMatch(/https?:\/\/(?!www\.w3\.org)/)
    expect(hudFrameDataUri('#ABCDEF')).toContain(encodeURIComponent(`fill='#abcdef'`))
  })
})
