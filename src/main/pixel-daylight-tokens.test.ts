import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { DAYLIGHT_COLORS, DAYLIGHT_COLOR_KEYS } from '../renderer/pixel/daylight'

// 昼夜灯光令牌锁定（electron-office-daylight，design 决策 daylight-tokens-and-mirror）：
// 读仓库根 testdata/design/tokens.json（vitest 在仓库根运行），与 daylight.ts 内嵌的 DAYLIGHT_COLORS 逐项比对，漂移即红。
// 与 pixel-hud-tokens.test.ts 同款：放在 src/main/ 下、由根 tsconfig 覆盖，可导入 node:fs；渲染层保持零 node 依赖。
interface TokensFile {
  pixel: { scene: Record<string, unknown> }
}

const tokens = (): TokensFile => JSON.parse(readFileSync('testdata/design/tokens.json', 'utf8')) as TokensFile

/** 收集一个对象下的全部色值叶子。 */
function leaves(node: unknown): string[] {
  if (typeof node === 'string') return [node]
  if (typeof node !== 'object' || node === null) return []
  return Object.values(node).flatMap(leaves)
}

describe('pixel-daylight-tokens', () => {
  it('DAYLIGHT_COLORS 与 tokens.json 的 pixel.scene.daylight 逐项一致：恰为 dusk / night / lamp 三色', () => {
    const source = tokens().pixel.scene.daylight
    expect(typeof source).toBe('object')
    expect(Object.keys(DAYLIGHT_COLORS)).toEqual([...DAYLIGHT_COLOR_KEYS])
    expect(Object.keys(source as object)).toEqual([...DAYLIGHT_COLOR_KEYS])
    for (const key of DAYLIGHT_COLOR_KEYS) {
      expect(DAYLIGHT_COLORS[key], key).toBe((source as Record<string, string>)[key]?.toLowerCase())
    }
    expect(leaves(source)).toHaveLength(3)
  })

  it('内嵌色值全为小写 #rrggbb，与文件逐字相同（不做大小写归一的漂移也算漂移）', () => {
    const source = tokens().pixel.scene.daylight as Record<string, string>
    const hex = /^#[0-9a-f]{6}$/
    for (const key of DAYLIGHT_COLOR_KEYS) {
      expect(DAYLIGHT_COLORS[key], key).toMatch(hex)
      expect(DAYLIGHT_COLORS[key], key).toBe(source[key])
    }
  })

  it('三色互不重复，也不与既有 25 个场景色重复：场景色板去重后为 28 色、仍在 32 色上限内', () => {
    const scene = tokens().pixel.scene
    const { daylight, ...rest } = scene
    const others = leaves(rest)
    expect(others).toHaveLength(25)
    expect(new Set(others).size).toBe(25)
    const mine = Object.values(DAYLIGHT_COLORS)
    expect(new Set(mine).size).toBe(3)
    expect(others.some((color) => mine.includes(color))).toBe(false)
    expect(new Set([...others, ...leaves(daylight)]).size).toBe(28)
    expect(new Set([...others, ...leaves(daylight)]).size).toBeLessThanOrEqual(32)
  })
})
