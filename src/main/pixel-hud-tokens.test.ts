import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { HUD_ACCENTS, HUD_SEMANTIC, HUD_THEMES } from '../renderer/pixel/hud-theme'

// HUD 主题令牌锁定（electron-office-hud-skin，design 决策 theme-tokens-embedded-locked）：
// 读仓库根 testdata/design/tokens.json（vitest 在仓库根运行），与 hud-theme.ts 的内嵌常量逐项比对，漂移即红。
// 放在 src/main/ 下、由根 tsconfig 覆盖，可导入 node:fs；渲染层测试保持零 node 依赖。
interface TokensFile {
  themes: Record<string, { label: string; light: Record<string, string>; dark: Record<string, string> }>
  semantic: Record<string, { light: { fg: string; container: string }; dark: { fg: string; container: string } }>
  accents: Array<{ name: string; light: string; dark: string }>
}

const tokens = (): TokensFile => JSON.parse(readFileSync('testdata/design/tokens.json', 'utf8')) as TokensFile
const lower = (value: string): string => value.toLowerCase()
const PALETTE_KEYS = ['bg', 'bubble', 'card', 'text', 'user', 'userText', 'accent'] as const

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
})
