import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HUD_ACCENTS, HUD_SEMANTIC, HUD_THEMES, applyHudTheme, resolveHudTheme } from '../renderer/pixel/hud-theme'

// HUD 主题令牌锁定（electron-office-hud-skin，design 决策 theme-tokens-embedded-locked）：
// 读仓库根 testdata/design/tokens.json（vitest 在仓库根运行），与 hud-theme.ts 的内嵌常量逐项比对，漂移即红。
// 同文件静态审计 pixel.css（css-vars-only-in-root）：颜色字面量只许出现在 :root 回退块，回退值与 deepseek 深色结果逐项一致。
// 放在 src/main/ 下、由根 tsconfig 覆盖，可导入 node:fs；渲染层测试保持零 node 依赖。
interface TokensFile {
  themes: Record<string, { label: string; light: Record<string, string>; dark: Record<string, string> }>
  semantic: Record<string, { light: { fg: string; container: string }; dark: { fg: string; container: string } }>
  accents: Array<{ name: string; light: string; dark: string }>
}

const tokens = (): TokensFile => JSON.parse(readFileSync('testdata/design/tokens.json', 'utf8')) as TokensFile
const lower = (value: string): string => value.toLowerCase()
const PALETTE_KEYS = ['bg', 'bubble', 'card', 'text', 'user', 'userText', 'accent'] as const
const pixelCss = (): string => readFileSync('src/renderer/pixel/pixel.css', 'utf8')
/** 第一个 :root 块（回退变量所在）与其余部分。 */
const splitRoot = (css: string): { root: string; outside: string } => {
  const start = css.indexOf(':root {')
  const end = css.indexOf('\n}\n', start)
  expect(start).toBeGreaterThanOrEqual(0)
  return { root: css.slice(start, end), outside: css.slice(0, start) + css.slice(end + 3) }
}

describe('pixel-hud-tokens', () => {
  it('HUD_THEMES 与 tokens.json 的 themes 逐项一致：5 套主题 × 明暗 × 7 个色值', () => {
    const source = tokens().themes
    expect(Object.keys(HUD_THEMES).sort()).toEqual(Object.keys(source).sort())
    for (const [id, modes] of Object.entries(source)) {
      for (const mode of ['light', 'dark'] as const) {
        for (const key of PALETTE_KEYS) {
          expect(HUD_THEMES[id][mode][key], `${id}.${mode}.${key}`).toBe(lower(modes[mode][key]))
        }
        expect(Object.keys(HUD_THEMES[id][mode]).sort()).toEqual([...PALETTE_KEYS].sort())
      }
    }
  })

  it('HUD_SEMANTIC 与 tokens.json 的 semantic 逐项一致：每组语义色的 light/dark fg 与 container', () => {
    const source = tokens().semantic
    expect(Object.keys(HUD_SEMANTIC).sort()).toEqual(Object.keys(source).sort())
    for (const [key, modes] of Object.entries(source)) {
      for (const mode of ['light', 'dark'] as const) {
        expect(HUD_SEMANTIC[key][mode].fg, `${key}.${mode}.fg`).toBe(lower(modes[mode].fg))
        expect(HUD_SEMANTIC[key][mode].container, `${key}.${mode}.container`).toBe(lower(modes[mode].container))
      }
    }
  })

  it('HUD_ACCENTS 与 tokens.json 的 accents 表一致：名字、顺序与 light/dark 色值', () => {
    const source = tokens().accents
    expect(HUD_ACCENTS).toHaveLength(source.length)
    source.forEach((item, index) => {
      expect(HUD_ACCENTS[index].name).toBe(item.name)
      expect(HUD_ACCENTS[index].light).toBe(lower(item.light))
      expect(HUD_ACCENTS[index].dark).toBe(lower(item.dark))
    })
  })

  it('内嵌常量与 tokens.json 无漂移：去掉 label、色值大小写归一化后整段 JSON 等价，内嵌色值全为小写 #rrggbb', () => {
    const source = tokens()
    const withoutLabel = Object.fromEntries(
      Object.entries(source.themes).map(([id, modes]) => [id, { light: modes.light, dark: modes.dark }])
    )
    expect(JSON.parse(JSON.stringify(HUD_THEMES))).toEqual(withoutLabel)
    expect(JSON.parse(JSON.stringify(HUD_SEMANTIC))).toEqual(
      Object.fromEntries(
        Object.entries(source.semantic).map(([key, modes]) => [
          key,
          {
            light: { fg: lower(modes.light.fg), container: lower(modes.light.container) },
            dark: { fg: lower(modes.dark.fg), container: lower(modes.dark.container) }
          }
        ])
      )
    )
    expect(JSON.parse(JSON.stringify(HUD_ACCENTS))).toEqual(
      source.accents.map((item) => ({ name: item.name, light: lower(item.light), dark: lower(item.dark) }))
    )
    const hex = /^#[0-9a-f]{6}$/
    for (const modes of Object.values(HUD_THEMES)) {
      for (const mode of ['light', 'dark'] as const) for (const value of Object.values(modes[mode])) expect(value).toMatch(hex)
    }
    for (const modes of Object.values(HUD_SEMANTIC)) {
      for (const mode of ['light', 'dark'] as const) {
        expect(modes[mode].fg).toMatch(hex)
        expect(modes[mode].container).toMatch(hex)
      }
    }
    for (const item of HUD_ACCENTS) {
      expect(item.light).toMatch(hex)
      expect(item.dark).toMatch(hex)
    }
  })

  it('pixel.css 的颜色字面量只出现在 :root 回退块：去掉第一个 :root 块与注释后不再出现 #hex 或 rgb(', () => {
    const { outside } = splitRoot(pixelCss())
    const code = outside.replace(/\/\*[\s\S]*?\*\//g, '')
    expect(code).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    expect(code).not.toMatch(/rgba?\(/)
  })

  it('pixel.css :root 的 22 个 --px-* 回退值与 resolveHudTheme 的 deepseek 深色结果逐项一致（含 --px-frame 九宫格）', () => {
    const writes: Array<[string, string]> = []
    applyHudTheme(
      { documentElement: { style: { setProperty(name: string, value: string): void { writes.push([name, value]) } }, setAttribute(): void {} } },
      resolveHudTheme({ appearance: 'dark' })
    )
    const variables = writes.filter(([name]) => name.startsWith('--px-'))
    expect(variables).toHaveLength(22)
    const { root } = splitRoot(pixelCss())
    for (const [name, value] of variables) {
      expect(root, name).toContain(`${name}: ${value};`)
    }
    expect(root).toContain('color: var(--px-text);')
    expect(root).toContain('background-color: var(--px-bg);')
  })

  it('pixel.css 含九宫格边框覆盖层、方形滚动条、focus-visible 焦点框、forced-colors 回退与 .pixel-chat 聊天皮肤规则', () => {
    const css = pixelCss()
    expect(css).toContain('border-image: var(--px-frame) 3 / 3px / 0 stretch;')
    for (const selector of ['.pixel-panel::before', '.pixel-manage-panel::before', '.pixel-approval-card::before', '.pixel-chat::before', '.pixel-overview__cell::before', '.pixel-shell__banner::before']) {
      expect(css, selector).toContain(selector)
    }
    expect(css).toContain('::-webkit-scrollbar {')
    expect(css).toContain('::-webkit-scrollbar-track {')
    expect(css).toContain('::-webkit-scrollbar-thumb {')
    expect(css).toContain('::-webkit-scrollbar-corner {')
    expect(css).toContain(':focus-visible {')
    expect(css).toContain('outline: 2px solid var(--px-accent);')
    expect(css).toContain('@media (forced-colors: active)')
    expect(css).toMatch(/@media \(forced-colors: active\)[\s\S]*\.pixel-chat::before,[\s\S]*?border-image: none;/)
    for (const rule of ['.pixel-chat {', '.pixel-chat__header {', '.pixel-chat__list {', '.pixel-chat__composer,', '.pixel-chat__btw,', '.pixel-chat__drawer,', '.pixel-chat__author,', '.pixel-chat__jump,']) {
      expect(css, rule).toContain(rule)
    }
  })

  it('pixel-status-lamp-retry-hover：重试按钮的描边与悬停强调色由 pixel.css 的类规则给出，StatusPanel 不写内联 border', () => {
    const css = pixelCss().replace(/\/\*[\s\S]*?\*\//g, '').replace(/\s+/g, ' ')
    expect(css).toContain('.pixel-status-lamp-retry { border: 1px solid currentColor; }')
    expect(css).toContain('.pixel-status-lamp-retry:hover { border-color: var(--px-accent); }')
    const source = readFileSync('src/renderer/pixel/StatusPanel.tsx', 'utf8')
    const style = /const LAMP_ACTION_STYLE = \{([^}]*)\}/.exec(source)?.[1] ?? ''
    expect(style).toContain('padding:')
    expect(style).not.toMatch(/\bborder(?:Color|Width|Style|Top|Right|Bottom|Left)?\s*:/)
    const button = /<button[^]*?data-testid="status-lamp-retry"/.exec(source)?.[0] ?? ''
    expect(button).toContain('class="pixel-status-lamp-retry"')
  })

  it('pixel.css 保留 @font-face、font-synthesis: none、表单控件字体继承块与 .pixel-overview__cell 的 1px 边框加 12px 横向内边距', () => {
    const css = pixelCss()
    expect(css).toContain('@font-face {')
    expect(css).toContain("font-family: 'Fusion Pixel 12px Prop zh-Hans';")
    expect(css).toContain('font-synthesis: none;')
    const normalized = css
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .split('\n')
      .join(' ')
      .replace(/\s+/g, ' ')
    expect(normalized).toContain('input, select, textarea { font: inherit; }')
    const cell = css.slice(css.indexOf('.pixel-overview__cell {'), css.indexOf('\n}\n', css.indexOf('.pixel-overview__cell {')))
    expect(cell).toContain('padding: 0.6rem 0.75rem;')
    expect(cell).toContain('border: 1px solid var(--px-border);')
    const fontSizeLines = css.split('\n').filter((line) => line.includes('font-size:'))
    expect(fontSizeLines.length).toBeGreaterThan(0)
    for (const line of fontSizeLines) expect(line).toMatch(/var\(--pixel-font-unit\)|inherit/)
  })
})
