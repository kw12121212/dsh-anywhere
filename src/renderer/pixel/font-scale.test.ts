import { describe, expect, it } from 'vitest'
import { PIXEL_FONT_FAMILY, PIXEL_FONT_GRID, applyPixelFontScale, pixelFontUnit } from './font-scale'

// 纯逻辑测试：不导入任何 node 模块（src/renderer/tsconfig.json 的 types 为 []）。
describe('font-scale', () => {
  it('字号网格为 12 设备像素，字体族名为入库字体的内部族名', () => {
    expect(PIXEL_FONT_GRID).toBe(12)
    expect(PIXEL_FONT_FAMILY).toBe('Fusion Pixel 12px Prop zh-Hans')
  })

  it('DPR 1 下 CSS 字号单位为 12 像素，乘 DPR 恰为 12', () => {
    const unit = pixelFontUnit(1)
    expect(unit).toBe(12)
    expect(unit * 1).toBe(12)
  })

  it('DPR 1.25 下 CSS 字号单位为 9.6 像素，乘 DPR 恰为 12', () => {
    const unit = pixelFontUnit(1.25)
    expect(unit).toBe(9.6)
    expect(unit * 1.25).toBe(12)
  })

  it('DPR 1.5 下倍数 N 取 2，CSS 字号单位为 16 像素，乘 DPR 恰为 24', () => {
    const unit = pixelFontUnit(1.5)
    expect(unit).toBe(16)
    expect(unit * 1.5).toBe(24)
  })

  it('DPR 2 下倍数 N 取 2，CSS 字号单位为 12 像素，乘 DPR 恰为 24', () => {
    const unit = pixelFontUnit(2)
    expect(unit).toBe(12)
    expect(unit * 2).toBe(24)
  })

  it('取整边界：DPR 1.6 四舍五入为 2 倍（单位 15，乘 DPR 恰为 24），DPR 2.5 四舍五入为 3 倍（单位 14.4，乘 DPR 恰为 36）', () => {
    const unit1_6 = pixelFontUnit(1.6)
    expect(unit1_6).toBe(15)
    expect(unit1_6 * 1.6).toBe(24)
    const unit2_5 = pixelFontUnit(2.5)
    expect(unit2_5).toBe(14.4)
    expect(unit2_5 * 2.5).toBe(36)
  })

  it('倍数下限为 1：DPR 0.5 时 N 仍取 1，CSS 字号单位 24 像素，乘 DPR 恰为 12', () => {
    const unit = pixelFontUnit(0.5)
    expect(unit).toBe(24)
    expect(unit * 0.5).toBe(12)
  })

  it('异常 DPR（0、负数、NaN、Infinity）按 1 处理，单位回退为 12', () => {
    for (const bad of [0, -1, -0, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(pixelFontUnit(bad)).toBe(12)
    }
  })

  it('applyPixelFontScale 把单位写进文档根的 --pixel-font-unit 并返回单位（真实 Document 与桩对象同一接口）', () => {
    const writes: Array<[string, string]> = []
    const doc = { documentElement: { style: { setProperty(name: string, value: string): void { writes.push([name, value]) } } } }
    expect(applyPixelFontScale(doc, 1)).toBe(12)
    expect(applyPixelFontScale(doc, 1.5)).toBe(16)
    expect(applyPixelFontScale(doc, Number.NaN)).toBe(12)
    expect(writes).toEqual([
      ['--pixel-font-unit', '12px'],
      ['--pixel-font-unit', '16px'],
      ['--pixel-font-unit', '12px']
    ])
  })
})
