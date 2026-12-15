import { createHash } from 'node:crypto'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// 入库字体资产登记（electron-office-pixel-font）：读仓库根的相对路径（vitest 在仓库根运行）。
// 放在 src/main/ 下、由根 tsconfig 覆盖，可导入 node:fs 与 node:crypto；渲染层测试保持零 node 依赖。
const FONT_DIR = 'assets/pixel/fonts'
const FONT_FILE = 'fusion-pixel-12px-proportional-zh_hans.ttf.woff2'
const FONT_SHA256 = '36af87a9bfee40173d7eff551558f02258a98304b1ec74dab4773e9931682fc7'
const FONT_BYTES = 958664

interface FontManifest {
  fontFamily: string
  file: string
  sha256: string
  bytes: number
  source: string
  version: string
  license: string
  licenses: string[]
}

const manifest = (): FontManifest => JSON.parse(readFileSync('assets/pixel/fonts.json', 'utf8')) as FontManifest
const sha256Of = (path: string): string => createHash('sha256').update(readFileSync(path)).digest('hex')

describe('pixel-font-assets', () => {
  it('字体文件存在，sha256 与字节数和 assets/pixel/fonts.json 登记一致', () => {
    const entry = manifest()
    const path = `${FONT_DIR}/${entry.file}`
    expect(existsSync(path)).toBe(true)
    expect(statSync(path).size).toBe(entry.bytes)
    expect(sha256Of(path)).toBe(entry.sha256)
    expect(entry.bytes).toBe(FONT_BYTES)
    expect(entry.sha256).toBe(FONT_SHA256)
  })

  it('OFL.txt 与上游三份许可文本（ark-pixel、cubic-11、galmuri）四个许可证文件都在且非空', () => {
    for (const license of ['OFL.txt', 'LICENSES/ark-pixel/OFL.txt', 'LICENSES/cubic-11/OFL.txt', 'LICENSES/galmuri/LICENSE.txt']) {
      const path = `${FONT_DIR}/${license}`
      expect(existsSync(path), license).toBe(true)
      expect(statSync(path).size, license).toBeGreaterThan(0)
    }
  })

  it('fonts.json 登记的族名、文件、版本、许可证与哈希、字节数与预期一致', () => {
    const entry = manifest()
    expect(entry.fontFamily).toBe('Fusion Pixel 12px Prop zh-Hans')
    expect(entry.file).toBe(FONT_FILE)
    expect(entry.version).toBe('2026.11.10')
    expect(entry.license).toBe('OFL-1.1')
    expect(entry.bytes).toBe(FONT_BYTES)
    expect(entry.sha256).toBe(FONT_SHA256)
    expect(entry.source).toContain('/releases/download/2026.11.10/')
  })

  it('fonts.json 的 licenses 数组列出 4 个许可证相对路径且都存在于 assets/pixel/fonts 下', () => {
    const licenses = manifest().licenses
    expect(licenses).toEqual(['OFL.txt', 'LICENSES/ark-pixel/OFL.txt', 'LICENSES/cubic-11/OFL.txt', 'LICENSES/galmuri/LICENSE.txt'])
    for (const license of licenses) expect(existsSync(`${FONT_DIR}/${license}`), license).toBe(true)
  })

  it('pixel.css 声明入库字体：@font-face 与 woff2 路径、:root 字体栈首项为入库字体且含 system-ui 回退、font-synthesis: none，h1/h2 与 h3 档及表单控件继承规则存在', () => {
    const css = readFileSync('src/renderer/pixel/pixel.css', 'utf8')
    expect(css).toContain('@font-face')
    expect(css).toContain("font-family: 'Fusion Pixel 12px Prop zh-Hans'")
    expect(css).toContain("url('/pixel/fonts/fusion-pixel-12px-proportional-zh_hans.ttf.woff2')")
    expect(css).toContain('font-synthesis: none')
    const rootBlock = css.slice(css.indexOf(':root {'), css.indexOf('}', css.indexOf(':root {')))
    const stack = /font-family:\s*([^;]+);/.exec(rootBlock)?.[1] ?? ''
    const families = stack.split(',').map((family) => family.trim().replace(/^['"]|['"]$/g, ''))
    expect(families[0]).toBe('Fusion Pixel 12px Prop zh-Hans') // 首项为入库字体
    expect(families.slice(1)).toContain('system-ui') // 缺字回退系统字体
    const flat = css.replace(/\s+/g, ' ')
    expect(flat).toContain('h1, h2 { font-size: calc(var(--pixel-font-unit) * 2); }')
    expect(flat).toContain('h3, h4, h5, h6, small, code, pre { font-size: calc(var(--pixel-font-unit) * 1); }')
    expect(flat).toContain('input, select, textarea { font: inherit; }')
    expect(flat).toContain('button { font: inherit;')
  })

  it('pixel.css 无 rem 字号、无字面 px 字号：所有 font-size 行都引用 var(--pixel-font-unit) 或 inherit', () => {
    const fontSizes = readFileSync('src/renderer/pixel/pixel.css', 'utf8')
      .split(/\r?\n/)
      .filter((line) => /font-size\s*:/.test(line))
    expect(fontSizes.length).toBeGreaterThan(0)
    for (const line of fontSizes) {
      expect(line, line).toMatch(/var\(--pixel-font-unit\)|inherit/)
      expect(line, line).not.toMatch(/[\d.]+rem/)
      expect(line, line).not.toMatch(/[\d.]+px/)
    }
  })
})
