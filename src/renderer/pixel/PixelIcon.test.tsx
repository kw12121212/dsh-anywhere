// @vitest-environment happy-dom
import { render } from 'preact'
import { afterEach, describe, expect, it } from 'vitest'
import { PIXEL_ICON_NAMES, PixelIcon } from './PixelIcon'
import type { PixelIconName } from './PixelIcon'

afterEach(() => {
  document.body.innerHTML = ''
})

function mount(name: PixelIconName): HTMLElement {
  const root = document.createElement('div')
  document.body.append(root)
  render(<PixelIcon name={name} />, root)
  return root
}

describe('PixelIcon', () => {
  it('11 个图标都渲染 8×8 crispEdges 的 svg：对读屏与焦点隐藏，由 1×1 像素块组成且用 currentColor 填充', () => {
    // 【适配理由】标题里的 11 是 electron-office-hud-skin 定稿时的数量；pixel-town-bulletin-board 追加五种待处理种类图标（复用 browser）后共 16 个，
    // 标题不改，断言按当前清单逐项核对（历史数字以本注释为准）；pixel-town-friendship 追加像素心 heart 后共 17 个
    expect(PIXEL_ICON_NAMES).toEqual([
      'search', 'needsyou', 'bots', 'agents', 'memory', 'browser', 'settings', 'offline', 'sound', 'dialog', 'house',
      'question', 'approval', 'secret', 'connector', 'learning', 'heart'
    ])
    for (const name of PIXEL_ICON_NAMES) {
      const root = mount(name)
      const svg = root.querySelector('svg')
      expect(svg, name).not.toBeNull()
      expect(svg?.getAttribute('viewBox'), name).toBe('0 0 8 8')
      expect(svg?.getAttribute('shape-rendering'), name).toBe('crispEdges')
      expect(svg?.getAttribute('aria-hidden'), name).toBe('true')
      expect(svg?.getAttribute('focusable'), name).toBe('false')
      expect(svg?.getAttribute('fill'), name).toBe('currentColor')
      const rects = [...(svg?.querySelectorAll('rect') ?? [])]
      expect(rects.length, name).toBeGreaterThan(4)
      for (const rect of rects) {
        expect(rect.getAttribute('width')).toBe('1')
        expect(rect.getAttribute('height')).toBe('1')
        const x = Number(rect.getAttribute('x'))
        const y = Number(rect.getAttribute('y'))
        expect(x).toBeGreaterThanOrEqual(0)
        expect(x).toBeLessThan(8)
        expect(y).toBeGreaterThanOrEqual(0)
        expect(y).toBeLessThan(8)
      }
      expect(root.textContent, name).toBe('')
    }
  })

  it('图标随所在按钮的文字色着色：svg 带 fill="currentColor"，像素块不自带 fill（全部继承）', () => {
    for (const name of PIXEL_ICON_NAMES) {
      const svg = mount(name).querySelector('svg') as SVGSVGElement
      expect(svg.getAttribute('fill'), name).toBe('currentColor')
      const rects = [...svg.querySelectorAll('rect')]
      expect(rects.length, name).toBeGreaterThan(0)
      for (const rect of rects) expect(rect.hasAttribute('fill'), `${name} 像素块`).toBe(false)
    }
  })

  it('十一个图案互不相同（按 8×8 网格签名比较），不会出现重复图标', () => {
    // 【适配理由】同上：现为 16 个图案，断言「全部互不相同」的原意不变，数量随清单
    const signatures = new Set<string>()
    for (const name of PIXEL_ICON_NAMES) {
      const svg = mount(name).querySelector('svg') as SVGSVGElement
      const grid = Array.from({ length: 8 }, () => Array.from({ length: 8 }, () => '0'))
      for (const rect of svg.querySelectorAll('rect')) {
        grid[Number(rect.getAttribute('y'))][Number(rect.getAttribute('x'))] = '1'
      }
      signatures.add(grid.map((row) => row.join('')).join('/'))
    }
    expect(signatures.size).toBe(PIXEL_ICON_NAMES.length)
  })

  it('未知名不抛错：渲染空的 aria-hidden svg，可读名称留给外层按钮', () => {
    const root = document.createElement('div')
    document.body.append(root)
    render(<PixelIcon name={'no-such-icon' as PixelIconName} />, root)
    const svg = root.querySelector('svg')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(svg?.querySelectorAll('rect').length).toBe(0)
  })
})
