import { describe, expect, it } from 'vitest'
import { PixelTokenError, parsePixelTokens } from './tokens'
import { loadAtlas, loadPixelTokens, readJson, repoRoot } from './testkit'

const raw = readJson(`${repoRoot}testdata/design/tokens.json`) as { pixel: Record<string, Record<string, unknown>> }

/** 把 scene 与 character 下的色值按点分路径拍平，键的形状与帧清单的调色板色槽名一致。 */
function flatten(object: Record<string, unknown>, prefix = ''): Map<string, string> {
  const flat = new Map<string, string>()
  for (const [key, value] of Object.entries(object)) {
    const path = prefix === '' ? key : `${prefix}.${key}`
    if (typeof value === 'string') flat.set(path, value)
    else flat.set(path, '')
    if (typeof value === 'object' && value !== null) {
      for (const [nested, color] of flatten(value as Record<string, unknown>, path)) flat.set(nested, color)
    }
  }
  return flat
}

function rgbOf(hex: string): number[] {
  return [0, 2, 4].map((start) => Number.parseInt(hex.slice(start + 1, start + 3), 16))
}

describe('parsePixelTokens 与 tokens.json 的 pixel 段逐项一致（design-tokens 的 pixel 段锁定）', () => {
  it('解析结果与文件逐项相等：文件多一个键或常量少一个键都失败', () => {
    expect(parsePixelTokens(raw)).toEqual(raw.pixel)
  })

  it('返回的是冻结的强类型常量', () => {
    const tokens = loadPixelTokens()
    expect(Object.isFrozen(tokens)).toBe(true)
    expect(Object.isFrozen(tokens.scene)).toBe(true)
    expect(Object.isFrozen(tokens.scene.floor)).toBe(true)
    expect(Object.isFrozen(tokens.botMainColors)).toBe(true)
    expect(Object.keys(tokens.botMainColors).length).toBe(10)
  })

  it('井号加六位十六进制之外的取值与缺失的键都报错', () => {
    const missing = JSON.parse(JSON.stringify(raw)) as typeof raw
    delete missing.pixel.scene.door
    expect(() => parsePixelTokens(missing)).toThrow(PixelTokenError)
    expect(() => parsePixelTokens(missing)).toThrow('pixel.scene.door')
    const malformed = JSON.parse(JSON.stringify(raw)) as typeof raw
    const door = malformed.pixel.scene.door as Record<string, unknown>
    door.base = 'red'
    expect(() => parsePixelTokens(malformed)).toThrow('pixel.scene.door.base')
    const missingNested = JSON.parse(JSON.stringify(raw)) as typeof raw
    delete (missingNested.pixel.character.status as Record<string, unknown>).done
    expect(() => parsePixelTokens(missingNested)).toThrow('pixel.character.status.done')
    expect(() => parsePixelTokens({})).toThrow('pixel')
    expect(() => parsePixelTokens({ pixel: {} })).toThrow('pixel.scene')
    expect(() => parsePixelTokens({ pixel: { scene: {} } })).toThrow('pixel.character')
  })
})

describe('帧清单的调色板由同一份令牌解析而来（pixel-definition-single-source）', () => {
  it('每个以令牌路径命名的色槽，rgba 都等于令牌色值', () => {
    const tokens = loadPixelTokens()
    const colors = new Map([...flatten(tokens.scene as unknown as Record<string, unknown>), ...flatten(tokens.character as unknown as Record<string, unknown>)])
    const atlas = loadAtlas()
    const reserved = new Set(['transparent', 'skin', 'skinShade', 'main', 'mainShade', 'mainLight'])
    const tokenSlots = atlas.palette.filter((entry) => !reserved.has(entry.name))
    expect(tokenSlots.length).toBeGreaterThan(20)
    for (const entry of tokenSlots) {
      const token = colors.get(entry.name)
      expect(token, entry.name).toMatch(/^#[0-9a-fA-F]{6}$/)
      expect([entry.rgba.r, entry.rgba.g, entry.rgba.b], entry.name).toEqual(rgbOf(token as string))
    }
  })

  it('主色色阶的名称与基色逐项等于 botMainColors', () => {
    const tokens = loadPixelTokens()
    const atlas = loadAtlas()
    expect(Object.keys(atlas.ramps.mainColorRamps).sort()).toEqual(Object.keys(tokens.botMainColors).sort())
    for (const [name, ramp] of Object.entries(atlas.ramps.mainColorRamps)) {
      expect(ramp.base.toLowerCase(), name).toBe(tokens.botMainColors[name as keyof typeof tokens.botMainColors].toLowerCase())
    }
  })
})
